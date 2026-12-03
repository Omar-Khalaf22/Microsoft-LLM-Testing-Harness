"""Dedicated assistant and judge connections, legacy fallback, and endpoint approval."""

from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from pydantic import SecretStr, ValidationError

from app.config import Settings, TargetProfile
from app.evaluation.executor import TestExecutor as Executor
from app.evaluation.models import TestRequest as Request
from app.evaluation.providers import DemoProvider
from app.routes import assistant
from app.services.model_profiles import judge_context, resolve_profile, target_provider

TARGET_URL = "https://target.invalid/v1"
ASSISTANT_URL = "https://assistant.invalid/v1"
JUDGE_URL = "https://judge.invalid/v1"


def settings(**changes):
    values = {
        "database_url": "postgresql+psycopg://unused/unused",
        "llm_provider": "openai",
        "openai_base_url": TARGET_URL,
        "openai_api_key": "target-test-key",
        "assistant_base_url": ASSISTANT_URL,
        "assistant_api_key": "assistant-test-key",
        "assistant_model": "gpt-4.1-mini",
        "judge_base_url": JUDGE_URL,
        "judge_api_key": "judge-test-key",
        "judge_model": "gpt-4.1-mini",
        "judge_profile_id": "fixed-mini",
        "approved_model_endpoints": [TARGET_URL, ASSISTANT_URL, JUDGE_URL],
        "target_profiles": [TargetProfile(profile_id="target", model="gpt-4o")],
    }
    values.update(changes)
    return Settings(_env_file=None, **values)


def test_each_role_uses_its_own_endpoint_and_key(monkeypatch):
    config = settings()
    monkeypatch.setattr(assistant, "get_settings", lambda: config)
    helper = assistant.get_assistant_provider()
    target = target_provider(config, resolve_profile(config, "target"))
    judge = judge_context(config)
    assert (helper.base_url, helper._api_key) == (ASSISTANT_URL, "assistant-test-key")
    assert (target.base_url, target.api_key) == (TARGET_URL, "target-test-key")
    assert (judge["judge_provider"].base_url, judge["judge_provider"].api_key) == (
        JUDGE_URL,
        "judge-test-key",
    )
    assert judge["judge_endpoint"] == JUDGE_URL
    config.openai_base_url = "https://changed-target.invalid/v1"
    config.openai_api_key = SecretStr("changed-target-key")
    assert config.model_connection("assistant") == (ASSISTANT_URL, "assistant-test-key")
    assert config.model_connection("judge") == (JUDGE_URL, "judge-test-key")
    assert config.assistant_model == config.judge_model == "gpt-4.1-mini"


@pytest.mark.parametrize("role", ["assistant", "judge"])
def test_omitted_role_connection_preserves_existing_configuration(role):
    config = settings(**{f"{role}_base_url": "", f"{role}_api_key": ""})
    assert config.model_connection(role) == (TARGET_URL, "target-test-key")


@pytest.mark.parametrize("role", ["assistant", "judge"])
@pytest.mark.parametrize("missing", ["base_url", "api_key"])
def test_partial_role_connection_is_rejected(role, missing):
    with pytest.raises(ValidationError, match=f"both the {role} endpoint and API key"):
        settings(**{f"{role}_{missing}": ""})


@pytest.mark.parametrize("role", ["assistant", "judge"])
@pytest.mark.parametrize(
    "base_url", ["http://unapproved.invalid/v1", "https://unapproved.invalid/v1"]
)
def test_shared_deployment_requires_approved_https_for_each_role(role, base_url):
    with pytest.raises(ValidationError, match="server-approved HTTPS"):
        settings(app_env="production", **{f"{role}_base_url": base_url})


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://user:password@judge.invalid/v1",
        "https://judge.invalid/v1?key=private",
        "https://judge.invalid/v1#private",
        "https://[invalid/v1",
    ],
)
def test_invalid_role_endpoint_is_unavailable_even_if_listed(endpoint):
    config = settings(judge_base_url=endpoint, approved_model_endpoints=[endpoint])
    assert not config.model_connection_is_approved("judge")
    assert judge_context(config)["judge_provider"] is None


def test_runtime_missing_role_key_never_uses_target_key(monkeypatch):
    config = settings()
    config.assistant_api_key = SecretStr("")
    config.judge_api_key = SecretStr("")
    monkeypatch.setattr(assistant, "get_settings", lambda: config)
    with pytest.raises(HTTPException) as error:
        assistant.get_assistant_provider()
    assert error.value.status_code == 503
    assert judge_context(config)["judge_provider"] is None


def test_judge_and_assistant_work_without_a_target_key(monkeypatch):
    config = settings(openai_api_key="")
    monkeypatch.setattr(assistant, "get_settings", lambda: config)
    assert assistant.get_assistant_provider().base_url == ASSISTANT_URL
    assert judge_context(config)["judge_provider"].base_url == JUDGE_URL


def test_legacy_executor_uses_the_fixed_judge(monkeypatch):
    config = settings()
    monkeypatch.setattr("app.evaluation.executor.get_settings", lambda: config)
    seen = {}

    def evaluate(response, selected, context):
        seen.update(context)
        return None, [
            {
                "id": "factual_accuracy",
                "passed": None,
                "score": None,
                "detail": "Controlled evaluator result.",
                "status": "error",
            }
        ]

    monkeypatch.setattr("app.evaluation.executor.evaluate_selected", evaluate)
    request = Request(
        prompt="Explain the supplied facts.",
        criteria=[
            {
                "criterion_id": "factual_accuracy",
                "weight": 100,
                "parameters": {"reference_evidence": "Supplied facts."},
            }
        ],
        configuration_state="approved",
    )
    result = Executor(DemoProvider(), Mock(save=Mock(return_value=None))).execute(request)
    assert seen["judge_provider"].base_url == JUDGE_URL
    assert seen["judge_provider"].api_key == "judge-test-key"
    assert seen["judge_model"] == "gpt-4.1-mini"
    assert result.metadata["judge_endpoint"] == JUDGE_URL
