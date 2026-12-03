$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$hasher = [Security.Cryptography.SHA256]::Create()
try { $folderId = ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($root)))).Replace('-', '').Substring(0, 10).ToLowerInvariant() }
finally { $hasher.Dispose() }
& docker compose -p "harness-final-$folderId" -f (Join-Path $root 'docker-compose.final.yml') stop db
if ($LASTEXITCODE -ne 0) { throw 'Could not stop this local database container.' }
Write-Host 'Stopped this local database container. Its data volume was retained.'
