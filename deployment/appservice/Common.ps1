# HISTORICAL PROVISIONING REFERENCE. Do not use for current cookie-app code updates; see docs/EXISTING_AZURE_CODE_UPDATE.md.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:P4Subscription = '9a52bf2f-3b8e-4064-9d33-19dc20e95849'
$script:P4Tenant = '4ef899b5-3de7-43fb-b1d7-d625e1f038be'
$script:P4Group = 'CapstoneFall2026'
$script:P4KnownSecrets = @()

function Invoke-P4Az {
    param([Parameter(Mandatory)][string[]]$Arguments, [string]$Label = 'Azure operation')
    $errorPath = [IO.Path]::GetTempFileName()
    try {
        # Windows PowerShell can promote native stderr to a terminating error
        # under Stop before we can inspect the exit code or redact the message.
        $previousPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $output = @(& az @Arguments --only-show-errors 2> $errorPath)
            $nativeExitCode = $LASTEXITCODE
        }
        finally { $ErrorActionPreference = $previousPreference }
        if ($nativeExitCode -ne 0) {
            $message = [IO.File]::ReadAllText($errorPath)
            foreach ($secret in $script:P4KnownSecrets) {
                if ($secret) {
                    $message = $message.Replace($secret, '[redacted]')
                    $message = $message.Replace([Uri]::EscapeDataString($secret), '[redacted]')
                }
            }
            throw "$Label failed. $message"
        }
        return ($output -join [Environment]::NewLine)
    }
    finally { Remove-Item -LiteralPath $errorPath -Force -ErrorAction SilentlyContinue }
}

function Invoke-P4AzJson {
    param([Parameter(Mandatory)][string[]]$Arguments, [string]$Label = 'Azure operation')
    $raw = Invoke-P4Az -Arguments $Arguments -Label $Label
    if ([string]::IsNullOrWhiteSpace($raw)) { throw "$Label returned no JSON." }
    return ($raw | ConvertFrom-Json)
}

function Assert-P4Context {
    if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Azure CLI is required.' }
    $account = Invoke-P4AzJson -Arguments @('account', 'show', '--subscription', $script:P4Subscription, '-o', 'json') -Label 'Account check'
    if ($account.id -ne $script:P4Subscription -or $account.tenantId -ne $script:P4Tenant) {
        throw 'Azure subscription or tenant does not match the approved project.'
    }
    $group = Invoke-P4AzJson -Arguments @('group', 'show', '--subscription', $script:P4Subscription, '--name', $script:P4Group, '-o', 'json') -Label 'Resource group check'
    if ($group.location -ne 'eastus') { throw 'Expected the existing CapstoneFall2026 group in eastus.' }
}

function Get-P4PrivateDirectory {
    if ($env:OS -ne 'Windows_NT') { throw 'Run this operator script in Windows PowerShell on your laptop.' }
    $directory = Join-Path $env:LOCALAPPDATA 'LLMHarness\P4AppService'
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    # Windows PowerShell 5.1 / .NET Framework: persist modified access rules only.
    # Do not set ownership or use Set-Acl's broader security-descriptor path,
    # which can request the audit-related SeSecurityPrivilege unnecessarily.
    [IO.Directory]::SetAccessControl($directory, $acl)
    $verified = [IO.Directory]::GetAccessControl($directory, [Security.AccessControl.AccessControlSections]::Access)
    $rules = $verified.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (-not $verified.AreAccessRulesProtected -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -ne $sid.Value -or
        $rules[0].AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl) {
        throw 'The local deployment directory is not restricted to the current user. No secrets will be written.'
    }
    return $directory
}

function Write-P4Json {
    param([Parameter(Mandatory)][object]$Value, [Parameter(Mandatory)][string]$Path)
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
}

function Get-P4State {
    $path = Join-Path (Get-P4PrivateDirectory) 'deployment.json'
    if (-not (Test-Path -LiteralPath $path)) { throw 'Provision the App Service resources first.' }
    $state = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($state.subscription -ne $script:P4Subscription -or $state.resourceGroup -ne $script:P4Group) {
        throw 'Saved deployment does not match the approved subscription and resource group.'
    }
    return $state
}

