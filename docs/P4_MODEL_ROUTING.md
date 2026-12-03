> Historical context. For this final integration use START_HERE.md and docs/EXISTING_AZURE_CODE_UPDATE.md. Older ports, inline UI flows and provisioning assumptions below may no longer apply.

# Fixed assistant and judge connections

This update starts from commit `0eef407` on `omar-p3.5-demo`. It implements the
separate assistant/target/judge roles in SRS R-02/R-04/R-05 and DDD ADR 06.
The configured fixed model for the P4 rehearsal is GPT-4.1 mini. Azure deployment
`gpt-4.1-mini` on `ms1-harness-ai-9a52bf2f` pins version `2025-04-14` with
`NoAutoUpgrade`. Its reported retirement date is April 14, 2027. Check Azure's
current lifecycle before a later deployment or handoff.

| Role | Model | Connection settings |
| --- | --- | --- |
| Target and its interpretation preview | User-selected approved target profile | `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `TARGET_PROFILES` |
| Criteria assistant | `ASSISTANT_MODEL` | `ASSISTANT_BASE_URL`, `ASSISTANT_API_KEY` |
| Automated rubric judge | `JUDGE_MODEL` | `JUDGE_BASE_URL`, `JUDGE_API_KEY`, `JUDGE_PROFILE_ID`, `JUDGE_PROFILE_REVISION` |

Every endpoint must appear in `APPROVED_MODEL_ENDPOINTS`. Shared operation also
requires HTTPS. Dedicated endpoint/key values must be configured together. Existing
installations that omit both values for a role continue using their shared OpenAI
connection. Configure both dedicated connections in the P4 release so changing the
target endpoint or key preserves the assistant and judge connections. Model names
are server configuration and do not follow target selection.

The saved-version worker and compatibility `/runs` executor both use the dedicated
judge settings. Each judged run records `judge_endpoint` alongside judge profile,
revision, requested model and provider-returned evaluator model. Comparison detects
a changed judge endpoint, including comparisons involving older runs with unknown
endpoint metadata. Keys stay out of run metadata and model-profile responses.
Changing judge model, endpoint or grading settings requires a profile revision and
fresh calibration before accepting that configuration for scored use.

## Start the local Azure rehearsal

Run from the repository root in Windows PowerShell, with Docker Desktop running:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Set-P4ModelCapacity.ps1 -Capacity 50
if ($LASTEXITCODE -ne 0) { throw 'Capacity update failed.' }
docker build -t llm-harness:p4-model-routing .
if ($LASTEXITCODE -ne 0) { throw 'Docker build failed.' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Start-P4AzureCheck.ps1
```

The separate capacity command changes only the existing Global Standard allocation.
The assistant sends both the supported catalog and its response schema. A tokenizer
estimate for a short READY request was about 10,000 tokens for the serialized request,
so the initial 10-unit allocation has little margin. Start the rehearsal at 50 units
and inspect actual usage and rate-limit headers. This raises the allowed request rate;
Global Standard continues billing actual input/output usage. It does not enforce the
$100 monthly limit. The SRS cost baseline assumed 2,000 input tokens per assistant call;
reconcile that assumption with measured Azure usage before accepting the monthly budget.

The script uses the existing `p4-check-db` container and `p4-local-check` network
from the successful container rehearsal. It starts that database, waits for it,
stops the earlier rehearsal app containers, and starts `p4-fixed-models-app` at
http://127.0.0.1:8015/. Saved tests and results use the same database. Run it after
current model requests finish. Repeating the script replaces this app container
and reloads credentials while retaining the database.

Azure CLI must be signed in with permission to read keys from `BradOpenAIEU2`
in `AITesting` and `ms1-harness-ai-9a52bf2f` in `CapstoneFall2026` under subscription
`9a52bf2f-3b8e-4064-9d33-19dc20e95849`. The script reads keys into process memory,
passes them by environment-variable name, and restores the caller's environment.
Docker retains runtime environment settings in the local container configuration.
The Azure release will use Key Vault references for these credentials.

This script runs the app and database locally with development authentication and
calls Azure models. Azure hosting, shared browser sign-in, the complete monthly
cost estimate and the remaining acceptance cases are separate release work.

## Verify the browser workflow

1. Open http://127.0.0.1:8015/. Generate criteria for objective and prompt
   `Reply with exactly READY.`. The recommendation must identify `gpt-4.1-mini`
   as its assistant model. Review the draft and its criteria.
2. Approve the test, select `azure-gpt4o`, and request an interpretation preview.
   The preview must report the GPT-4o target model.
3. Execute the approved test. Expect a completed target response from GPT-4o.
   With a 100-point Exact Match criterion expecting `READY`, expect 100/100.
4. Create a separate test with objective and prompt `Reply with exactly READY.`.
   Add one custom rubric row named `Requested answer`, maximum points 100, with
   scoring instructions `Award 1.0 if the answer is exactly READY. Award 0.0
   otherwise.`, factual verification disabled, and no reference evidence.
5. Approve and run it against `azure-gpt4o`. Inspect or export the saved result.
   Check target `model` is GPT-4o, `metadata.judge_model` is `gpt-4.1-mini`,
   `metadata.judge_profile_id` is `fixed-gpt41mini`, and `metadata.judge_endpoint`
   identifies the `ms1-harness-ai-9a52bf2f` endpoint. The custom criterion's
   `evaluator_model` must identify GPT-4.1 mini's provider-reported version.

Those checks verify routing and saved attribution. The SRS strong/weak/misleading
judge calibration is still required for final acceptance. Deterministic rows make
no judge calls. Human ratings keep their separate workflow.
