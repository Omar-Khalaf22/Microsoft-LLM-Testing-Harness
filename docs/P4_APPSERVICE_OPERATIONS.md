> Historical context. For this final integration use START_HERE.md and docs/EXISTING_AZURE_CODE_UPDATE.md. Older ports, inline UI flows and provisioning assumptions below may no longer apply.

# P4 App Service deployment

This is the sponsor-directed replacement for the Container Apps deployment in DDD V2, ADR 05. The application workflow and PostgreSQL schema stay the same. The React build remains served by FastAPI from the same origin. The cloud host changes to App Service's built-in Python 3.12 runtime, and credentials are stored in encrypted App Service settings instead of Key Vault references.

Live checks found PostgreSQL provisioning restrictions in East US, East US 2, South Central US, and West US 2, and zero B1 App Service quota in Central US and North Central US. West US 3 passed B1 hosting validation and created the P4 plan and private network, but creation of the old PostgreSQL Standard_B1ms size failed with SkuNotAvailable despite passing full deployment validation. The newer 2026-10-01 capabilities API lists Standard_B2ats_v2 in West US 3: two vCores and 1 GiB total memory. This recovery update selects that size and reuses the existing West US 3 resources. A capability listing or accepted validation does not guarantee actual provisioning capacity. The resource group metadata and existing AI resources keep their current locations.

This package is preparation for a live deployment. Compilation and local tests do not establish that Azure resources have been created or that the final acceptance checks pass.

## Access boundaries

- Use the existing subscription `9a52bf2f-3b8e-4064-9d33-19dc20e95849` and resource group `CapstoneFall2026` whose resource group metadata is in East US. The selected location for App Service, its network, and PostgreSQL is West US 3.
- Do not create or modify resources in `AITesting`. Deployment reads the existing GPT-4o account key using the access already exercised during live checks.
- No role assignments, registry, Key Vault, deployment service principal, or subscription-wide permission changes are created.
- PostgreSQL has no public database endpoint. The application reaches it through a virtual network and private DNS.
- The initial web app and its deployment/SSH endpoint allow only the operator's current public IPv4 address. All other source addresses are denied. The script discovers that IP through `https://api.ipify.org`, or accepts `-OperatorIp`.
- The runtime login `llm_harness_app` receives SELECT, INSERT, and UPDATE on application tables, sequence usage, and read-only schema revision access. It does not own the database or tables, and cannot create tables, manage roles, or delete evidence.
- Only the explicit operator migration process uses the administrator password, entered through a hidden terminal prompt. It is never stored in App Service settings or application code.
- Azure authentication remains `oidc` in production. Empty sign-in settings deny API access. Do not enable development identity in Azure.
- FTP and SCM publishing-password authentication are disabled. Azure CLI deployment uses your existing signed-in Azure identity.

## 1. Preserve work and install the additive files

Use the bundle's `Apply-P4AppService.ps1`. It checks the reported commit, validates every payload checksum, backs up tracked changes and the known untracked routing source files outside the repository, creates `omar-p4-appservice`, and copies only new deployment/documentation files. It does not reset, stash, commit, push, or overwrite the existing model-routing/UI edits. Existing untracked ZIP archives stay where they are.

## 2. Run preflight

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deployment\appservice\Prepare-P4AppService.ps1 -Location westus3
```

This checks the approved tenant/group, provider registration, subscription-specific PostgreSQL 16/Standard_B2ats_v2 listing using the newer API, Linux B1 listing, current regional retail prices, and the existing resource list. It rejects an explicitly restricted offering or a size with unexpected CPU/memory metadata. It retries pricing HTTP 429 responses with bounded waits and never substitutes stale prices. Batsv2 compute is priced per vCore, so the estimate includes two compute units. It does not create Azure resources or register providers automatically. Share a failure before proceeding rather than widening access or changing SKUs blindly.

## 3. Resume the partial West US 3 deployment

The earlier East US plan/network/link were already removed by the checked cleanup. The latest inventory confirms the P4 plan and network are in West US 3, with no PostgreSQL server listed. Do not rerun the legacy `Use-P4CentralUS.ps1` cleanup workflow. After installing this update, provision directly:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deployment\appservice\Prepare-P4AppService.ps1 -Location westus3 -Provision
```

This validates the full Azure deployment and then incrementally creates or reuses resources in West US 3: one Linux B1 App Service plan, one Python web app, PostgreSQL B2ats_v2 with 32 GB storage and seven-day local backups, a virtual network with two delegated subnets, and private DNS. It uses the same P4 resource names, without deleting the plan/network or touching the existing AI resource. The default prefix is `ms1-harness-p4`. The selected database has half the memory of the rejected B1ms size. Treat it as a small development/capstone baseline and measure memory, connections, and workload performance before accepting it. No automatic upgrade to a more expensive size is performed.

Enter the valid database administrator password you saved at the hidden prompt. A different random application password is generated automatically or reused from the interrupted initial deployment. That runtime password is protected by Windows DPAPI in a current-user-only directory under `%LOCALAPPDATA%\LLMHarness\P4AppService`, for resuming a failed initial provisioning attempt. The temporary parameter file is in the same restricted directory and is removed in `finally`. No secret goes into Git, the ZIP, or console output.

