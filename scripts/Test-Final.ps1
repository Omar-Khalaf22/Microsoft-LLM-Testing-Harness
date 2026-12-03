param(
    [ValidateRange(1024, 65535)][int]$DatabasePort = 55493,
    [ValidateRange(1024, 65535)][int]$AppPort = 8031,
    [switch]$SkipBrowser,
    [switch]$SkipBackendTests
)
$ErrorActionPreference = 'Stop'
function Invoke-LoggedNative {
    param([string]$Executable, [string[]]$Arguments, [string]$LogPath)
    $previousPreference = $ErrorActionPreference
    try {
        # Windows PowerShell 5.1 turns redirected native stderr into error records.
        # INFO/warnings must not abort an otherwise successful native command.
        $ErrorActionPreference = 'Continue'
        & $Executable @Arguments *> $LogPath
        $commandExitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previousPreference }
    if ($commandExitCode -ne 0) { throw "Command failed (exit $commandExitCode). See $LogPath" }
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath "$root\frontend\node_modules")) {
    throw 'Run scripts\Start-Local.ps1 once to install dependencies, stop that app with Ctrl+C, then rerun this verification script.'
}
if ($AppPort -eq $DatabasePort) { throw 'Choose different test database and application ports.' }
foreach ($port in @($AppPort, $DatabasePort)) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Verification port $port is occupied. Choose unused ports; no process was stopped." }
}
$logs = Join-Path $root 'verification\latest'
[IO.Directory]::CreateDirectory($logs) | Out-Null
$container = 'harness-final-verify-' + [Guid]::NewGuid().ToString('N').Substring(0, 10)
$server = $null
$env:LLM_ENV_FILE = Join-Path $root '.verification-unused-env-file'
$env:APP_ENV = 'development'
$env:LLM_PROVIDER = 'demo'
$env:AUTH_MODE = 'development'
$env:DEV_SUBJECT = 'pytest-user'
$env:ASSISTANT_BASE_URL = ''; $env:ASSISTANT_API_KEY = ''
$env:JUDGE_BASE_URL = ''; $env:JUDGE_API_KEY = ''
$env:TARGET_PROFILES = '[]'
$env:DATABASE_URL = "postgresql+psycopg://harness_verify:local_test_only@127.0.0.1:$DatabasePort/harness_verify"
try {
    & docker run --rm --detach --name $container --label com.microsoft-llm-harness.purpose=final-verification -p "127.0.0.1:${DatabasePort}:5432" -e POSTGRES_USER=harness_verify -e POSTGRES_PASSWORD=local_test_only -e POSTGRES_DB=harness_verify postgres:16 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the disposable verification PostgreSQL database. Start Docker Desktop and retry.' }
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        & docker exec $container pg_isready -h 127.0.0.1 -U harness_verify -d harness_verify *> $null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw 'Disposable verification database did not become ready.' }
    Push-Location "$root\backend"
    try {
        Invoke-LoggedNative -Executable $python -Arguments @('-m', 'alembic', 'upgrade', 'head') -LogPath "$logs\migrations.log"
        foreach ($check in @(@('ruff', 'check', '.'), @('ruff', 'format', '--check', '.'), @('app.storage.schema', '--check'))) {
            & $python -m @check
            if ($LASTEXITCODE -ne 0) { throw "Backend check failed: $($check -join ' ')" }
        }
        if (-not $SkipBackendTests) {
            Write-Host 'Running the full backend suite against disposable PostgreSQL...'
            Invoke-LoggedNative -Executable $python -Arguments @('-m', 'pytest', '-q', "--junitxml=$logs\backend.xml") -LogPath "$logs\backend.log"
            Get-Content "$logs\backend.log" -Tail 2
        } else { Write-Host 'Backend tests explicitly skipped for this frontend/browser iteration.' }
    } finally { Pop-Location }
    Push-Location "$root\frontend"
    try {
        Invoke-LoggedNative -Executable 'npm.cmd' -Arguments @('test', '--', '--reporter=dot') -LogPath "$logs\frontend-tests.log"
        $env:VITE_API_BASE_URL = 'http://stale-laptop.invalid:8001'
        Invoke-LoggedNative -Executable 'npm.cmd' -Arguments @('run', 'build') -LogPath "$logs\frontend-build.log"
        $assetFiles = Get-ChildItem -LiteralPath '.\dist\assets' -Filter '*.js'
        if ($assetFiles | Select-String -SimpleMatch 'stale-laptop.invalid') { throw 'A production asset contains a stale API base URL.' }
        if (-not $SkipBrowser) {
            & npx.cmd playwright install chromium
            if ($LASTEXITCODE -ne 0) { throw 'Chromium installation failed. Complete the browser install, then rerun.' }
        }
    } finally { Pop-Location }
    if (-not $SkipBrowser) {
        & docker exec $container createdb -U harness_verify harness_browser
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the isolated browser fixture database.' }
        $env:DATABASE_URL = "postgresql+psycopg://harness_verify:local_test_only@127.0.0.1:$DatabasePort/harness_browser"
        $env:AUTH_MODE = 'browser_session'
        $env:BROWSER_SESSION_SECURE_COOKIE = 'false'
        $env:BROWSER_SESSION_TRUSTED_ORIGINS = "[`"http://127.0.0.1:$AppPort`"]"
        $env:CORS_ORIGINS = '[]'
        $env:TARGET_PROFILES = '[{"profile_id":"demo-json-v1","model":"demo-json-v1","temperature":0.2},{"profile_id":"demo-strong-v1","model":"demo-strong-v1","temperature":0.2},{"profile_id":"demo-model-default","model":"demo-json-v1","supports_temperature":false}]'
        $static = [IO.Path]::GetFullPath("$root\backend\static")
        if (-not $static.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected asset path.' }
        if (Test-Path -LiteralPath $static) {
            if ((Get-Item -LiteralPath $static).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to replace linked generated assets.' }
            Remove-Item -LiteralPath $static -Recurse -Force
        }
        Copy-Item -LiteralPath "$root\frontend\dist" -Destination $static -Recurse
        Push-Location "$root\backend"
        try { Invoke-LoggedNative -Executable $python -Arguments @('-m', 'alembic', 'upgrade', 'head') -LogPath "$logs\browser-migrations.log" }
        finally { Pop-Location }
        $server = Start-Process -FilePath $python -WindowStyle Hidden -WorkingDirectory "$root\backend" -ArgumentList @('-m', 'uvicorn', 'verification_server:app', '--app-dir', 'tests', '--host', '127.0.0.1', '--port', [string]$AppPort, '--workers', '1', '--no-access-log') -RedirectStandardOutput "$logs\browser-server.log" -RedirectStandardError "$logs\browser-server-errors.log" -PassThru
        $env:HARNESS_UI_URL = "http://127.0.0.1:$AppPort"
        $env:HARNESS_API_URL = $env:HARNESS_UI_URL
        $env:HARNESS_SCREENSHOT_DIR = Join-Path $logs 'screenshots'
        for ($attempt = 0; $attempt -lt 60; $attempt++) {
            try { $ready = Invoke-RestMethod "$env:HARNESS_UI_URL/ready"; if ($ready.status -eq 'ready') { break } } catch { Start-Sleep -Milliseconds 500 }
        }
        if ($attempt -eq 60) { throw "Browser test server did not start. See $logs\browser-server-errors.log" }
        Push-Location "$root\frontend"
        try {
            Invoke-LoggedNative -Executable 'npm.cmd' -Arguments @('run', 'test:e2e') -LogPath "$logs\browser-flow.log"
            Invoke-LoggedNative -Executable 'npm.cmd' -Arguments @('run', 'test:e2e:sessions') -LogPath "$logs\browser-sessions.log"
        } finally { Pop-Location }
    }
    Write-Host "Final verification passed. Logs: $logs"
} finally {
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id }
    $cleanupPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $labelsText = & docker inspect --format '{{json .Config.Labels}}' $container 2>$null
        if ($LASTEXITCODE -eq 0) {
            $labels = $labelsText | ConvertFrom-Json
            if ($labels.'com.microsoft-llm-harness.purpose' -eq 'final-verification') {
                & docker stop $container | Out-Null
                if ($LASTEXITCODE -ne 0) { Write-Warning "Could not stop disposable verification container $container." }
            }
        }
    } finally { $ErrorActionPreference = $cleanupPreference }
}
