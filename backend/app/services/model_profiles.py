"""Resolve request profile IDs from trusted server configuration."""

from hashlib import sha256
from typing import Literal

from app.config import Settings, TargetProfile
from app.evaluation.providers import DemoJudgeProvider, DemoProvider, OpenAICompatibleProvider
from app.storage.errors import Conflict, NotFound
from app.storage.records import ProfileSelection

DEMO_MODELS = (
    "demo-outlook-a",
    "demo-outlook-b",
    "demo-mining-a",
    "demo-mining-b",
    "demo-mining-missing",
    "demo-mining-duplicate",
    "demo-json-v1",
    "demo-strong-v1",
)
OPENAI_MODELS = ("gpt-4.1-mini", "gpt-5.4-mini", "gpt-5.4")


def profiles(settings: Settings) -> dict[str, ProfileSelection]:
    mode = settings.llm_provider.strip().lower()
    targets = settings.target_profiles
    if mode == "demo":
        provider, endpoint_id = DemoProvider.name, "in-process-demo"
        targets = targets or [
            TargetProfile(profile_id=m, model=m, temperature=0.2) for m in DEMO_MODELS
        ]
    elif mode == "openai" and settings.model_connection_is_approved():
        provider = OpenAICompatibleProvider.name
        base_url = settings.openai_base_url.rstrip("/")
        fingerprint = sha256(base_url.encode()).hexdigest()[:24]
        endpoint_id = "openai-" + fingerprint
        if not targets and base_url == "https://api.openai.com/v1":
            targets = [TargetProfile(profile_id=m, model=m, temperature=0.2) for m in OPENAI_MODELS]
    else:
        return {}
    return {
        p.profile_id: ProfileSelection(
            profile_id=p.profile_id,
            profile_revision=p.profile_revision,
            provider=provider,
            endpoint_id=endpoint_id,
            requested_model=p.model,
            parameter_schema={
                "type": "object",
                "properties": {
                    "temperature": {
                        "type": "number",
                        "minimum": p.temperature_minimum,
                        "maximum": p.temperature_maximum,
                    }
                }
                if p.supports_temperature
                else {},
                "additionalProperties": False,
            },
            parameters={"temperature": p.temperature} if p.temperature is not None else {},
        )
        for p in targets
    }


def resolve_profile(
    settings: Settings, profile_id: str, parameters: dict | None = None
) -> ProfileSelection:
    profile = profiles(settings).get(profile_id)
    if profile is None:
        raise NotFound("The approved model profile is unavailable.")
    if parameters is not None:
        # ProfileSelection validates overrides against the operator-owned schema.
        # Neither this DTO nor the HTTP input accepts model/endpoint/revision overrides.
        profile = ProfileSelection.model_validate(
            {**profile.model_dump(), "parameters": parameters}
        )
    return profile


def resolve_archived(settings: Settings, archived: ProfileSelection) -> ProfileSelection:
    try:
        current = resolve_profile(settings, archived.profile_id)
    except NotFound:
        raise Conflict("The saved profile is unavailable. Choose an approved profile.") from None
    # Changing a profile's *defaults* must never change an exact rerun. Identity,
    # revision and capability changes require an explicit new execution instead.
    if current.model_copy(update={"parameters": archived.parameters}) != archived:
        raise Conflict(
            "The saved profile identity, revision or capability changed. "
            "Open the test and choose an approved profile for a new execution."
        )
    return archived


def target_provider(settings: Settings, selection: ProfileSelection):
    if selection.provider == DemoProvider.name:
        return DemoProvider()
    return _openai_provider(settings)


def judge_context(settings: Settings) -> dict:
    if settings.llm_provider.strip().lower() == "demo":
        return {
            "judge_provider": DemoJudgeProvider(),
            "judge_model": "demo-rubric-judge-v1",
            "judge_profile_id": "local-demo-judge",
            "judge_profile_revision": 1,
        }
    provider = None
    if settings.judge_model and settings.model_connection_is_approved("judge"):
        provider = _openai_provider(settings, "judge")
    return {
        "judge_provider": provider,
        "judge_model": settings.judge_model or None,
        "judge_profile_id": settings.judge_profile_id or None,
        "judge_profile_revision": settings.judge_profile_revision if settings.judge_model else None,
        "judge_endpoint": getattr(provider, "base_url", None),
    }


def _openai_provider(settings: Settings, role: Literal["target", "assistant", "judge"] = "target"):
    base_url, api_key = settings.model_connection(role)
    return OpenAICompatibleProvider(
        api_key=api_key,
        base_url=base_url,
    )
