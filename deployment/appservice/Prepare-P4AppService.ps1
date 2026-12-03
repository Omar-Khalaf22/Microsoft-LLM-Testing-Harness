# HISTORICAL PROVISIONING REFERENCE. Do not use for current cookie-app code updates; see docs/EXISTING_AZURE_CODE_UPDATE.md.
param(
    [switch]$Provision,
    [ValidatePattern('^[a-z][a-z0-9-]{2,15}$')][string]$Prefix = 'ms1-harness-p4',
    [ValidateSet('centralus', 'eastus', 'eastus2', 'southcentralus', 'westus2', 'westcentralus', 'westus3')][string]$Location = 'westus3',
    [string]$OperatorIp
)
. "$PSScriptRoot\Common.ps1"
Assert-P4Context

$unregistered = @()
foreach ($provider in @('Microsoft.Web', 'Microsoft.Network', 'Microsoft.DBforPostgreSQL')) {
    $state = Invoke-P4Az -Arguments @('provider', 'show', '--subscription', $script:P4Subscription, '--namespace', $provider, '--query', 'registrationState', '-o', 'tsv') -Label "Read $provider status"
    Write-Host "$provider : $($state.Trim())"
    if ($state.Trim() -ne 'Registered') { $unregistered += $provider }
}
if ($unregistered.Count) {
    throw "These subscription providers must already be registered: $($unregistered -join ', '). No roles were changed or requested and no resources were created. Share this result before continuing."
}

Assert-P4RegionAvailability -Location $Location

$rates = @{}
$filters = @{
    app = "serviceName eq 'Azure App Service' and armRegionName eq '$Location' and priceType eq 'Consumption' and productName eq 'Azure App Service Basic Plan - Linux' and skuName eq 'B1'"
    database = "serviceName eq 'Azure Database for PostgreSQL' and armRegionName eq '$Location' and priceType eq 'Consumption' and productName eq 'Azure Database for PostgreSQL Flexible Server Burstable Batsv2' and skuName eq '1 vCore'"
    storage = "serviceName eq 'Azure Database for PostgreSQL' and armRegionName eq '$Location' and priceType eq 'Consumption' and productName eq 'Azure Database for PostgreSQL Flex Server Storage' and skuName eq 'Storage'"
}
foreach ($entry in $filters.GetEnumerator()) {
    $uri = 'https://prices.azure.com/api/retail/prices?$filter=' + [Uri]::EscapeDataString($entry.Value)
    # Retry pricing throttles without bypassing the price and budget checks.
    for ($P4PriceAttempt = 1; $P4PriceAttempt -le 5; $P4PriceAttempt++) {
        try {
            $prices = Invoke-RestMethod -Uri $uri -TimeoutSec 30 -ErrorAction Stop
            break
        }
        catch {
            $P4PriceResponse = Get-P4Property -Object $_.Exception -Name 'Response'
            if ($null -eq $P4PriceResponse -or [int]$P4PriceResponse.StatusCode -ne 429 -or $P4PriceAttempt -eq 5) { throw }

            $P4PriceWait = 5 * [int][Math]::Pow(2, $P4PriceAttempt - 1)
            $P4RetryAfter = [string]$P4PriceResponse.Headers['Retry-After']
            $P4RetrySeconds = 0
            $P4RetryDate = [DateTimeOffset]::MinValue
            if ([int]::TryParse($P4RetryAfter, [ref]$P4RetrySeconds)) {
                $P4PriceWait = [Math]::Max($P4PriceWait, $P4RetrySeconds)
            }
            elseif ([DateTimeOffset]::TryParse($P4RetryAfter, [ref]$P4RetryDate)) {
                $P4PriceWait = [Math]::Max($P4PriceWait, [Math]::Ceiling(($P4RetryDate - [DateTimeOffset]::UtcNow).TotalSeconds))
            }
            if ($P4PriceWait -gt 60) {
                throw "The pricing service asks us to wait $P4PriceWait seconds. Rerun preflight after that delay. No hosting resources were created."
            }
            Write-Host "Pricing service is busy. Retrying in $P4PriceWait seconds (attempt $($P4PriceAttempt + 1)/5)."
            Start-Sleep -Seconds $P4PriceWait
        }
    }
    $items = @($prices.Items | Where-Object { $_.isPrimaryMeterRegion -eq $true })
    if ($items.Count -ne 1 -or $items[0].retailPrice -le 0) { throw "Could not identify the current $($entry.Key) price. No paid resources were created." }
    if ($entry.Key -in @('app', 'database') -and $items[0].unitOfMeasure -ne '1 Hour') { throw 'Compute price unit changed. Review before provisioning.' }
    if ($entry.Key -eq 'storage' -and $items[0].unitOfMeasure -ne '1 GB/Month') { throw 'Storage price unit changed. Review before provisioning.' }
    $rates[$entry.Key] = [double]$items[0].retailPrice
}
# The Batsv2 price meter is per vCore; Standard_B2ats_v2 has two vCores.
$databaseHourly = 2 * $rates.database
$baseMonthly = [Math]::Round(730 * ($rates.app + $databaseHourly) + 32 * $rates.storage, 2)
Write-Host "$Location base estimate: USD $baseMonthly/month for one B1 app, one B2ats_v2 PostgreSQL server (2 vCores, 1 GiB memory), and 32 GB storage (730 hours)."
Write-Host 'Allow additional cost for DNS, excess backups, network usage, and AI calls. The USD 100 target is not an automatic spending cap.'
if ($baseMonthly -gt 45) { throw 'Base hosting exceeds the configured USD 45 safety threshold. Review the combined hosting and AI budget before creating resources.' }

