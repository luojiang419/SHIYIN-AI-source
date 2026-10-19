param([int]$Port = 8963)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$env:ATLAS_TEST_DATA_ROOT = Join-Path $projectRoot '.codex-artifacts/atlas-text-real-page/data'
$env:ATLAS_TEST_PROVIDERS = '[]'
Write-Host "重构视界真实页面文本演示：http://127.0.0.1:$Port/?text-demo=1"
Write-Host '使用隔离文档数据；字体与文本参数保存在当前浏览器；不配置在线生成模型。'
Push-Location $projectRoot
try { python tests/support/atlas_layers_server.py --port $Port }
finally { Pop-Location }
