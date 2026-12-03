"""Final combined HTTP/storage/provider contracts; all providers are deterministic mocks."""

import json
from copy import deepcopy
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_critical_gating import custom, judge
from test_p3_storage import execute

from app.config import Settings, TargetProfile
from app.database import SessionLocal, engine
from app.evaluation.providers import DemoProvider, ProviderResponse
from app.evaluation.registry import get_criterion, list_supported_criteria
from app.repositories.recommendations import RecommendationRepository
from app.routes import assistant, evidence, history, human_reviews, runs, saved
from app.services.model_profiles import resolve_archived, resolve_profile
from app.storage.access import AccessContext, Principal, get_access
from app.storage.errors import Conflict
from app.storage.executions import get_attempt


@pytest.fixture
def api_context(access, monkeypatch):
    settings = Settings(
        _env_file=None,
        database_url=engine.url.render_as_string(hide_password=False),
        auth_mode="development",
        dev_subject="test",
        llm_provider="demo",
        target_profiles=[
            TargetProfile(profile_id="target", model="demo-json-v1", temperature=0.6),
            TargetProfile(profile_id="other", model="demo-strong-v1", temperature=0.8),
            TargetProfile(profile_id="no-temperature", model="demo-json-v1"),
            TargetProfile(
                profile_id="restricted",
                model="demo-json-v1",
                supports_temperature=True,
                temperature_minimum=0.1,
                temperature_maximum=0.7,
            ),
        ],
    )
    monkeypatch.setattr(saved, "get_settings", lambda: settings)
    monkeypatch.setattr(assistant, "get_settings", lambda: settings)
    app = FastAPI()
    for module in (saved, runs, evidence, history, human_reviews, assistant):
        app.include_router(module.router)
    app.dependency_overrides[get_access] = lambda: access
    with TestClient(app) as client:
        yield client, app, settings, access


def definition(rows=None):
    return {
        "name": "Final integration " + uuid4().hex,
        "prompt": "Return JSON with count 3",
        "objective": "Structured response",
        "criteria": rows or [{"criterion_id": "valid_json", "parameters": {}, "weight": 100}],
    }


def approved(client, rows=None):
    response = client.post("/tests", json=definition(rows))
    assert response.status_code == 201, response.text
    draft = response.json()
    response = client.post(path(draft) + "/approve")
    assert response.status_code == 201, response.text
    return response.json()


def ref(version):
    return {key: version[key] for key in ("test_id", "test_version")}


def path(version):
    return f"/tests/{version['test_id']}/versions/{version['test_version']}"


def reserve(client, version, temperature=0.37, profile="target", **kwargs):
    response = client.post(
        "/executions",
        json={
            "test": ref(version),
            "profile_ids": [profile],
            "profile_parameters": {
                profile: {} if temperature is None else {"temperature": temperature}
            },
            "idempotency_key": uuid4().hex,
            **kwargs,
        },
    )
    assert response.status_code == 202, response.text
    return response.json()


