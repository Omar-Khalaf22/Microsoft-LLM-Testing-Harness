"""Critical gating uses completed evaluator outcomes and preserves numerical scoring."""

import json
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_p3_storage import execute, reserve

from app.database import SessionLocal
from app.evaluation.configuration import validate_selection
from app.evaluation.executor import TestExecutor as Executor
from app.evaluation.models import TestRequest as ExecutionRequest
from app.evaluation.providers import ProviderResponse
from app.routes import runs, saved
from app.storage.access import get_access
from app.storage.executions import create_rerun_plan, request_for_attempt
from app.storage.records import TestReference as VersionRef

CUSTOM_ID = "custom_" + "a" * 32


def builtin(criterion_id, weight, parameters=None, **gate):
    return {
        "criterion_id": criterion_id,
        "parameters": parameters or {},
        "weight": weight,
        **gate,
    }


def custom(weight=100, **gate):
    return {
        **builtin(
            CUSTOM_ID,
            weight,
            {"title": "Professionalism", "instructions": "Assess professional tone."},
            **gate,
        ),
        "method": "custom_rubric_v1",
    }


def judge(score):
    provider = Mock()
    provider.name = "mock-judge"
    text = json.dumps({"score": score, "rationale": "Reviewed tone.", "evidence": []})
    provider.generate.return_value = ProviderResponse(text, "judge", {})
    return provider


def run(rows, judge_score=None):
    target = Mock()
    target.name = "mock-target"
    target.generate.return_value = ProviderResponse("hello", "target", {})
    repository = Mock()
    repository.save.return_value = None
    evaluator = judge(judge_score)
    executor = Executor(
        target, repository, judge_context={"judge_provider": evaluator, "judge_model": "judge"}
    )
    result = executor.execute(
        ExecutionRequest(prompt="Reply with hello", criteria=rows, configuration_state="approved")
    )
    target.generate.assert_called_once()
    expected_judge_attempts = 2 if judge_score == "invalid" else 1
    assert evaluator.generate.call_count == expected_judge_attempts * sum(
        "method" in row for row in rows
    )
    return result


@pytest.mark.parametrize(
    ("critical_ids", "expected_status", "failures"),
    [
        (set(), None, []),
        ({"nonempty_response"}, "passed", []),
        ({"keyword_coverage"}, "failed", ["keyword_coverage"]),
        ({"valid_json", "keyword_coverage"}, "failed", ["valid_json", "keyword_coverage"]),
    ],
)
def test_builtin_gate_preserves_scores_and_failure_order(critical_ids, expected_status, failures):
    rows = [
        builtin("valid_json", 1),
        builtin("keyword_coverage", 2, {"keywords": ["hello", "goodbye"]}),
        builtin("nonempty_response", 97),
    ]
    baseline = run(rows)
    flagged = run([{**row, "critical": row["criterion_id"] in critical_ids} for row in rows])

    assert baseline.score == flagged.score == 98
    assert baseline.criteria == flagged.criteria
    assert baseline.status == flagged.status == "completed"
    assert flagged.metadata.get("overall_status") == expected_status
    assert flagged.metadata.get("failed_critical_criteria", []) == failures
    if not critical_ids:
        assert flagged.metadata["criteria"] == rows
        assert "failed_critical_criteria" not in flagged.metadata


@pytest.mark.parametrize(
    ("score", "minimum", "expected", "total"),
    [
        (0.85, 80, "passed", 97),
        (0.75, 80, "failed", 95),
        (0.8, 80, "passed", 96),
        (0.8001, 80.01, "passed", 96),
        (0, 0, "passed", 80),
        (1, 100, "passed", 100),
    ],
)
def test_custom_gate_preserves_every_evaluator_field(score, minimum, expected, total):
    regular = builtin("nonempty_response", 80)
    baseline = run([regular, custom(20)], score)
    flagged = run([regular, custom(20, critical=True, critical_minimum_percent=minimum)], score)

    assert baseline.criteria == flagged.criteria
    assert flagged.criteria[1].passed is None
    assert baseline.score == flagged.score == total
    assert baseline.status == flagged.status == "completed"
    assert "overall_status" not in baseline.metadata
    assert flagged.metadata["overall_status"] == expected
    assert flagged.metadata["failed_critical_criteria"] == (
        [CUSTOM_ID] if expected == "failed" else []
    )


