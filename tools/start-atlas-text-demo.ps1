param([int]$Port = 8963)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Write-Host "重构视界普通文本工具演示：http://127.0.0.1:$Port/?text-demo=1"
Write-Host '使用隔离文档数据；字体与文本参数保存在当前浏览器；不配置在线生成模型。'
Push-Location $projectRoot
try { python tools/atlas-text-demo-server.py --port $Port }
finally { Pop-Location }