Once infrastructure succeeds, `deployment.json` in that directory records names, URLs, and the operator IP, without credentials. Do not rerun the infrastructure template after configuring sign-in, because its initial auth values are deliberately empty. Use the code deployment script for later source changes.

## 4. Deploy application code

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deployment\appservice\Deploy-P4AppServiceCode.ps1
```

Node/npm must be available. The builder runs `npm ci` and the frontend production build, then creates an allowlisted source ZIP with the built frontend, Python app, catalog, migrations, constraints, and startup script. It excludes `.env`, virtual environments, tests, Git, keys, and local database files. Azure's build installs the constrained Python dependencies.

The model settings preserve GPT-4o for target/preview and fixed GPT-4.1-mini for assistant/judge, with separate approved endpoints and credentials. The existing AI resources are read, not redeployed, and capacity is not changed. New cloud database tables are not populated from the local demo database automatically. Preserve local history, then use the authenticated evidence transfer workflow when available.

## 5. Set up the private database once

Open the new App Service in the Azure portal. Select **Development Tools > SSH** and open the application shell. This uses your existing Azure operator login. It does not open PostgreSQL to the internet.

The shell must use the deployed app directory and its active Python environment. In standard Oryx Python deployments, inspect `APP_PATH` and the startup output. If a shell starts outside the app environment, activate its `antenv` before running the helper. Do not dump environment variables or paste connection strings into chat.

```bash
cd "$APP_PATH"
if [ -f antenv/bin/activate ]; then . antenv/bin/activate; fi
python scripts/p4_database_setup.py
```

If `APP_PATH` is unset or the files are not there, stop and report only that condition. Do not guess a migration directory or run a different application's migration.

Enter the administrator password at the hidden prompt. The helper obtains the restricted app connection from the process environment, uses the administrator connection only inside this short-lived process, takes a PostgreSQL advisory lock, applies Alembic migrations, and grants runtime permissions. It then connects as the runtime login to verify the schema and privilege restrictions. A generic failure does not print connection strings or SQL password literals.

## 6. Check the restricted deployment

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deployment\appservice\Test-P4AppService.ps1
```

`/health` should report `ok`. `/history/runs` must reject unauthenticated requests. `/ready` remains 503 until both database setup and real sign-in are configured. A deployed code package or an accepted CLI command is not proof of a usable release.

## 7. Complete sign-in and release evidence

At the November 26 checkpoint, no team member's Entra application registration or browser sign-in implementation had been confirmed. The existing API supports server-verified OIDC bearer tokens and a subject allowlist, but the browser adapter is still required. Complete a single-tenant registration/browser token flow and per-user authorization, verify allowed and denied users, then review the web ingress rules for the team. Keep the SCM operator restriction. Do not substitute a shared development identity, stored administrator password, tenant-wide access, or an unverified trusted header.

Finish live custom-rubric judge verification/calibration, end-to-end save/run/history checks, restart persistence, recovery/restore evidence, and workload performance checks. Record actual Azure usage before claiming the USD 100 monthly target has been demonstrated. No overall cloud acceptance is claimed by this package.

## Cost baseline

The West US 3 Retail Prices API lookup returned USD 0.017/hour for Linux B1 App Service, USD 0.018 per vCore-hour for PostgreSQL Batsv2, and USD 0.115/GB-month for storage. Standard_B2ats_v2 has two vCores, so database compute is USD 0.036/hour. At 730 hours and 32 GB storage, the base is **USD 42.37/month**: USD 12.41 app hosting + USD 26.28 database compute + USD 3.68 storage. Add private DNS, excess backup storage, network usage, AI tokens/retries, and applicable charges. This replaces the USD 28.50 estimate for the database size that Azure rejected. The overall project target remains USD 100/month; this update raises the script's internal base-hosting safety threshold from USD 40 to USD 45 to accommodate the corrected configuration. The preflight refreshes prices and stops above that threshold. This is an estimate, not a bill or enforced spending cap. The existing app plan incurs charges while idle; keep track of it if database provisioning remains blocked.

Sources:
- https://learn.microsoft.com/azure/app-service/tutorial-python-postgresql-app-fastapi
- https://learn.microsoft.com/azure/app-service/overview-vnet-integration
- https://learn.microsoft.com/azure/app-service/configure-common
- https://learn.microsoft.com/azure/app-service/configure-basic-auth-disable
- https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices

## Documentation changes and rollback

Update DDD ADR 05, physical hosting diagrams, credentials, release/migration procedures, and cost assumptions for this topology. Keep SRS Azure hosting, PostgreSQL, authenticated attribution, fixed model roles, immutable evidence, single-worker baseline, and acceptance requirements.

Changing IP addresses can block both app and SCM access. Azure ARM management remains available with your existing permissions. Update the exact operator allow rule through App Service Networking before retrying deployment or SSH. Do not switch the default rule to Allow as a shortcut.

For a code rollback, build and deploy a known compatible source version through the same script. Do not downgrade or erase the database automatically. Stopping the web app does not stop App Service plan or database billing. Remove only reviewed P4 hosting resources when retiring this deployment, never the entire shared resource group or the existing AI resource.
