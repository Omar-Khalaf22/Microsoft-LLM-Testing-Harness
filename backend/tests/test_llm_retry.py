import asyncio
import json
from unittest.mock import AsyncMock, Mock, call
from urllib.error import HTTPError

import httpx
import pytest
from fastapi.testclient import TestClient

from app.assistant.provider import AssistantError, OpenAIRecommendationProvider
from app.assistant.schemas import SuggestionRequest
from app.assistant.service import suggest
from app.evaluation.executor import TestExecutor as Executor
from app.evaluation.models import TestRequest as ExecutionRequest
from app.evaluation.providers import ProviderResponse
from app.main import app
from app.routes.assistant import get_assistant_provider, get_recommendation_repository

VALID = json.dumps(
    {
        "suggestions": [
            {
                "criterion_id": "valid_json",
                "parameters": {},
                "maximum_points": 100,
                "reason": "Check that the output parses.",
            }
        ]
    }
)
REQUEST = SuggestionRequest(objective="Check JSON", test_prompt="Return JSON")


@pytest.mark.parametrize("first", [None, TimeoutError(), "{", '{"suggestions": []}'])
def test_assistant_retries_and_returns_approved_shape(first):
    provider = Mock(name="provider")
    provider.name = "mock"
    provider.complete = AsyncMock(side_effect=[VALID] if first is None else [first, VALID])

    result = asyncio.run(suggest(REQUEST, provider, "assistant-model"))

    assert result["status"] == "generated"
    assert result["requires_approval"] is True
    assert result["suggestions"] == json.loads(VALID)["suggestions"]
    assert provider.complete.await_count == (1 if first is None else 2)
    assert all(args == provider.complete.await_args for args in provider.complete.await_args_list)


@pytest.mark.parametrize(
    ("outputs", "expected_calls"),
    [(["{", "{}"], 2), ([VALID.replace("valid_json", "unsupported"), VALID], 1)],
)
def test_assistant_rejects_invalid_recommendation(outputs, expected_calls):
    provider = Mock()
    provider.complete = AsyncMock(side_effect=outputs)
    with pytest.raises(AssistantError) as error:
        asyncio.run(suggest(REQUEST, provider, "assistant-model"))
    assert error.value.code == "invalid_recommendation"
    assert provider.complete.await_count == expected_calls


def test_invalid_assistant_request_does_not_call_provider(monkeypatch):
    provider = Mock()
    provider.complete = AsyncMock()
    monkeypatch.setitem(app.dependency_overrides, get_assistant_provider, lambda: provider)
    monkeypatch.setitem(app.dependency_overrides, get_recommendation_repository, Mock)
    result = TestClient(app).post(
        "/assistant/suggest-criteria",
        json={"objective": "Check JSON", "test_prompt": "Return JSON", "criteria": ["bad"]},
    )
    assert result.status_code == 422
    provider.complete.assert_not_awaited()


@pytest.mark.parametrize("status", [400, 401, 403, 422, 429, 500, 502, 503, 504])
def test_assistant_http_status_classification(monkeypatch, status):
    client = httpx.AsyncClient
    requests = []

    def respond(request):
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(status, headers={"Retry-After": "0"})
        return httpx.Response(
            200, json={"choices": [{"finish_reason": "stop", "message": {"content": VALID}}]}
        )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs),
    )
    provider = OpenAIRecommendationProvider("test-key", "https://example.invalid")
    if status in (400, 401, 403, 422):
        with pytest.raises(AssistantError, match="provider request failed"):
            asyncio.run(suggest(REQUEST, provider, "assistant-model"))
        assert len(requests) == 1
    else:
        assert asyncio.run(suggest(REQUEST, provider, "assistant-model"))["requires_approval"]
        assert len(requests) == 2
        assert requests[0].content == requests[1].content


def judgment(score):
    return ProviderResponse(
        json.dumps(
            {
                "score": score,
                "rationale": "Checked reference.",
                "evidence": [],
                "evaluator_model": "judge-model",
            }
        ),
        "judge-model",
        {},
    )


def execution(judgments, parameters=None):
    target, judge = Mock(), Mock()
    target.name, judge.name = "target", "judge"
    target_response = ProviderResponse("original answer", "target-model", {})
    target.generate.return_value = target_response
    judge.generate.side_effect = judgments
    repository = Mock()
    repository.save.return_value = None
    executor = Executor(
        target, repository, judge_context={"judge_provider": judge, "judge_model": "judge-model"}
    )
    request = ExecutionRequest(
        prompt="Evaluate against reference.",
        model="target-model",
        configuration_state="approved",
        reserved_run_id="reserved-id",
        criteria=[
            {
                "criterion_id": "semantic_similarity",
                "parameters": {"reference_evidence": "reference"}
                if parameters is None
                else parameters,
                "weight": 100,
            }
        ],
    )
    return executor, request, target, target_response, judge, repository


