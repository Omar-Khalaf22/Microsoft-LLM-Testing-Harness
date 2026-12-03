# Target execution settings contract

Definitions contain prompts, objectives, criteria and system instructions. Choosing target/temperature does not create a definition version. Approved versions and run evidence remain immutable.

`GET /model-profiles` exposes model/deployment names, stable profile IDs/revisions, effective defaults and the server-approved `parameter_schema`. It exposes no endpoint credentials. The dropdown displays names with a minimal profile-ID disambiguation only when names collide.

Operator `TARGET_PROFILES` example (replace model/deployment/profile values with approved ones):

```json
[
  {"profile_id":"approved-target","profile_revision":1,"model":"YOUR_DEPLOYMENT","temperature":0.2,"supports_temperature":true,"temperature_minimum":0,"temperature_maximum":2},
  {"profile_id":"model-default-only","profile_revision":1,"model":"YOUR_OTHER_DEPLOYMENT","supports_temperature":false}
]
```

For backward compatibility, profiles with a temperature and no capability flag support the existing 0–2 range; profiles omitting both temperature and the capability flag continue to omit temperature. Explicit support can be declared without a default. The default UI for a never-run version is unselected/0.2; an out-of-capability 0.2 must be corrected rather than silently clamped. An explicit model-default checkbox sends `{}` and preserves prior intentional omission.

Preview request:

```json
{"test":{"test_id":"SAVED_TEST_ID","test_version":2},"profile_id":"approved-target","parameters":{"temperature":0.37}}
```

Execution/suite request:

```json
{"test":{"test_id":"SAVED_TEST_ID","test_version":2},"profile_ids":["approved-target"],"profile_parameters":{"approved-target":{"temperature":0.37}},"idempotency_key":"NEW_UNIQUE_REQUEST_ID","previews":{"1:1":{"preview_id":"REVIEWED_PREVIEW_ID","confirmed":true}}}
```

Use `suite: {suite_id, suite_revision}` instead of `test` for suites. Preview is optional in the existing workflow; when supplied it must match the exact definition and effective profile/parameters. A completed preview requires review in the UI; a technical failure requires explicit acknowledgment if continuing with that preview. Neither target execution nor preview uses the assistant/judge retry feature.

`parameters: {}` means omit temperature. Omitting the entire override preserves old API-client behavior using the configured profile default. Only finite JSON numeric temperature values within the approved schema are accepted. Null, booleans, numeric strings, unselected profile overrides and operator-owned fields are rejected before reservation/inference. The server resolves endpoints, credentials, requested model, revision and connection identity.

`GET /tests/{id}/versions/{version}/execution-settings` queries the newest saved run for that exact authorized version, independently of history pagination. Its response preserves effective parameters and returns an actionable compatibility error for changed/unavailable profiles. A run with no archived profile is identified as historical instead of inventing provenance.

`POST /runs/{id}/rerun` without an override uses the archived profile/parameters. Changed defaults do not change it; identity/revision/capability changes cause a compatibility error. Explicit new settings are chosen through the normal saved-version execution flow. Effective profile, parameters and preview hash are frozen in reservation and immutable result snapshots and exported evidence.

Assistant and judge roles remain fixed server-side. One retry is allowed only for eligible assistant/judge transient transport/status or malformed-output failures; authentication, permission, refused and unsupported-criterion/configuration errors are excluded. A judge that exhausts valid output leaves null/incomplete evaluation rather than a manufactured pass or zero.
