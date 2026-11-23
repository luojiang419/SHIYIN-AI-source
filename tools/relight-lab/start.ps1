param([int]$Port=3026)
$ErrorActionPreference='Stop'
$labRoot=$PSScriptRoot
if (-not (Test-Path -LiteralPath "$labRoot/frontend/node_modules")) {
    npm ci --prefix "$labRoot/frontend" --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw '演示依赖安装失败' }
}
npm run build --prefix "$labRoot/frontend"
if ($LASTEXITCODE -ne 0) { throw '打光编辑器构建失败' }
python "$labRoot/server.py" --port $Port
