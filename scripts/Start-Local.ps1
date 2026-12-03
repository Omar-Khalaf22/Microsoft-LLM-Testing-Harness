param(
    [ValidateRange(1024, 65535)][int]$AppPort = 8027,
    [ValidateRange(1024, 65535)][int]$DatabasePort = 55492,
    [switch]$SkipInstall,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($AppPort -eq $DatabasePort) { throw 'Choose different application and database ports.' }
if (Get-NetTCPConnection -State Listen -LocalPort $AppPort -ErrorAction SilentlyContinue) {
    throw "Port $AppPort is occupied. Close your previous harness terminal or pass -AppPort with an unused port. No process was stopped."
}
$hasher = [Security.Cryptography.SHA256]::Create()
try { $folderId = ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($root)))).Replace('-', '').Substring(0, 10).ToLowerInvariant() }
finally { $hasher.Dispose() }
$project = "harness-final-$folderId"
$env:HARNESS_DB_PORT = [string]$DatabasePort
& docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop using Linux containers, then retry.' }
$composeArgs = @('compose', '-p', $project, '-f', (Join-Path $root 'docker-compose.final.yml'))
Write-Host "Starting the isolated local database project $project on port $DatabasePort..."
& docker @composeArgs up -d db
if ($LASTEXITCODE -ne 0) { throw 'Database startup failed. If the selected database port is occupied, choose -DatabasePort 55493. Existing containers and data were not reset.' }
$ready = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    & docker @composeArgs exec -T db pg_isready -h 127.0.0.1 -U harness_local -d harness_demo *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
}
if (-not $ready) { throw 'The isolated database did not become ready. Inspect Docker Desktop and rerun this command.' }
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    if (Get-Command py -ErrorAction SilentlyContinue) { & py -3.12 -m venv (Join-Path $root '.venv') }
    else {
        $version = & python -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'
        if ($version -ne '3.12') { throw 'Install Python 3.12 and enable its launcher/PATH entry.' }
        & python -m venv (Join-Path $root '.venv')
    }
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 virtual environment creation failed.' }
}
if (-not $SkipInstall) {
    & $python -m pip install -c (Join-Path $root 'backend\constraints.prototype3.txt') -e "$root\backend[dev]"
    if ($LASTEXITCODE -ne 0) { throw 'Python dependency installation failed.' }
}
if (-not $SkipBuild) {
    Push-Location (Join-Path $root 'frontend')
    try {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed. Install Node.js 22 or 24 LTS.' }
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    } finally { Pop-Location }
}
$assets = Join-Path $root 'frontend\dist'
if (-not (Test-Path -LiteralPath (Join-Path $assets 'index.html'))) { throw 'Built frontend missing. Run again without -SkipBuild.' }
# The only recursive replacement is the generated backend/static directory in this extract.
$static = [IO.Path]::GetFullPath((Join-Path $root 'backend\static'))
if (-not $static.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected generated asset path.' }
if (Test-Path -LiteralPath $static) {
    if ((Get-Item -LiteralPath $static).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to replace linked generated assets.' }
    Remove-Item -LiteralPath $static -Recurse -Force
}
Copy-Item -LiteralPath $assets -Destination $static -Recurse
$env:LLM_ENV_FILE = Join-Path $root '.local-demo-unused-env-file'
$env:DATABASE_URL = "postgresql+psycopg://harness_local:local_demo_only@127.0.0.1:$DatabasePort/harness_demo"
$env:APP_ENV = 'development'
$env:AUTH_MODE = 'browser_session'
$env:DEV_SUBJECT = ''
$env:LLM_PROVIDER = 'demo'
$env:TARGET_PROFILES = '[]'
$env:ASSISTANT_BASE_URL = ''; $env:ASSISTANT_API_KEY = ''
$env:JUDGE_BASE_URL = ''; $env:JUDGE_API_KEY = ''
$env:BROWSER_SESSION_SECURE_COOKIE = 'false'
$env:BROWSER_SESSION_TRUSTED_ORIGINS = "[`"http://127.0.0.1:$AppPort`",`"http://127.0.0.1:5177`"]"
$env:CORS_ORIGINS = '[]'
Push-Location (Join-Path $root 'backend')
try {
    & $python -m alembic upgrade head
    if ($LASTEXITCODE -ne 0) { throw 'Migration failed. The application was not started.' }
    Write-Host "Open http://127.0.0.1:$AppPort in your browser. This terminal serves BOTH the UI and API."
    Write-Host 'Press Ctrl+C to stop the app. Rerun this script to restart; its isolated database volume is retained.'
    & $python -m uvicorn app.main:app --host 127.0.0.1 --port $AppPort --workers 1 --no-access-log
    if ($LASTEXITCODE -ne 0) { throw 'Application stopped with an error. Review the message above; no unrelated process was stopped.' }
} finally { Pop-Location }
