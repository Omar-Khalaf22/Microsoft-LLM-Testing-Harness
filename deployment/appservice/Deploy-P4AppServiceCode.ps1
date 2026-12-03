param(
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$SubscriptionId,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$ResourceGroup,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$AppName,
    [string]$OutputPath
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $OutputPath) { $OutputPath = Join-Path $root 'artifacts\app-code.zip' }
# Build completely before contacting Azure. This helper uploads code only and
# never fetches role keys, writes app settings or invokes infrastructure templates.
& "$PSScriptRoot\Build-P4AppService.ps1" -OutputPath $OutputPath
if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Install Azure CLI and sign in to the existing subscription.' }
$target = @('--subscription', $SubscriptionId, '--resource-group', $ResourceGroup, '--name', $AppName)
$buildSetting = & az webapp config appsettings list @target --query "[?name=='SCM_DO_BUILD_DURING_DEPLOYMENT'].value | [0]" -o tsv
if ($LASTEXITCODE -ne 0) { throw 'Could not read the existing App Service build setting. No cloud setting was changed.' }
if (([string]$buildSetting).Trim().ToLowerInvariant() -ne 'true') {
    throw 'The existing App Service must already have SCM_DO_BUILD_DURING_DEPLOYMENT=true. Review its build procedure with the operator; this code-only helper does not alter settings.'
}
Write-Host "Uploading application code to the EXISTING App Service $AppName. Settings, profiles, keys, database and access policies are preserved."
& az webapp deploy @target --src-path ([IO.Path]::GetFullPath($OutputPath)) --type zip --clean true --timeout 1200000 -o none
if ($LASTEXITCODE -ne 0) { throw 'Code upload failed. Inspect the existing App Service deployment logs; no settings were rewritten.' }
Write-Host 'Code upload finished. The existing App Service URL remains the same. Complete the operator checks in docs/EXISTING_AZURE_CODE_UPDATE.md.'
