param(
    [int]$Port = 3037,
    [string]$InstallDir = 'D:\Program Files\SHIYIN AI',
    [string]$DataDir = '',
    [string]$SampleDir = ''
)
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if (-not $DataDir) { $DataDir = Join-Path $taskRoot '本地资料/产出/验证输出/batch-outfit-unified-confirmation-data' }
if (-not $SampleDir) { $SampleDir = Join-Path $taskRoot '本地资料/产出/验证输出/batch-outfit-action-20261101' }
$taskMetadataPath = Join-Path $InstallDir 'data/run/backend.json'
$taskUpstream = 'http://127.0.0.1:3000'
if (Test-Path -LiteralPath $taskMetadataPath) {
    $taskMetadata = Get-Content -LiteralPath $taskMetadataPath -Raw | ConvertFrom-Json
    $taskCommand = (Get-CimInstance Win32_Process -Filter "ProcessId=$($taskMetadata.pid)").CommandLine
    $taskMatch = [regex]::Match($taskCommand, '--desktop-token(?:\s+|=)"?([^\s"]+)')
    if ($taskMatch.Success) { $env:OUTFIT_DEMO_DESKTOP_TOKEN = $taskMatch.Groups[1].Value }
    $taskUpstream = "http://127.0.0.1:$($taskMetadata.port)"
}
try {
    python -u (Join-Path $PSScriptRoot 'server.py') --port $Port --data-dir $DataDir --sample-dir $SampleDir --upstream $taskUpstream
} finally { Remove-Item Env:\OUTFIT_DEMO_DESKTOP_TOKEN -ErrorAction SilentlyContinue }
