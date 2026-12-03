# Start here — final integrated harness

Extract the complete ZIP into a **new folder**, such as `C:\USF\Harness-Final`. Open the inner application folder containing **START_HERE.md, frontend, backend and scripts** in VS Code (for example `C:\USF\Harness-Final\Microsoft-LLM-Testing-Harness-Final-Integration`). Keep your older project folders and databases.

## Local Windows demo

Install Python **3.12**, Node.js **22.12+ or 24 LTS**, and Docker Desktop. Start Docker Desktop with Linux containers. Git and Azure CLI are not required for this local demo.

Open a PowerShell terminal in the extracted folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Start-Local.ps1
```

This installs the pinned dependencies, builds the frontend, starts an isolated PostgreSQL 16 container, applies migrations, and launches **one server for both UI and API**.

**Open http://127.0.0.1:8027**. API documentation is at http://127.0.0.1:8027/docs; readiness is at http://127.0.0.1:8027/ready. PostgreSQL listens only on loopback port **55492**. Do not open ports 8001 or 5174 for this version.

The local providers are deterministic demos; no API key, paid request or cloud connection is needed. The demo database uses a documented local-only password and a volume whose Docker project name is derived from this extraction's path. It does not use your older databases.

If a selected port is busy, the script stops with an error. Choose unused ports, for example:

```powershell
.\scripts\Start-Local.ps1 -AppPort 8028 -DatabasePort 55494
```

Use the URL printed by that command. The script never forcibly stops another app.

## Use the harness

1. Configure the name, objective, prompt and criteria. Search the supported evaluator hierarchy or add custom rubric rows. Allocate exactly 100 points. Mark mandatory rows; a mandatory custom rubric defaults to a 100% minimum.
2. **Save Draft**, then **Approve Version**. Approval creates the next immutable version, preserving the reviewed draft.
3. Choose an approved target profile and temperature together. A never-run version starts with **Choose a Profile / 0.2**. Existing versions restore their own latest execution settings.
4. Request and review an interpretation preview when using that optional workflow, then **Run Approved Version**. Changing profile or temperature clears the preview. Unsupported profiles omit temperature.
5. Inspect numerical score, execution state and mandatory acceptance separately. Hide progress with **×** and reopen it with **Show Progress**. Compare runs or build an ordered suite directly through the numbered tabs.
6. Add human reviews independently. Export from the selected result heading; import from the Configure heading. Keep exported evidence if you need a portable copy of browser-scoped work.

Browser workspaces are anonymous cookie-based private workspaces, not named Entra accounts. Reloading or opening another tab in the same browser retains access. Clearing cookies/site data or expiration can lose access; an interrupted write is never silently replayed into a new workspace.

## Stop, restart and edit

Press **Ctrl+C** in the app terminal to stop the server. Keep that terminal's browser origin/port consistent. Restart from the same folder:

```powershell
.\scripts\Start-Local.ps1 -SkipInstall -SkipBuild
```

After frontend edits, omit `-SkipBuild`. After dependency changes, omit `-SkipInstall`. The database volume remains. To stop its container without deleting data, run `scripts\Stop-LocalDatabase.ps1`.

Optional frontend hot reload: leave the default backend running on 8027; in a second terminal run `cd frontend`, then `npm run dev`, and open **http://127.0.0.1:5177**. Vite proxies API routes to 8027. For a different backend port set `HARNESS_DEV_API_URL` in that second terminal. Production builds always use the same origin, regardless of a stale `VITE_API_BASE_URL`.

## Verify the source

After the first local setup, stop the app and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Test-Final.ps1
```

This creates a separate disposable PostgreSQL container on **55493**, runs the full backend suite, lint/format/schema checks, frontend controls/build, and actual Chromium UI workflows on **8031**. It installs Chromium if needed. The test databases are distinct from the persistent local demo. Only the test server/container created by this command are stopped afterward. Logs go to `verification\latest`. Use `-SkipBrowser` when Chromium is unavailable; that omits the browser checks explicitly.

Run `python scripts\verify_package.py .` to verify the delivered source checksums (before editing; generated dependencies/assets/logs are ignored).

## Existing Azure App Service

Read **docs/EXISTING_AZURE_CODE_UPDATE.md** before an operator performs a code update. The helper builds locally and uploads code to the explicitly named existing app. It does not set profiles, credentials, database URLs, authentication, IP/network restrictions or other Azure settings. Migration head remains **0007_browser_sessions**; no new schema migration is needed for an app already at that head.

See **FINAL_INTEGRATION_REPORT.md** for exact sources, executed verification and remaining live-provider/Azure/load/recovery/billing checks. Historical prototype documents and provisioning helpers are marked as historical; use the instructions above for this application.
