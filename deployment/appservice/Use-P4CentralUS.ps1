# HISTORICAL PROVISIONING REFERENCE. Do not use for current cookie-app code updates; see docs/EXISTING_AZURE_CODE_UPDATE.md.
param([string]$OperatorIp)
. "$PSScriptRoot\Common.ps1"
Assert-P4Context

# Check the destination and current prices before removing anything.
& "$PSScriptRoot\Prepare-P4AppService.ps1" -Location centralus
$private = Get-P4PrivateDirectory
if (Test-Path -LiteralPath (Join-Path $private 'deployment.json')) {
    throw 'A completed hosting deployment is already recorded. Stop and inspect it before replacing resources.'
}

$prefix = 'ms1-harness-p4'
$baseId = "/subscriptions/$script:P4Subscription/resourceGroups/$script:P4Group/providers"
$planName = "$prefix-plan"
$networkName = "$prefix-vnet"
$zoneName = "$prefix.postgres.database.azure.com"
$planId = "$baseId/Microsoft.Web/serverfarms/$planName"
$networkId = "$baseId/Microsoft.Network/virtualNetworks/$networkName"
$zoneId = "$baseId/Microsoft.Network/privateDnsZones/$zoneName"
$linkId = "$zoneId/virtualNetworkLinks/$prefix-link"
$resources = @(Invoke-P4AzJson -Arguments @('resource', 'list', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '-o', 'json') -Label 'Cleanup inventory')

$dataResources = @($resources | Where-Object {
    $_.name -like "$prefix-*" -and $_.type -in @('Microsoft.Web/sites', 'Microsoft.DBforPostgreSQL/flexibleServers')
})
if ($dataResources.Count) { throw 'A P4 web application or PostgreSQL server exists. This cleanup is only for the earlier empty failed deployment.' }

$deploymentState = Invoke-P4Az -Arguments @('deployment', 'group', 'show', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', 'harness-p4-appservice', '--query', 'properties.provisioningState', '-o', 'tsv') -Label 'Earlier deployment state'
if ($deploymentState.Trim() -notin @('Failed', 'Canceled')) { throw 'The earlier deployment must be Failed or Canceled before its empty resources can be cleaned up.' }

function Read-P4Resource {
    param([string]$Id, [string]$ApiVersion)
    return Invoke-P4AzJson -Arguments @('rest', '--method', 'get', '--url', "https://management.azure.com$Id", '--url-parameters', "api-version=$ApiVersion", '-o', 'json') -Label 'Read cleanup target'
}
function Assert-P4Owned {
    param([object]$Resource)
    $tags = Get-P4Property $Resource 'tags'
    if ((Get-P4Property $tags 'project') -ne 'Microsoft1-LLMHarness' -or (Get-P4Property $tags 'deployment') -ne 'p4-appservice') {
        throw 'A cleanup target is missing the expected project/deployment tags. No cleanup will start.'
    }
}

$removePlan = $false
$removeNetwork = $false
$removeLink = $false
$plan = $null
$network = $null
$link = $null
if (@($resources | Where-Object { $_.id -eq $zoneId }).Count) {
    $zone = Read-P4Resource $zoneId '2024-06-01'
    Assert-P4Owned $zone
}
if (@($resources | Where-Object { $_.id -eq $planId }).Count) {
    $plan = Read-P4Resource $planId '2024-11-01'
    Assert-P4Owned $plan
    if (([regex]::Replace([string]$plan.location, "\s", "").ToLowerInvariant()) -notin @('eastus', 'centralus')) { throw 'Unexpected existing plan region. Nothing will be removed.' }
    if (([regex]::Replace([string]$plan.location, "\s", "").ToLowerInvariant()) -eq 'eastus') {
        $sites = Get-P4Property $plan.properties 'numberOfSites'
        if ($null -eq $sites -or [int]$sites -ne 0) { throw 'The East US plan is not confirmed empty. Nothing will be removed.' }
        $removePlan = $true
    }
}
if (@($resources | Where-Object { $_.id -eq $networkId }).Count) {
    $network = Read-P4Resource $networkId '2024-05-01'
    Assert-P4Owned $network
    if (([regex]::Replace([string]$network.location, "\s", "").ToLowerInvariant()) -notin @('eastus', 'centralus')) { throw 'Unexpected existing network region. Nothing will be removed.' }
    if (([regex]::Replace([string]$network.location, "\s", "").ToLowerInvariant()) -eq 'eastus') {
        if (@(Get-P4Property $network.properties 'virtualNetworkPeerings' | Where-Object { $null -ne $_ }).Count) { throw 'The old network has peerings. Nothing will be removed.' }
        foreach ($subnet in @($network.properties.subnets)) {
            if ($subnet.name -notin @('web', 'postgres')) { throw 'The old network contains an unexpected subnet. Nothing will be removed.' }
            foreach ($property in @('ipConfigurations', 'ipConfigurationProfiles', 'serviceAssociationLinks', 'resourceNavigationLinks', 'privateEndpoints')) {
                if (@(Get-P4Property $subnet.properties $property | Where-Object { $null -ne $_ }).Count) { throw "The old network has active $property. Nothing will be removed." }
            }
        }
        $removeNetwork = $true
    }
}
if ($removeNetwork -and @($resources | Where-Object { $_.id -eq $linkId }).Count) {
    if (-not @($resources | Where-Object { $_.id -eq $zoneId }).Count) { throw 'The expected parent DNS zone is missing. Nothing will be removed.' }
    $link = Read-P4Resource $linkId '2024-06-01'
    if ($link.properties.virtualNetwork.id -ne $networkId) { throw 'The DNS link points to another network. Nothing will be removed.' }
    $removeLink = $true
}

# All guards above must finish before the first deletion. Only these exact empty
# resources can be removed. The AI resource and global DNS zone are not targets.
Write-P4Json -Path (Join-Path $private ('eastus-cleanup-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '.json')) -Value @{
    subscription = $script:P4Subscription
    resourceGroup = $script:P4Group
    destination = 'centralus'
    checkedAt = [DateTime]::UtcNow.ToString('o')
    removePlan = $removePlan
    removeNetwork = $removeNetwork
    removeLink = $removeLink
    plan = $plan
    network = $network
    link = $link
}
if ($removePlan) {
    Write-Host 'Removing the confirmed empty P4 App Service plan in East US to stop its charges.'
    Invoke-P4Az -Arguments @('appservice', 'plan', 'delete', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', $planName, '--yes', '-o', 'none') -Label 'Remove empty East US plan' | Out-Null
}
if ($removeLink) {
    Write-Host 'Removing the P4 link to the unused East US network.'
    Invoke-P4Az -Arguments @('network', 'private-dns', 'link', 'vnet', 'delete', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--zone-name', $zoneName, '--name', "$prefix-link", '--yes', '-o', 'none') -Label 'Remove old network DNS link' | Out-Null
}
if ($removeNetwork) {
    Write-Host 'Removing the unused P4 East US network.'
    Invoke-P4Az -Arguments @('network', 'vnet', 'delete', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', $networkName, '-o', 'none') -Label 'Remove unused East US network' | Out-Null
}
Write-Host 'Recreating the P4 hosting resources together in Central US. The existing global DNS zone is reused.'
& "$PSScriptRoot\Prepare-P4AppService.ps1" -Location centralus -Provision -OperatorIp $OperatorIp