function Get-P4OperatorIp {
    param([string]$Ip)
    if (-not $Ip) { $Ip = (Invoke-RestMethod -Uri 'https://api.ipify.org' -TimeoutSec 15).ToString().Trim() }
    $parsed = $null
    if (-not [Net.IPAddress]::TryParse($Ip, [ref]$parsed) -or $parsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) {
        throw 'Supply your current public IPv4 address with -OperatorIp. Do not supply a CIDR range.'
    }
    $bytes = $parsed.GetAddressBytes()
    if ($bytes[0] -in @(0, 10, 127) -or $bytes[0] -ge 224 -or ($bytes[0] -eq 192 -and $bytes[1] -eq 168) -or ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31)) {
        throw 'OperatorIp must be a public IPv4 address.'
    }
    return $parsed.ToString()
}

function Get-P4ModelKeys {
    $target = Invoke-P4Az -Arguments @('cognitiveservices', 'account', 'keys', 'list', '--subscription', $script:P4Subscription, '--resource-group', 'AITesting', '--name', 'BradOpenAIEU2', '--query', 'key1', '-o', 'tsv') -Label 'Read existing target credential'
    $fixed = Invoke-P4Az -Arguments @('cognitiveservices', 'account', 'keys', 'list', '--subscription', $script:P4Subscription, '--resource-group', $script:P4Group, '--name', 'ms1-harness-ai-9a52bf2f', '--query', 'key1', '-o', 'tsv') -Label 'Read existing assistant/judge credential'
    if (-not $target.Trim() -or -not $fixed.Trim()) { throw 'An existing model credential was unavailable.' }
    $script:P4KnownSecrets += @($target.Trim(), $fixed.Trim())
    return @{ target = $target.Trim(); fixed = $fixed.Trim() }
}

function Get-P4Property {
    param([object]$Object, [Parameter(Mandatory)][string]$Name)
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -ne $property) { return $property.Value }
    return $null
}

function Assert-P4RegionAvailability {
    param([Parameter(Mandatory)][string]$Location)
    $url = "https://management.azure.com/subscriptions/$script:P4Subscription/providers/Microsoft.DBforPostgreSQL/locations/$Location/capabilities"
    $capabilities = Invoke-P4AzJson -Arguments @('rest', '--method', 'get', '--url', $url, '--url-parameters', 'api-version=2026-10-01', '-o', 'json') -Label 'PostgreSQL regional availability'
    $available = $false
    foreach ($capability in @($capabilities.value)) {
        if ((Get-P4Property $capability 'restricted') -eq 'Enabled' -or (Get-P4Property $capability 'status') -eq 'Disabled') { continue }
        $restrictions = @((Get-P4Property $capability 'supportedFeatures') | Where-Object { $null -ne $_ -and $_.name -in @('Restricted', 'OfferRestricted') -and $_.status -eq 'Enabled' })
        if ($restrictions.Count) { continue }
        $versions = @(Get-P4Property $capability 'supportedServerVersions')
        $version = @($versions | Where-Object { $_.name -eq '16' -and (Get-P4Property $_ 'status') -ne 'Disabled' })
        foreach ($edition in @(Get-P4Property $capability 'supportedServerEditions')) {
            if ($null -eq $edition -or $edition.name -ne 'Burstable' -or (Get-P4Property $edition 'status') -eq 'Disabled') { continue }
            $skus = @(Get-P4Property $edition 'supportedServerSkus')
            $sku = @($skus | Where-Object {
                $_.name -eq 'Standard_B2ats_v2' -and (Get-P4Property $_ 'status') -ne 'Disabled' -and
                (Get-P4Property $_ 'vCores') -eq 2 -and (Get-P4Property $_ 'supportedMemoryPerVcoreMb') -ge 512
            })
            if ($version.Count -and $sku.Count) { $available = $true }
        }
    }
    if (-not $available) { throw "PostgreSQL 16 / Standard_B2ats_v2 (2 vCores, at least 1 GiB memory) is not listed for this subscription in $Location. No resources were created or removed by this check." }
    $regions = @(Invoke-P4AzJson -Arguments @('appservice', 'list-locations', '--subscription', $script:P4Subscription, '--sku', 'B1', '--linux-workers-enabled', '-o', 'json') -Label 'Linux B1 regional availability')
    $matching = @($regions | Where-Object { (([string]$_.name -replace '[^A-Za-z0-9]', '').ToLowerInvariant()) -eq $Location })
    if (-not $matching.Count) { throw "Linux B1 App Service is not listed for $Location. No resources were created or removed by this check." }
    Write-Host "Regional listing passed: PostgreSQL 16 / Standard_B2ats_v2 and Linux B1 in $Location. Listing and validation do not guarantee creation capacity."
}