@pytest.mark.parametrize("temperature", [0, 0.37, 2])
def test_effective_temperature_through_preview_run_suite_and_exact_rerun(
    api_context, monkeypatch, temperature
):
    client, _, settings, access = api_context
    version = approved(client)
    assert client.get(path(version) + "/execution-settings").json() == {
        "run_id": None,
        "profile": None,
        "parameters": {"temperature": 0.2},
        "compatibility_error": None,
    }
    target = Mock(wraps=DemoProvider())
    target.name = "local_demo"
    monkeypatch.setattr(saved, "target_provider", lambda *_: target)
    preview = client.post(
        "/previews",
        json={
            "test": ref(version),
            "profile_id": "target",
            "parameters": {"temperature": temperature},
        },
    )
    assert preview.status_code == 201, preview.text
    assert preview.json()["parameters"] == {"temperature": temperature}
    preview_choice = {"1:1": {"preview_id": preview.json()["preview_id"], "confirmed": True}}
    stale = client.post(
        "/executions",
        json={
            "test": ref(version),
            "profile_ids": ["target"],
            "previews": preview_choice,
            "profile_parameters": {"target": {"temperature": 0.48}},
            "idempotency_key": uuid4().hex,
        },
    )
    assert stale.status_code == 409
    assert target.generate.call_count == 1  # Rejection cannot invoke the target.
    plan = reserve(client, version, temperature, previews=preview_choice)
    run_id = plan["attempts"][0]["run_id"]
    result = execute(access, run_id, provider=target)
    assert target.generate.call_count == 2  # One preview, one inference, no retry.
    assert [call.args[2] for call in target.generate.call_args_list] == [temperature] * 2
    assert result.metadata["temperature"] == temperature
    assert result.metadata["profile"]["parameters"] == {"temperature": temperature}
    original = client.get(f"/runs/{run_id}").json()
    restored = client.get(path(version) + "/execution-settings").json()
    assert restored["run_id"] == run_id
    assert restored["parameters"] == {"temperature": temperature}
    assert restored["profile"]["profile_id"] == "target"
    suite = client.post(
        "/suites", json={"name": "Settings suite", "items": [ref(version)] * 2}
    ).json()
    response = client.post(
        "/executions",
        json={
            "suite": {key: suite[key] for key in ("suite_id", "suite_revision")},
            "profile_ids": ["target"],
            "profile_parameters": {"target": {"temperature": temperature}},
            "idempotency_key": uuid4().hex,
        },
    )
    assert response.status_code == 202, response.text
    for attempt in response.json()["attempts"]:
        outcome = execute(access, attempt["run_id"], provider=target)
        assert outcome.metadata["temperature"] == temperature
    settings.target_profiles[0].temperature = 1.1  # Operator changes only the default.
    rerun = client.post(f"/runs/{run_id}/rerun", json={"idempotency_key": uuid4().hex})
    assert rerun.status_code == 202, rerun.text
    outcome = execute(access, rerun.json()["attempts"][0]["run_id"], provider=target)
    assert outcome.metadata["temperature"] == temperature
    assert client.get(f"/runs/{run_id}").json() == original


def test_intentionally_omitted_temperature_and_capability_are_preserved(api_context, monkeypatch):
    client, _, _, access = api_context
    version = approved(client)
    target = Mock(wraps=DemoProvider())
    target.name = "local_demo"
    monkeypatch.setattr(saved, "target_provider", lambda *_: target)
    preview = client.post(
        "/previews",
        json={
            "test": ref(version),
            "profile_id": "no-temperature",
            "parameters": {},
        },
    )
    assert preview.status_code == 201 and preview.json()["parameters"] == {}
    plan = reserve(client, version, None, "no-temperature")
    run_id = plan["attempts"][0]["run_id"]
    result = execute(access, run_id, provider=target)
    assert [call.args[2] for call in target.generate.call_args_list] == [None, None]
    assert result.metadata["temperature"] is None
    assert result.metadata["profile"]["parameters"] == {}
    restored = client.get(path(version) + "/execution-settings").json()
    assert restored["parameters"] == {} and restored["profile"]["profile_id"] == "no-temperature"
    rerun = client.post(f"/runs/{run_id}/rerun", json={"idempotency_key": uuid4().hex})
    assert rerun.status_code == 202
    assert (
        execute(access, rerun.json()["attempts"][0]["run_id"], provider=target).metadata[
            "temperature"
        ]
        is None
    )


