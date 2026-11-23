param(
    [string]$Stage = "",
    [int]$Port = 3119
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Stage) { $Stage = Join-Path $projectRoot 'dist\installer-stage' }
$stageRoot = (Resolve-Path -LiteralPath $Stage).Path
$backendExe = Join-Path $stageRoot 'app\backend\canvas-backend\canvas-backend.exe'
if (-not (Test-Path -LiteralPath $backendExe -PathType Leaf)) {
    throw "Packaged backend not found: $backendExe"
}
if ($Port -lt 1024 -or $Port -gt 65535) { throw "Invalid smoke port: $Port" }

$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
$smokeRoot = Join-Path $tempBase ('shiyin-bootstrap-smoke-' + [guid]::NewGuid().ToString('N'))
$desktopToken = 'packaged-bootstrap-smoke'
$backendProcess = $null

function Invoke-Bootstrap([string]$Uri, $Session = $null) {
    $parameters = @{
        Uri = $Uri
        MaximumRedirection = 0
        SkipHttpErrorCheck = $true
    }
    if ($Session) { $parameters.WebSession = $Session }
    return Invoke-WebRequest @parameters
}

try {
    New-Item -ItemType Directory -Path $smokeRoot | Out-Null
    $arguments = @(
        '--data-dir', $smokeRoot,
        '--app-root', (Join-Path $stageRoot 'app'),
        '--portable-root', $stageRoot,
        '--host', '127.0.0.1',
        '--port', [string]$Port,
        '--desktop-token', $desktopToken,
        '--parent-pid', [string]$PID,
        '--runtime-mode', 'desktop'
    )
    $backendProcess = Start-Process -FilePath $backendExe -ArgumentList $arguments -WindowStyle Hidden -PassThru

    $healthUrl = "http://127.0.0.1:$Port/api/health"
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $health = $null
    do {
        Start-Sleep -Milliseconds 250
        try { $health = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 1 } catch { $health = $null }
    } while (-not $health -and [DateTime]::UtcNow -lt $deadline)
    if (-not $health) { throw 'Packaged backend health check timed out.' }

    $bootstrapUrl = "http://127.0.0.1:$Port/api/auth/bootstrap?token=$desktopToken"
    $cookieSession = [Microsoft.PowerShell.Commands.WebRequestSession]::new()
    $first = Invoke-Bootstrap $bootstrapUrl $cookieSession
    $cookieRetry = Invoke-Bootstrap $bootstrapUrl $cookieSession
    $replayOne = Invoke-Bootstrap $bootstrapUrl
    $wrong = Invoke-Bootstrap "http://127.0.0.1:$Port/api/auth/bootstrap?token=wrong"
    $replayTwo = Invoke-Bootstrap $bootstrapUrl
    $replayExhausted = Invoke-Bootstrap $bootstrapUrl
    $statuses = @(
        [int]$first.StatusCode,
        [int]$cookieRetry.StatusCode,
        [int]$replayOne.StatusCode,
        [int]$wrong.StatusCode,
        [int]$replayTwo.StatusCode,
        [int]$replayExhausted.StatusCode
    )

    Write-Output ('PACKAGED_BOOTSTRAP_STATUSES=' + ($statuses -join ','))
    if (($statuses -join ',') -ne '303,303,303,401,303,401') {
        throw 'Packaged bootstrap idempotency statuses did not match the release contract.'
    }
    if ($first.Headers['Cache-Control'] -ne 'no-store' -or $first.Headers['Referrer-Policy'] -ne 'no-referrer') {
        throw 'Packaged bootstrap security headers are missing.'
    }
    Write-Output 'PACKAGED_BOOTSTRAP_SMOKE=PASS'
} finally {
    if ($backendProcess -and -not $backendProcess.HasExited) {
        Stop-Process -Id $backendProcess.Id -Force
    }
    $fullSmokeRoot = [IO.Path]::GetFullPath($smokeRoot)
    $safeName = (Split-Path -Leaf $fullSmokeRoot).StartsWith('shiyin-bootstrap-smoke-')
    if ($safeName -and $fullSmokeRoot.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $fullSmokeRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
