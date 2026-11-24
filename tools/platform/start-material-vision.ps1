param(
    [string]$MiniMaxRoot = 'F:\app\minimax',
    [string]$Model = 'Qwen3.5-9B-Q4_K_M.gguf',
    [string]$Projector = 'Qwen3.5-9B-mmproj-F16.gguf',
    [int]$Port = 8189
)
$ErrorActionPreference = 'Stop'
$modelRoot = Join-Path $MiniMaxRoot 'data/assistant-models'
$binary = (Resolve-Path -LiteralPath (Join-Path $MiniMaxRoot 'vendor/clone-llama/llama-server.exe')).Path
$weights = (Resolve-Path -LiteralPath (Join-Path $modelRoot $Model)).Path
$projection = (Resolve-Path -LiteralPath (Join-Path $modelRoot $Projector)).Path
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "端口 $Port 已被使用" }
Write-Host "视觉接口 http://127.0.0.1:$Port/v1，模型 material-vision"
& $binary --host 127.0.0.1 --port $Port --alias material-vision -m $weights --mmproj $projection -ngl 99 -c 16384 --parallel 1 --reasoning off --sleep-idle-seconds 120
exit $LASTEXITCODE