@pytest.mark.parametrize(
    "parameters",
    [
        {"temperature": -0.01},
        {"temperature": 2.01},
        {"temperature": None},
        {"temperature": True},
        {"temperature": "0.2"},
        {"temperature": ""},
        {"model": "other"},
        {"endpoint_id": "other"},
        {"api_key": "test-placeholder"},
        {"profile_revision": 99},
        {"provider": "other"},
    ],
)
def test_browser_cannot_override_operator_settings_or_send_invalid_temperature(
    api_context, parameters
):
    client, _, _, _ = api_context
    version = approved(client)
    response = client.post(
        "/previews",
        json={
            "test": ref(version),
            "profile_id": "target",
            "parameters": parameters,
        },
    )
    assert response.status_code == 422, response.text
    response = client.post(
        "/executions",
        json={
            "test": ref(version),
            "profile_ids": ["target"],
            "profile_parameters": {"target": parameters},
            "idempotency_key": uuid4().hex,
        },
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize(
    ("profile", "temperature"), [("no-temperature", 0.2), ("restricted", 0), ("restricted", 0.8)]
)
def test_server_declared_temperature_ranges_are_enforced(api_context, profile, temperature):
    client, _, _, _ = api_context
    version = approved(client)
    response = client.post(
        "/previews",
        json={
            "test": ref(version),
            "profile_id": profile,
            "parameters": {"temperature": temperature},
        },
    )
    assert response.status_code == 422


def test_latest_settings_are_exact_scoped_and_independent_of_history_pages(api_context):
    client, app, _, access = api_context
    version = approved(client)
    plan = reserve(client, version, 0.41)
    run_id = plan["attempts"][0]["run_id"]
    execute(access, run_id)
    draft_response = client.post(
        f"/tests/{version['test_id']}/versions",
        json={
            "expected_version": version["test_version"],
            "definition": definition(),
        },
    )
    assert draft_response.status_code == 201
    newer = client.post(path(draft_response.json()) + "/approve").json()
    for _ in range(23):
        reserve(client, newer, 0.9)
    page = client.get("/history/runs?limit=20").json()
    assert run_id not in {run["id"] for run in page["items"]}
    settings = client.get(path(version) + "/execution-settings").json()
    assert settings["run_id"] == run_id and settings["parameters"] == {"temperature": 0.41}
    never_run = approved(client)
    defaults = client.get(path(never_run) + "/execution-settings").json()
    assert defaults["profile"] is None and defaults["parameters"] == {"temperature": 0.2}
    foreign = AccessContext(Principal("foreign", "foreign_" + uuid4().hex))
    app.dependency_overrides[get_access] = lambda: foreign
    assert client.get(path(version) + "/execution-settings").status_code == 404
    assert client.get(f"/runs/{run_id}").status_code == 404


def test_archived_profile_changes_are_actionable_and_defaults_are_not_identity(api_context):
    client, _, settings, access = api_context
    version = approved(client)
    run_id = reserve(client, version, 0.35)["attempts"][0]["run_id"]
    execute(access, run_id)
    with SessionLocal() as session:
        archived = resolve_profile(settings, "target", {"temperature": 0.35})
        assert (
            get_attempt(session, access, run_id).configuration["snapshot"]["profile"]
            == archived.model_dump()
        )
    settings.target_profiles[0].temperature = 0.9
    assert resolve_archived(settings, archived) == archived
    settings.target_profiles[0].profile_revision += 1
    response = client.post(f"/runs/{run_id}/rerun", json={"idempotency_key": uuid4().hex})
    assert response.status_code == 409 and "changed" in response.text
    assert client.get(path(version) + "/execution-settings").json()["compatibility_error"]
    for field, value in [("endpoint_id", "another-endpoint"), ("requested_model", "another-model")]:
        with pytest.raises(Conflict):
            resolve_archived(settings, archived.model_copy(update={field: value}))
    settings.target_profiles = []
    with pytest.raises(Conflict, match="unavailable"):
        resolve_archived(settings, archived)


def test_expanded_assistant_recommendation_is_validated_persisted_and_executable(api_context):
    client, app, _, access = api_context
    assert len(list_supported_criteria()) == 112
    criterion = get_criterion("mathematical_correctness")
    provider = Mock()
    provider.name = "mock-assistant"
    provider.complete = AsyncMock(
        return_value=json.dumps(
            {
                "suggestions": [
                    {
                        "criterion_id": criterion["id"],
                        "parameters": criterion["example_parameters"],
                        "maximum_points": 100,
                        "reason": "Checks the stated numeric answer.",
                    }
                ]
            }
        )
    )
    app.dependency_overrides[assistant.get_assistant_provider] = lambda: provider
    response = client.post(
        "/assistant/suggest-criteria",
        json={
            "objective": "Check the numerical answer",
            "test_prompt": "Return the expected number",
        },
    )
    assert response.status_code == 200, response.text
    recommendation = response.json()
    snapshot = RecommendationRepository(SessionLocal, access).get(
        recommendation["recommendation_id"]
    )
    assert snapshot == recommendation and snapshot["requires_approval"] is True
    supplied = json.loads(provider.complete.call_args.args[0][1]["content"])["supported_criteria"]
    assert len(supplied) == 112 and criterion["id"] in {row["criterion_id"] for row in supplied}
    row = recommendation["suggestions"][0]
    version = approved(
        client,
        [{"criterion_id": row["criterion_id"], "parameters": row["parameters"], "weight": 100}],
    )
    run_id = reserve(client, version)["attempts"][0]["run_id"]
    result = execute(access, run_id)
    assert result.status == "completed" and result.criteria[0].criterion_id == criterion["id"]
    assert provider.complete.await_count == 1


def test_90_score_mandatory_fail_review_and_portable_acceptance(api_context):
    client, app, _, access = api_context
    version = approved(
        client,
        [
            {"criterion_id": "nonempty_response", "parameters": {}, "weight": 90},
            {"criterion_id": "valid_json", "parameters": {}, "weight": 10, "critical": True},
        ],
    )
    target = Mock()
    target.name = "local_demo"
    target.generate.return_value = ProviderResponse("hello", "demo-json-v1", {})
    run_id = reserve(client, version)["attempts"][0]["run_id"]
    result = execute(access, run_id, provider=target)
    assert result.score == 90 and result.status == "completed"
    assert result.metadata["overall_status"] == "failed"
    assert result.metadata["failed_critical_criteria"] == ["valid_json"]
    target.generate.assert_called_once()
    review = client.post(
        f"/runs/{run_id}/reviews", json={"rating": 99, "rationale": "Human view stays separate"}
    )
    assert review.status_code == 201, review.text
    exported = client.post("/evidence/export", json={"run_ids": [run_id]})
    assert exported.status_code == 200, exported.text
    tampered = deepcopy(exported.json())
    tampered["runs"][0]["configuration"]["result_snapshot"]["metadata"]["overall_status"] = "passed"
    app.dependency_overrides[get_access] = lambda: AccessContext(
        Principal("importer", "import_" + uuid4().hex)
    )
    assert client.post("/evidence/import", json=tampered).status_code == 422
    destination = AccessContext(Principal("importer", "import_" + uuid4().hex))
    app.dependency_overrides[get_access] = lambda: destination
    imported = client.post(
        "/evidence/import", content=exported.content, headers={"Content-Type": "application/json"}
    )
    assert imported.status_code == 201, imported.text
    imported_id = imported.json()["imported_run_ids"][0]
    copied = client.get(f"/runs/{imported_id}").json()
    assert copied["score"] == 90 and copied["metadata"]["overall_status"] == "failed"
    assert copied["metadata"]["criteria"][1]["critical"] is True
    assert client.get(f"/runs/{imported_id}/reviews").json()[0]["rating"] == 99
    assert (
        client.post(
            "/evidence/import",
            content=exported.content,
            headers={"Content-Type": "application/json"},
        ).status_code
        == 409
    )


def test_custom_threshold_changes_acceptance_without_rewriting_earlier_run(api_context):
    client, _, _, access = api_context
    original = None
    for minimum, expected in [(80, "failed"), (70, "passed")]:
        version = approved(
            client,
            [
                {"criterion_id": "nonempty_response", "parameters": {}, "weight": 80},
                custom(20, critical=True, critical_minimum_percent=minimum),
            ],
        )
        run_id = reserve(client, version)["attempts"][0]["run_id"]
        result = execute(
            access, run_id, judge_context={"judge_provider": judge(0.75), "judge_model": "judge"}
        )
        assert result.score == 95 and result.metadata["overall_status"] == expected
        assert (
            client.get(path(version)).json()["definition"]["criteria"][1][
                "critical_minimum_percent"
            ]
            == minimum
        )
        if original is None:
            original = client.get(f"/runs/{run_id}").json()
    assert client.get(f"/runs/{original['id']}").json() == original


def test_legacy_provider_setting_and_explicit_capability_configuration(api_context):
    _, _, settings, _ = api_context
    configured = {**settings.model_dump(), "llm_provider": "openai_compatible"}
    assert Settings.model_validate(configured).llm_provider == "openai"
    assert TargetProfile(profile_id="legacy", model="model").supports_temperature is False
    assert (
        TargetProfile(profile_id="new", model="model", supports_temperature=True).temperature
        is None
    )
    with pytest.raises(ValidationError):
        TargetProfile(profile_id="bad", model="model", supports_temperature=False, temperature=0.2)
