"""Deterministic browser-test server. Never use this entry point in production.

One-second local target attempts make hide/reopen progress verifiable while real
UI/API/database work is active. The fixed mock judge awards custom rows 75%.
No network provider, credentials, target replay or browser security overrides.
"""

import json
import time

from app.config import get_settings
from app.evaluation.interpretation import PREVIEW_INSTRUCTIONS
from app.evaluation.providers import DemoJudgeProvider, DemoProvider, ProviderResponse
from app.main import app  # noqa: F401 - uvicorn entry point
from app.routes import saved
from app.services import execution_coordinator

if get_settings().llm_provider != "demo" or get_settings().app_env != "development":
    raise RuntimeError("The verification server requires development mode and demo providers.")


class BrowserDemoTarget(DemoProvider):
    def generate(self, prompt, model, temperature, system_prompt):
        if system_prompt != PREVIEW_INSTRUCTIONS:
            time.sleep(1.2)
        return super().generate(prompt, model, temperature, system_prompt)


class BrowserDemoJudge(DemoJudgeProvider):
    def generate(self, prompt, model, temperature, system_prompt):
        payload = json.loads(prompt)
        if "rubric" in payload:
            return ProviderResponse(
                json.dumps(
                    {
                        "score": 0.75,
                        "rationale": "Deterministic 75% browser fixture.",
                        "evidence": [],
                    }
                ),
                model,
                {},
            )
        return super().generate(prompt, model, temperature, system_prompt)


def fixed_judge(_settings):
    return {
        "judge_provider": BrowserDemoJudge(),
        "judge_model": "demo-fixed-judge",
        "judge_profile_id": "browser-fixture-judge",
        "judge_profile_revision": 1,
    }


saved.target_provider = lambda *_: BrowserDemoTarget()
execution_coordinator.target_provider = lambda *_: BrowserDemoTarget()
execution_coordinator.judge_context = fixed_judge
