param([string]$OutputPath)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $OutputPath) { $OutputPath = Join-Path $root 'artifacts\app-code.zip' }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputPath)) | Out-Null
if (Test-Path -LiteralPath $OutputPath) { Remove-Item -LiteralPath $OutputPath -Force }
foreach ($field in @('assistant_base_url', 'assistant_api_key', 'judge_base_url', 'judge_api_key')) {
    if ((Get-Content -LiteralPath "$root\backend\app\config.py" -Raw) -notmatch "\b$field\s*:") { throw 'The fixed-model routing changes must be present before packaging.' }
}
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) { $npm = Get-Command npm -ErrorAction SilentlyContinue }
if (-not $npm) { throw 'Node.js and npm must be available in this PowerShell session.' }
$stage = Join-Path ([IO.Path]::GetDirectoryName($OutputPath)) ('source-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
$oldApiBase = $env:VITE_API_BASE_URL
try {
    $env:VITE_API_BASE_URL = ''
    Push-Location "$root\frontend"
    try {
        & $npm.Source ci
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
        & $npm.Source run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    } finally { Pop-Location }
    foreach ($directory in @('app', 'alembic')) {
        $source = Join-Path "$root\backend" $directory
        foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File) {
            if ($file.FullName -match '[\\/]__pycache__[\\/]') { continue }
            if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked files are not permitted in a deployment package.' }
            $relative = $file.FullName.Substring($source.Length).TrimStart('\', '/')
            if ($file.Extension -ne '.py' -and -not ($directory -eq 'app' -and $relative.Replace('\', '/') -eq 'evaluation/criteria_catalog.json')) { continue }
            $destination = Join-Path (Join-Path $stage $directory) $relative
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $destination
        }
    }
    foreach ($file in @('pyproject.toml', 'constraints.prototype3.txt', 'alembic.ini')) {
        Copy-Item -LiteralPath "$root\backend\$file" -Destination (Join-Path $stage $file)
    }
    Copy-Item -LiteralPath "$PSScriptRoot\requirements.txt" -Destination "$stage\requirements.txt"
    $startup = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'startup.sh')).Replace("`r`n", "`n")
    [IO.File]::WriteAllText((Join-Path $stage 'startup.sh'), $startup, [Text.UTF8Encoding]::new($false))
    [IO.Directory]::CreateDirectory((Join-Path $stage 'scripts')) | Out-Null
    Copy-Item -LiteralPath "$PSScriptRoot\database_setup.py" -Destination "$stage\scripts\p4_database_setup.py"
    Copy-Item -LiteralPath "$root\frontend\dist" -Destination "$stage\static" -Recurse
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    # P4-LINUX-ZIP-PATHS-V1
    # Specify each ZIP entry name explicitly: Windows PowerShell/.NET Framework
    # can otherwise put backslashes in paths that Linux treats as file names.
    Add-Type -AssemblyName System.IO.Compression
    $zipWriter = [IO.Compression.ZipFile]::Open($OutputPath, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($zipSource in Get-ChildItem -LiteralPath $stage -Recurse -File) {
            $zipEntryName = $zipSource.FullName.Substring($stage.Length).TrimStart([char[]]'\/').Replace('\', '/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zipWriter, $zipSource.FullName, $zipEntryName,
                [IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    }
    finally {
        $zipWriter.Dispose()
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($OutputPath)
    try {
        foreach ($requiredEntry in @(
            'app/__init__.py', 'app/main.py', 'app/config.py',
            'alembic/env.py', 'alembic/versions/0007_browser_sessions.py',
            'app/llm_retry.py', 'scripts/p4_database_setup.py',
            'static/index.html', 'startup.sh', 'requirements.txt',
            'pyproject.toml', 'constraints.prototype3.txt', 'alembic.ini'
        )) {
            if ($null -eq $archive.GetEntry($requiredEntry)) {
                throw "The generated package is missing its Linux path: $requiredEntry"
            }
        }
        foreach ($entry in $archive.Entries) {
            if ($entry.FullName.Contains('\')) {
                throw 'The generated package contains a Windows-only ZIP path. Upload was stopped.'
            }
            if ($entry.FullName -match '(^|/)(\.env[^/]*|\.git|node_modules|tests|__pycache__)(/|$)' -or $entry.FullName -match '\.(xml|pem|key|patch)$') {
                throw 'The generated package contains an excluded file.'
            }
        }
    } finally { $archive.Dispose() }
    Write-Host "Code package built: $OutputPath"
    Write-Host "SHA256: $((Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash)"
    Write-Host 'Only application source, migrations, built frontend, and startup files were included. No .env files were included.'
}
finally {
    if ($null -eq $oldApiBase) { Remove-Item Env:VITE_API_BASE_URL -ErrorAction SilentlyContinue } else { $env:VITE_API_BASE_URL = $oldApiBase }
    $stageParent = [IO.Path]::GetDirectoryName($OutputPath) + [IO.Path]::DirectorySeparatorChar
    $resolvedStage = [IO.Path]::GetFullPath($stage)
    if (-not $resolvedStage.StartsWith($stageParent, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected build staging path.' }
    Remove-Item -LiteralPath $resolvedStage -Recurse -Force -ErrorAction SilentlyContinue
}