$resources = Invoke-P4AzJson -Arguments @('resource', 'list', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--query', '[].{name:name,type:type,location:location}', '-o', 'json') -Label 'Existing resource inventory'
$resources | Format-Table -AutoSize | Out-Host
if (-not $Provision) {
    Write-Host 'Preflight complete. No Azure resources or access assignments were changed.'
    Write-Host 'Next: run this script with -Provision to create the reviewed, operator-restricted hosting resources.'
    return
}

$wrongRegion = @($resources | Where-Object {
    $_.name -in @("$Prefix-plan", "$Prefix-vnet") -and ([regex]::Replace([string]$_.location, "\s", "").ToLowerInvariant()) -ne $Location
})
if ($wrongRegion.Count) { throw 'The earlier plan/network still exists in another region. Stop and review those exact resources before changing regions or removing anything.' }

$private = Get-P4PrivateDirectory
$statePath = Join-Path $private 'deployment.json'
if (Test-Path -LiteralPath $statePath) { throw 'Hosting was already provisioned. Use Deploy-P4AppServiceCode.ps1 or the operations guide instead of rerunning infrastructure creation.' }
$ip = Get-P4OperatorIp -Ip $OperatorIp
$credentialPath = Join-Path $private "${Prefix}-runtime.xml"
if (Test-Path -LiteralPath $credentialPath) {
    $runtime = Import-Clixml -LiteralPath $credentialPath
} else {
    $random = New-Object byte[] 36
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($random) } finally { $generator.Dispose() }
    $password = [Convert]::ToBase64String($random).TrimEnd('=').Replace('+', '-').Replace('/', '_') + 'Aa1!'
    $runtime = [PSCredential]::new('llm_harness_app', (ConvertTo-SecureString $password -AsPlainText -Force))
    $runtime | Export-Clixml -LiteralPath $credentialPath
    $password = $null
}
$adminSecure = Read-Host 'Choose a PostgreSQL administrator password (16-128 characters, upper/lowercase letters and a number; save it in your password manager)' -AsSecureString
$admin = [Net.NetworkCredential]::new('', $adminSecure).Password
if ($admin.Length -lt 16 -or $admin.Length -gt 128 -or $admin -cnotmatch '[A-Z]' -or $admin -cnotmatch '[a-z]' -or $admin -notmatch '[0-9]') { throw 'Administrator password does not meet the stated requirements.' }
$appPassword = $runtime.GetNetworkCredential().Password
$script:P4KnownSecrets += @($admin, $appPassword)
$parametersPath = Join-Path $private ('parameters-' + [Guid]::NewGuid().ToString('N') + '.json')
try {
    Write-P4Json -Path $parametersPath -Value @{
        parameters = @{
            prefix = @{ value = $Prefix }
            location = @{ value = $Location }
            administratorPassword = @{ value = $admin }
            applicationPassword = @{ value = $appPassword }
            operatorIp = @{ value = $ip }
        }
    }
    Invoke-P4Az -Arguments @('bicep', 'build', '--file', "$PSScriptRoot\main.bicep", '--stdout') -Label 'Infrastructure compilation' | Out-Null
    Write-Host 'Validating the Azure deployment before creating resources.'
    Invoke-P4Az -Arguments @('deployment', 'group', 'validate', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--template-file', "$PSScriptRoot\main.bicep", '--parameters', "@$parametersPath", '-o', 'none') -Label 'Azure deployment validation' | Out-Null
    Write-Host 'Creating the private database and operator-restricted App Service. Azure provisioning may take several minutes.'
    $result = Invoke-P4AzJson -Arguments @('deployment', 'group', 'create', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', 'harness-p4-appservice', '--mode', 'Incremental', '--template-file', "$PSScriptRoot\main.bicep", '--parameters', "@$parametersPath", '--query', 'properties.outputs', '-o', 'json') -Label 'Infrastructure deployment'
    $saved = @{
        subscription = $script:P4Subscription
        resourceGroup = $script:P4Group
        location = $Location
        appName = $result.appName.value
        appUrl = $result.appUrl.value
        databaseServer = $result.databaseServer.value
        databaseHost = $result.databaseHost.value
        databaseName = $result.databaseName.value
        planName = $result.planName.value
        networkName = $result.networkName.value
        operatorIp = $ip
        baseMonthlyUsd = $baseMonthly
        databaseSku = 'Standard_B2ats_v2'
        databaseVCores = 2
        databaseMemoryGiB = 1
        provisionedAt = [DateTime]::UtcNow.ToString('o')
    }
    Write-P4Json -Value $saved -Path $statePath
    Write-Host "Hosting created: $($saved.appName)"
    Write-Host "Database created: $($saved.databaseServer) (public access disabled)"
    Write-Host "App URL: $($saved.appUrl) (restricted to your current public IP)"
    Write-Host 'Next: run Deploy-P4AppServiceCode.ps1. Save the administrator password for the explicit database setup step.'
}
finally {
    Remove-Item -LiteralPath $parametersPath -Force -ErrorAction SilentlyContinue
    $admin = $null; $appPassword = $null; $adminSecure = $null
    $script:P4KnownSecrets = @()
}
