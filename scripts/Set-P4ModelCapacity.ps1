param(
    [ValidateRange(1, 2147483647)]
    [int]$Capacity = 50
)

$ErrorActionPreference = 'Stop'
$P4DeploymentUrl = 'https://management.azure.com/subscriptions/9a52bf2f-3b8e-4064-9d33-19dc20e95849/resourceGroups/CapstoneFall2026/providers/Microsoft.CognitiveServices/accounts/ms1-harness-ai-9a52bf2f/deployments/gpt-4.1-mini'
$P4CapacityBody = @{
    sku = @{ name = 'GlobalStandard'; capacity = $Capacity }
} | ConvertTo-Json -Depth 3
$P4CapacityFile = [System.IO.Path]::GetTempFileName()

try {
    [System.IO.File]::WriteAllText(
        $P4CapacityFile, $P4CapacityBody, [System.Text.UTF8Encoding]::new($false)
    )
    az rest --method patch `
        --url $P4DeploymentUrl `
        --url-parameters 'api-version=2024-10-01' `
        --body "@$P4CapacityFile" `
        --query '{State:properties.provisioningState,Model:properties.model.name,Version:properties.model.version,UpgradePolicy:properties.versionUpgradeOption,DeploymentType:sku.name,Capacity:sku.capacity}' `
        -o table
    if ($LASTEXITCODE -ne 0) { throw 'Could not update the model capacity allocation.' }
}
finally {
    Remove-Item -LiteralPath $P4CapacityFile -ErrorAction SilentlyContinue
}
