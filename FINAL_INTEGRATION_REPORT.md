# Final integration report

Prepared December 3, 2026. This is the complete updated application source, with local setup, tests and an existing-App-Service code-update procedure. No remote push, publication, Azure deployment, cloud provisioning or live setting change was performed. The older local projects and databases were left intact.

## Integrated behavior

Ahmad's green/cream identity, dark mode, contextual help, numbered criteria and saved-test/version/run sidebar remain. Four numbered destinations are available directly: Configure, Results, Compare and Suites. Tab changes retain configuration, comparison and suite drafts. Library controls are expandable in Configure so test fields appear immediately. Import stays in that heading; export stays beside the selected result's execution state. Completed progress collapses to a small reopening control; its X hides the panel while polling/execution continue. New execution shows progress again.

Model choice and temperature now belong to execution of a saved approved version. The early model textbox and inline-run controls are removed from the normal UI. Slider/textbox values remain synchronized, including keyboard changes and values such as 0.333. Server-declared capabilities/ranges validate overrides; unsupported/default-only settings omit temperature. Profile labels show deployment/model names, with an ID only to disambiguate duplicate names.

A never-run version starts unselected at 0.2. A dedicated authorized query restores the latest run for the exact test/version, independently of sidebar pagination or another workspace. Preview hashes include effective profile/parameters; model/temperature/default changes clear UI confirmation and mismatched previews are rejected server-side. Run/suite snapshots and evidence retain actual settings. Exact reruns preserve archived parameters when defaults change; removed/changed identity, revision or capability produces an actionable error. These settings do not change fixed assistant/judge connections. No schema migration was added for execution settings.

All **112 supported evaluators** and Lina's scoring/rounding/configuration regressions are integrated. The UI offers collapsed searchable categories with keyboard navigation, schema-derived parameter fields and advanced JSON. Invalid/incomplete edits invalidate the parent configuration instead of reusing stale values. Numeric zero, null, booleans, strings, arrays and objects retain their types. Allocation must total 100.00 points. Tests check every catalog example with the frontend validator; the backend remains authoritative for evaluator-specific validation.

Assistant schemas/prompts use the shared full runtime registry. A mocked expanded `mathematical_correctness` recommendation is validated, persisted, saved as criteria and executed. Suggestions remain reviewable drafts and retain manual, modified, custom and mandatory rows; the user resolves allocation changes before saving/approving.

The single-retry policy applies only to eligible assistant/judge requests, with a maximum of two attempts. It retains the branch's transient status/transport and malformed-output categories and authentication, permission, refusal and configuration exclusions. Target inference and preview remain single attempts. Exhausted judgments retain technical/incomplete evaluation and null totals. Persistence/reservation/review operations are outside the retry loop.

Mandatory gates preserve numerical scores. Critical custom rubrics expose a 0–100 minimum with at most two decimals and a UI default of 100, measured against that criterion's attainment. Execution state, automated score, mandatory acceptance and human review remain separate. Failed gates show readable criterion names and retain IDs. Result metadata preserves `overall_status` and `failed_critical_criteria`; transfer validates recorded acceptance against saved evidence. Historical evidence without a decision stays unrecorded.

The deterministic proofs include **90/100 with acceptance FAIL** for a failed 10-point mandatory JSON check, and **95/100 FAIL at an 80% custom minimum versus 95/100 PASS at 70%**, while the earlier run remains unchanged. A human review of 87 also leaves the automated 90/FAIL unchanged.

Cookie migration **0007_browser_sessions**, private browser workspaces, CSRF, exact origins, secure production cookies/lifetimes, scoped records, raw evidence transfer, idempotent reservations, no replay after cookie loss and single-worker coordination are preserved. Anonymous browser attribution is explicit. Review submission waits for identity loading and offers an identity reload after failure.

Production assets always use the same origin, even with a stale laptop VITE_API_BASE_URL. Canonical `LLM_PROVIDER=openai` and the older operator alias `openai_compatible` both work; adapter/evidence metadata retains its existing provider name. Role credentials and approved connection policy remain server-owned. The code-upload helper no longer loads hardcoded deployment context, fetches keys or overwrites live settings.

## Exact inputs and integration

All requested branch heads matched the brief when fetched. Ancestry/diffs were inspected before source integration.

| Source | Commit / checksum | Use |
| --- | --- | --- |
| final-UI | `3e6282319e92361e642ee6aec52559d4f35e9ffd` | UI foundation |
| Ahmad-prototype4.1 | `e1c4918465a1aa676e6469c704092df966d157f4` | Already in final-UI ancestry |
| lina-ui-redesign | `3886fc31b6e86e5e3ecac70e42dd050c86d46625` | Selected destination/allocation/attainment/overview behavior adapted to the existing theme |
| lina-prototype4-scoring | `41ed3f5d8ad5a7bccf8b7126b0b63c33f2824e51` | Catalog, evaluators and scoring tests |
| codex/pranjal-llm-single-retry | `48f220d03f291acff91360138a3ca5f98e579434` | Backend retry feature diff |
| codex/pranjal-critical-gating | `664fd030afdcc01980c0167aedf97b44d571c835` | Separate gating feature diff |
| CookieAccess ZIP | SHA-256 `24d514109d769219486fb2d1f2e55ab30f0a993c5bfad036dcd716edca517408` | Cookie/cloud/role foundation; all **223 manifest hashes reverified**, zero mismatches |

The ZIP records original base `03a657a5028867157dccfc7084831070e203012c` and implementation `88e885b17c24c29b4e4a03e0c892d66afca22b01`. Integration used three-way source comparisons against the appropriate bases, preserving its newer cookie/cloud work instead of replacing the backend. App/package/review UI conflicts retained cookie initialization, anonymous attribution and Ahmad's controls. The malformed-judge critical test now expects the actual two-attempt policy while retaining target-once and incomplete-result assertions.

