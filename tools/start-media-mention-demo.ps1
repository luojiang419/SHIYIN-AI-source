param([int]$Port = 8964)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Write-Host "素材引用交互演示：http://127.0.0.1:$Port/"
Push-Location $projectRoot
try { python tools/media-mention-demo-server.py --port $Port }
finally { Pop-Location }