@pytest.mark.parametrize(
    ("judgments", "score"),
    [
        ([judgment(0.8)], 80),
        ([judgment(0)], 0),
        ([TimeoutError(), judgment(0.8)], 80),
        ([HTTPError("https://example.invalid", 503, "", {}, None), judgment(0.8)], 80),
        ([ProviderResponse("{", "judge-model", {}), judgment(0.8)], 80),
        ([judgment(2), judgment(0.8)], 80),
        ([judgment(2), judgment(-1)], None),
        ([ProviderResponse("", "judge-model", {}, refused=True)], None),
        ([HTTPError("https://example.invalid", 401, "", {}, None)], None),
    ],
)
def test_reserved_execution_retries_only_judgment(judgments, score):
    executor, request, target, target_response, judge, repository = execution(judgments)
    repository.attach_mock(target.generate, "generate_target")
    repository.attach_mock(judge.generate, "generate_judgment")

    result = executor.execute(request)

    assert target.generate.call_count == 1
    assert judge.generate.call_count == len(judgments)
    assert all(args == judge.generate.call_args for args in judge.generate.call_args_list)
    payload = json.loads(judge.generate.call_args.args[0])
    assert payload["response"] == target_response.text
    assert payload["reference_evidence"] == "reference"
    assert result.id == request.reserved_run_id
    assert result.response == target_response.text
    assert result.score == score
    assert result.criteria[0].score == score
    assert result.criteria[0].passed is (None if score is None else score >= 70)
    assert [entry[0] for entry in repository.mock_calls] == [
        "generate_target",
        "checkpoint",
        *["generate_judgment"] * len(judgments),
        "save",
    ]
    assert repository.mock_calls[1] == call.checkpoint(
        target_response, repository.mock_calls[1].args[1]
    )
    assert repository.save.call_args.args[0] is result
    if score is None:
        assert result.error["code"] == "evaluation_incomplete"
        assert result.criteria[0].status == "error"


def test_missing_reference_stops_before_provider_calls():
    executor, request, target, _, judge, repository = execution([], parameters={})
    with pytest.raises(ValueError, match="reference_evidence"):
        executor.execute(request)
    target.generate.assert_not_called()
    judge.generate.assert_not_called()
    assert not repository.mock_calls


def test_custom_rubric_retries_invalid_evidence():
    from app.evaluation.rubric_integration import evaluate_rubric

    judge = Mock()
    valid = {"score": 0.5, "rationale": "Partial credit.", "evidence": []}
    invalid = {**valid, "evidence": [{"source": "answer", "excerpt": "invented"}]}
    judge.generate.side_effect = [
        ProviderResponse(json.dumps(raw), "judge-model", {}) for raw in (invalid, valid)
    ]
    context = {"judge_provider": judge, "judge_model": "judge-model"}
    parameters = {
        "reference_evidence": "",
        "title": "Completeness",
        "instructions": "Check all steps.",
        "requires_reference": False,
    }

    assert evaluate_rubric("custom_row", "original answer", parameters, context, custom=True) == (
        None,
        0.5,
        "Partial credit.",
    )
    assert judge.generate.call_count == 2
    assert judge.generate.call_args_list[0] == judge.generate.call_args_list[1]


def test_assistant_api_saves_only_valid_retry(monkeypatch):
    provider, repository = Mock(), Mock()
    provider.name = "mock"
    provider.complete = AsyncMock(side_effect=["{", VALID])
    monkeypatch.setitem(app.dependency_overrides, get_assistant_provider, lambda: provider)
    monkeypatch.setitem(app.dependency_overrides, get_recommendation_repository, lambda: repository)

    result = TestClient(app).post("/assistant/suggest-criteria", json=REQUEST.model_dump())

    assert result.status_code == 200
    assert result.json()["requires_approval"] is True
    repository.save.assert_called_once_with(result.json())
    assert provider.complete.await_count == 2


@pytest.mark.parametrize(
    ("first_body", "attempts"),
    [
        (b"broken JSON", 2),
        (b'{"choices":[]}', 2),
        (b'{"choices":[{"message":{"refusal":"unsafe"}}]}', 1),
        (b'{"choices":[{"finish_reason":"content_filter","message":{}}]}', 1),
    ],
)
def test_openai_judge_envelope_handling(monkeypatch, first_body, attempts):
    from app.evaluation import providers

    valid = json.dumps(
        {"model": "judge-model", "choices": [{"message": {"content": judgment(0.8).text}}]}
    ).encode()
    responses = []
    for body in (first_body, valid):
        response = Mock()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.read.return_value = body
        responses.append(response)
    transport = Mock(side_effect=responses)
    monkeypatch.setattr(providers, "urlopen", transport)
    executor, request, _, _, _, _ = execution([])
    executor.judge_context["judge_provider"] = providers.OpenAICompatibleProvider(
        "test-key", "https://example.invalid"
    )

    result = executor.execute(request)

    assert transport.call_count == attempts
    assert result.score == (80 if attempts == 2 else None)