def test_technical_error_takes_precedence_over_critical_failure():
    result = run(
        [
            builtin("valid_json", 80, critical=True),
            custom(20, critical=True, critical_minimum_percent=80),
        ],
        judge_score="invalid",
    )
    assert result.score is None
    assert result.status == "failed"
    assert result.error["code"] == "evaluation_incomplete"
    assert result.criteria[0].passed is False
    assert result.criteria[1].status == "error"
    assert result.metadata["overall_status"] == "incomplete"
    assert result.metadata["failed_critical_criteria"] == []


@pytest.mark.parametrize(
    ("row", "message"),
    [
        (builtin("valid_json", 100, critical="false"), "boolean"),
        (builtin("valid_json", 100, critical=1), "boolean"),
        (custom(critical=True), "requires critical_minimum_percent"),
        (builtin("valid_json", 100, critical=True, critical_minimum_percent=80), "only allowed"),
        (custom(critical_minimum_percent=80), "only allowed"),
        *[
            (custom(critical=True, critical_minimum_percent=value), "finite JSON number")
            for value in (-1, 101, float("inf"), float("nan"), True, "80", None, 80.001)
        ],
    ],
)
def test_invalid_critical_configuration(row, message):
    with pytest.raises(ValueError, match=message):
        validate_selection([row])


def test_saved_critical_configuration_survives_approval_execution_and_rerun(access):
    app = FastAPI()
    app.include_router(saved.router)
    app.include_router(runs.router)
    app.dependency_overrides[get_access] = lambda: access
    rows = [
        builtin("valid_json", 80, critical=True),
        custom(20, critical=True, critical_minimum_percent=80),
    ]
    with TestClient(app) as client:
        created = client.post(
            "/tests", json={"name": "Gate", "prompt": "Return JSON", "criteria": rows}
        )
        assert created.status_code == 201, created.text
        draft = created.json()
        assert draft["definition"]["criteria"][0]["critical"] is True
        assert draft["definition"]["criteria"][1]["critical"] is True
        assert draft["definition"]["criteria"][1]["critical_minimum_percent"] == 80
        path = f"/tests/{draft['test_id']}/versions/{draft['test_version']}"
        assert client.get(path).json()["definition"]["criteria"] == draft["definition"]["criteria"]
        approved_response = client.post(path + "/approve")
        assert approved_response.status_code == 201, approved_response.text
        approved = approved_response.json()
        ref = VersionRef(test_id=approved["test_id"], test_version=approved["test_version"])
        assert (
            client.get(f"/tests/{ref.test_id}/versions/{ref.test_version}").json()["definition"][
                "criteria"
            ]
            == draft["definition"]["criteria"]
        )
        run_ids = [reserve(access, ref)["attempts"][0]["run_id"]]
        context = {"judge_provider": judge(0.75), "judge_model": "judge"}
        for attempt in range(2):
            run_id = run_ids[attempt]
            with SessionLocal.begin() as session:
                request = request_for_attempt(session, access, run_id)
            assert request.criteria == approved["definition"]["criteria"]
            result = execute(access, run_id, judge_context=context)
            assert result.score == 95
            stored_response = client.get(f"/runs/{run_id}")
            assert stored_response.status_code == 200, stored_response.text
            stored = stored_response.json()
            assert stored["status"] == "completed"
            assert stored["score"] == 95
            assert stored["metadata"]["overall_status"] == "failed"
            assert stored["metadata"]["failed_critical_criteria"] == [CUSTOM_ID]
            assert stored["metadata"]["criteria"] == request.criteria
            assert stored["criteria"][1]["passed"] is None
            if attempt == 0:
                with SessionLocal.begin() as session:
                    rerun = create_rerun_plan(session, access, run_id)
                run_ids.append(rerun["attempts"][0]["run_id"])
        assert context["judge_provider"].generate.call_count == 2
