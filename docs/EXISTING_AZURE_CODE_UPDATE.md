# Update the existing Azure App Service

This is a code update to an existing Linux Python 3.12 App Service. It preserves that app's URL, private PostgreSQL/runtime role, browser workspaces, server-owned target profiles, fixed assistant/judge connections, credentials, and audience/IP/network restrictions. No Azure operation was performed when preparing this source package.

## Prepare and inspect locally

Read START_HERE.md and FINAL_INTEGRATION_REPORT.md; run local verification. Keep the existing operator backup/recovery procedure. This package adds no database migration beyond **0007_browser_sessions**, and never migrates automatically on application startup.

```powershell
.\deployment\appservice\Build-P4AppService.ps1
```

Inspect `artifacts\app-code.zip` and its printed SHA-256. It contains backend source/catalog/migrations, built same-origin frontend assets, pinned requirements and `startup.sh`; no `.env`, frontend credentials or local deployment-state files. Build staging and generated output are separate from the complete source ZIP you received.

## Operator code upload

Install/sign in to Azure CLI with an authorized account. Obtain the existing subscription ID, resource group and App Service name from the operator's deployment records. Use the actual values below:

```powershell
.\deployment\appservice\Deploy-P4AppServiceCode.ps1 `
  -SubscriptionId '<existing-subscription-id>' `
  -ResourceGroup '<existing-resource-group>' `
  -AppName '<existing-app-service-name>'
```

The helper builds first, checks the existing Oryx build flag, then performs a ZIP code deployment. It deliberately does not call `appsettings set`, fetch role keys, run Bicep/provisioning helpers, migrate/reset a database, or alter authentication/network settings. If the existing `SCM_DO_BUILD_DURING_DEPLOYMENT` flag is not true, it stops for operator review rather than rewriting settings. The configured startup command should already execute `bash startup.sh`; the process uses exactly one worker.

The older `Common.ps1`, `Prepare-P4AppService.ps1`, `Use-P4CentralUS.ps1`, Deploy-P3 and Bicep files are historical provisioning references. Their hardcoded resources and unfinished OIDC configuration are not the code-update path. Do not run them to update the current cookie-based app.

## Schema and runtime role

For an app already at 0007, this integration needs no schema update. If its schema is older, use the existing explicit private-network migration procedure with the operator identity. `database_setup.py` preserves the dedicated `llm_harness_app` runtime login and grants runtime data access separately from migration administration. The App Service package includes it as `scripts/p4_database_setup.py`; an authorized operator can invoke that existing interactive procedure from the App Service SSH environment. Never set the runtime DATABASE_URL to the administrator login. Do not downgrade/reset or expose the private database.

## Preserve model settings

`LLM_PROVIDER=openai` is canonical. The older operator value `openai_compatible` is accepted as an alias, while `openai_compatible` remains the adapter/evidence provider name. Existing role endpoint/key fallback behavior is retained. Assistant and judge connections remain server-owned, independent of the selected target.

Existing target profiles that omit temperature continue omitting it. To explicitly permit user temperature overrides for a suitable model, an operator may configure `supports_temperature: true` and approved minimum/maximum values. See MODEL_EXECUTION_SETTINGS.md. This source delivery and the upload helper do not change existing profile settings. Revise profile revisions when model/connection/capability identity changes; exact reruns reject changed identities and retain archived parameters when only defaults change.

## Live acceptance after an operator uploads

Inspect Azure build/startup logs without exposing credentials, then check `/ready` reports 0007 and open the same existing app URL. Verify its HTTPS secure/HttpOnly session cookie, exact trusted origins, independent private browser contexts, reload/multiple tabs, approved profiles, fixed roles, preview/run/suite/evidence/review workflows and legacy evidence. Verify no production asset contacts a laptop URL.

Live Azure rollout/rollback, real model temperature support and reliability, private-network access, Entra/audience/IP policy, recovery, load/concurrency, provider costs and billing remain operator checks. Cookie workspace identity does not authenticate a named Entra person. Do not weaken web security or network policy to make a check pass.
