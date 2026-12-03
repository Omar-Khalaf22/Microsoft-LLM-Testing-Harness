param(
    [string]$Image = 'llm-harness:p4-model-routing'
)

$ErrorActionPreference = 'Stop'
$P4SubscriptionId = '9a52bf2f-3b8e-4064-9d33-19dc20e95849'
$P4TargetBaseUrl = 'https://bradopenaieu2.openai.azure.com/openai/v1'
$P4FixedBaseUrl = 'https://ms1-harness-ai-9a52bf2f.openai.azure.com/openai/v1'
$P4AppName = 'p4-fixed-models-app'
$P4PreviousEnvironment = @{}

Get-Command az, docker -ErrorAction Stop | Out-Null
docker image inspect $Image --format '{{.Id}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Build $Image before starting this rehearsal." }

try {
    $P4TargetKey = az cognitiveservices account keys list `
        --subscription $P4SubscriptionId --resource-group AITesting `
        --name BradOpenAIEU2 --query key1 -o tsv
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($P4TargetKey)) {
        throw 'Could not retrieve the target model credential.'
    }
    $P4FixedKey = az cognitiveservices account keys list `
        --subscription $P4SubscriptionId --resource-group CapstoneFall2026 `
        --name ms1-harness-ai-9a52bf2f --query key1 -o tsv
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($P4FixedKey)) {
        throw 'Could not retrieve the fixed assistant/judge credential.'
    }

    docker start p4-check-db | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'The existing p4-check-db rehearsal database is required.' }
    $P4DatabaseReady = $false
    for ($P4Attempt = 0; $P4Attempt -lt 30; $P4Attempt++) {
        docker exec p4-check-db pg_isready -h 127.0.0.1 -U harness -d harness | Out-Null
        if ($LASTEXITCODE -eq 0) {
            $P4DatabaseReady = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    if (-not $P4DatabaseReady) { throw 'The rehearsal database did not become ready.' }

    $P4ExistingContainers = @(docker container ls -a --format '{{.Names}}')
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the rehearsal containers.' }
    # One application worker uses this database during the rehearsal.
    foreach ($P4OldName in @('p4-check-app', 'p4-azure-check', $P4AppName)) {
        if ($P4ExistingContainers -contains $P4OldName) {
            docker stop $P4OldName | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not stop $P4OldName." }
        }
    }
    if ($P4ExistingContainers -contains $P4AppName) {
        docker rm $P4AppName | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not replace the rehearsal app container.' }
    }

    $P4Environment = @{
        DATABASE_URL = 'postgresql+psycopg://harness:p4-local-only@p4-check-db:5432/harness'
        APP_ENV = 'development'
        AUTH_MODE = 'development'
        DEV_SUBJECT = 'omar-local'
        PROJECT_ID = 'prototype'
        LLM_PROVIDER = 'openai'
        OPENAI_BASE_URL = $P4TargetBaseUrl
        OPENAI_API_KEY = $P4TargetKey
        TARGET_PROFILES = '[{"profile_id":"azure-gpt4o","model":"gpt-4o"}]'
        APPROVED_MODEL_ENDPOINTS = ConvertTo-Json -InputObject @($P4TargetBaseUrl, $P4FixedBaseUrl) -Compress
        ASSISTANT_ENABLED = 'true'
        ASSISTANT_MODEL = 'gpt-4.1-mini'
        ASSISTANT_BASE_URL = $P4FixedBaseUrl
        ASSISTANT_API_KEY = $P4FixedKey
        JUDGE_MODEL = 'gpt-4.1-mini'
        JUDGE_BASE_URL = $P4FixedBaseUrl
        JUDGE_API_KEY = $P4FixedKey
        JUDGE_PROFILE_ID = 'fixed-gpt41mini'
        JUDGE_PROFILE_REVISION = '1'
    }
    $P4DockerArguments = @(
        'run', '-d', '--name', $P4AppName,
        '--network', 'p4-local-check', '-p', '127.0.0.1:8015:8000'
    )
    foreach ($P4VariableName in $P4Environment.Keys) {
        $P4PreviousEnvironment[$P4VariableName] = [Environment]::GetEnvironmentVariable(
            $P4VariableName, 'Process'
        )
        [Environment]::SetEnvironmentVariable(
            $P4VariableName, $P4Environment[$P4VariableName], 'Process'
        )
        $P4DockerArguments += @('--env', $P4VariableName)
    }
    $P4DockerArguments += $Image
    docker @P4DockerArguments | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the rehearsal application.' }

    for ($P4Attempt = 0; $P4Attempt -lt 30; $P4Attempt++) {
        try {
            $P4Ready = Invoke-RestMethod 'http://127.0.0.1:8015/ready' -TimeoutSec 3
        }
        catch {
            Start-Sleep -Seconds 2
            continue
        }
        if ($P4Ready.status -eq 'ready') {
            Write-Host 'Ready at http://127.0.0.1:8015/'
            Write-Host 'Target and preview: gpt-4o on BradOpenAIEU2'
            Write-Host 'Criteria assistant and judge: fixed gpt-4.1-mini on ms1-harness-ai-9a52bf2f'
            return
        }
        Start-Sleep -Seconds 2
    }
    throw 'App readiness failed. Check docker logs --tail 60 p4-fixed-models-app locally.'
}
finally {
    foreach ($P4VariableName in $P4PreviousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable(
            $P4VariableName, $P4PreviousEnvironment[$P4VariableName], 'Process'
        )
    }
    Remove-Variable P4TargetKey, P4FixedKey, P4Environment, P4PreviousEnvironment `
        -ErrorAction SilentlyContinue
}
