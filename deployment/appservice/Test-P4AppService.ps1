# HISTORICAL PROVISIONING REFERENCE. Do not use for current cookie-app code updates; see docs/EXISTING_AZURE_CODE_UPDATE.md.
param()
. "$PSScriptRoot\Common.ps1"
Assert-P4Context
$state = Get-P4State
$database = Invoke-P4AzJson -Arguments @('postgres', 'flexible-server', 'show', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', $state.databaseServer, '--query', '{state:state,network:network,sku:sku,storage:storage}', '-o', 'json') -Label 'Database configuration check'
if ($database.network.publicNetworkAccess -ne 'Disabled' -or -not $database.network.delegatedSubnetResourceId) {
    throw 'PostgreSQL must have public access disabled and use its private delegated subnet.'
}
$web = Invoke-P4AzJson -Arguments @('webapp', 'show', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', $state.appName, '--query', '{httpsOnly:httpsOnly,subnet:virtualNetworkSubnetId,state:state}', '-o', 'json') -Label 'Application networking check'
if (-not $web.httpsOnly -or -not $web.subnet) { throw 'HTTPS and private-network integration are required.' }
$config = Invoke-P4AzJson -Arguments @('webapp', 'config', 'show', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', $state.appName, '--query', '{runtime:linuxFxVersion,workers:numberOfWorkers,ftps:ftpsState,defaultAction:ipSecurityRestrictionsDefaultAction,scmUsesMain:scmIpSecurityRestrictionsUseMain}', '-o', 'json') -Label 'Application security configuration check'
if ($config.runtime -ne 'PYTHON|3.12' -or $config.workers -ne 1 -or $config.ftps -ne 'Disabled' -or $config.defaultAction -ne 'Deny' -or -not $config.scmUsesMain) {
    throw 'The initial deployment must keep Python 3.12, one worker, FTP disabled, and operator-only app/SCM access.'
}
$health = Invoke-RestMethod -Uri ($state.appUrl + '/health') -TimeoutSec 30
if ($health.status -ne 'ok') { throw 'Application health check did not pass.' }
Write-Host 'Private PostgreSQL, HTTPS, Python 3.12, one worker, and operator-restricted application/SCM checks passed.'
try {
    Invoke-RestMethod -Uri ($state.appUrl + '/history/runs') -TimeoutSec 30 | Out-Null
    throw 'Unauthenticated history access unexpectedly succeeded.'
} catch {
    if (-not $_.Exception.Response) { throw }
    $status = [int]$_.Exception.Response.StatusCode
    if ($status -notin @(401, 503)) { throw "Expected protected API rejection (401 or 503), received $status." }
    Write-Host "Unauthenticated history request rejected ($status)."
}
try {
    $ready = Invoke-RestMethod -Uri ($state.appUrl + '/ready') -TimeoutSec 30
    Write-Host "Readiness: $($ready.status), schema: $($ready.schema)"
} catch {
    if (-not $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 503) { throw }
    Write-Host 'Readiness is still pending. Complete the explicit database setup and real browser sign-in before release.'
}