The old assistant-registry branch (`07e7b07dc36f51381ff766ffa2a6a55d06abd3d2`, October 22) was inspected and not used; it predates and would discard newer storage/custom/cookie work. The existing current assistant already derives contracts from the registry.

All ten original attached PNG screenshots were visually inspected before implementation; their appendix mapping/checksums are in SOURCE_BASELINE.json. Source inputs/screenshots are excluded from the release. Historical prototype documents, browser flows and provisioning helpers are marked historical. Current browser entry points are `test:e2e` and `test:e2e:sessions`.

## Executed checks

These are combined-application results, not inherited branch counts. Providers were deterministic demos/mocks; no paid model calls were made.

| Check | Result |
| --- | --- |
| Full backend suite, real disposable PostgreSQL 16, migrations applied | **2,264 passed**, 23 collection/deprecation warnings, zero failures; repeated from the clean extracted source |
| Backend Ruff lint and format | Passed; 207 backend Python files checked/formatted |
| Evidence schema drift check | Passed; transport schema remains 4.0 |
| Registry/evaluator examples, edge/invalid/adversarial matrices, expanded assistant, retry/gating, storage/review/approval regressions | Passed within the full backend suite |
| Effective settings through preview/run/suite/rerun; mismatch, capabilities, unauthorized fields, exact-version/pagination/workspace restore | Passed deterministic HTTP/storage/provider tests |
| Frontend controls | **25 passed**, including all 112 catalog parameter examples, typed/invalid values, hierarchy keyboard use, decimal/default temperature, prefilled labels, identity loading and hidden progress polling |
| TypeScript and Vite production build | Passed on Windows Node 24 and Linux Node 22; deliberately stale API base absent from production assets |
| Actual Chromium UI → API → PostgreSQL workflow | Passed save → approve → settings → preview → execution → results → comparison/third-run/swap → suite/reorder → review → export/import |
| Browser session workflow | Passed independent contexts, single-flight bootstrap, reload/multiple tabs, private data, CSRF/origin rejection, foreign access rejection, evidence transfer and cookie loss without write replay |
| Rendered layouts | Inspected desktop 1366×768 light/dark, mobile 390×844 and 320×844; main tasks/desktop score visible, history initially collapsed on narrow screens, no horizontal document overflow |
| Clean extraction / Windows operation | First-time pinned installs, build, migrations, startup and readiness passed from a folder with spaces using Windows PowerShell 5.1; current verification stages passed there as well |
| Linux Docker application build | Passed, including pinned Python dependencies and compiled frontend; this is a build check, not a live Azure/container load test |
| Local App Service archive builder | Passed under Windows PowerShell 5.1; required migrations/catalog/assets, Linux ZIP entry paths and excluded-file checks verified; no Azure command executed |
| npm audit | Zero known advisories after updating inherited Vitest development tooling to compatible 5.1.2 |
| Source/ZIP verification | Exact file hashes, ZIP CRC, safe paths, unique entries and entry/manifest agreement verified by the supplied package verifier; delivered ZIP hash is in the external package receipt |

Local commands were `scripts/Start-Local.ps1`, `scripts/Test-Final.ps1` (backend suite plus subsequent frontend/browser iterations using its explicit `-SkipBackendTests` option), `python -m ruff check`, `ruff format --check`, `python -m app.storage.schema --check`, `npm test`, `npm run build`, both current browser scripts, `npm audit --json`, `docker compose ... config --quiet`, `docker build`, and the local App Service build helper. PowerShell 5.1 stderr/quoting differences, PostgreSQL TCP readiness and the shared-catalog test loader were corrected through clean-copy execution. Both PowerShell 5.1 and 7 were used locally.

Curated successful logs/XML are under `verification/release`. Generated dependencies, browser runtimes, screenshots and temporary databases are excluded. Updated GitHub Actions jobs mirror the backend/frontend/browser/build checks; remote Actions were not triggered because no branch was pushed.

The inherited development-tool advisories were checked against the maintainers' [Vitest advisory](https://github.com/vitest-dev/vitest/security/advisories/GHSA-82fw-gwwq-j7x9) and [Tinypool advisory](https://github.com/tinylibs/tinypool/security/advisories/GHSA-85c8-ppgw-ccpr), then resolved through the lockfile and rerun tests. The audit result is a dated dependency check, not a claim of exhaustive security assurance.

## Package and operator limits

The complete source includes frontend/backend, migrations/catalog, tests/schemas/examples, locks/constraints, CI and local/cloud operation scripts. START_HERE.md is the current Windows entry point. Installed dependencies/assets are rebuilt by its scripts. PACKAGE_MANIFEST.sha256 covers every delivered file except itself; the external receipt covers the archive checksum. The ZIP contains no .git, real .env, credentials, deployment-state/password files, dependencies/caches/volumes/dumps, browser authority, input screenshots, nested overlays or backup sources.

The local demo uses an isolated path-derived PostgreSQL project and one UI/API port (8027). Verification uses separate disposable databases/ports. Port conflicts produce errors; no unrelated process or older database is reset. Test cleanup stops only its own server and uniquely named/labeled container. Private database/runtime-role and explicit administrator migration procedures remain intact.

**Remaining operator checks:** actual Azure code rollout/rollback and private-network/runtime-role access; real provider/model temperature capabilities and reliability; real HTTPS deployment/cookie/audience/IP configuration; recovery, load/concurrency, latency under live traffic, costs and billing. No such live results are claimed. The same existing App Service keeps its URL when the operator uploads to that app; this source package does not perform that upload or change settings. Existing profiles that intentionally omit temperature keep doing so until an operator explicitly revises capability configuration.
