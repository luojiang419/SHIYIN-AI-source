param(
    [string]$ShiyinRoot = 'E:\APP\SHIYIN-AI'
)

$ErrorActionPreference = 'Stop'
$atlasRoot = Split-Path -Parent $PSScriptRoot
$targetPackage = Join-Path $ShiyinRoot 'canvas_core\atlas'
$webRoots = @(
    (Join-Path $ShiyinRoot 'app\web'),
    (Join-Path $ShiyinRoot 'static')
)

if (!(Test-Path (Join-Path $ShiyinRoot 'main.py'))) { throw "未找到 SHIYIN AI 项目：$ShiyinRoot" }

Remove-Item -LiteralPath $targetPackage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $targetPackage,(Join-Path $targetPackage 'templates') | Out-Null

Copy-Item -Path (Join-Path $atlasRoot 'atlas\*') -Destination $targetPackage -Recurse -Force
Copy-Item -LiteralPath (Join-Path $atlasRoot 'templates\collage-03') -Destination (Join-Path $targetPackage 'templates') -Recurse -Force
Get-ChildItem -LiteralPath $targetPackage -Directory -Recurse -Force -Filter '__pycache__' | Remove-Item -Recurse -Force

foreach ($webRoot in $webRoots) {
    $targetWeb = Join-Path $webRoot 'atlas'
    Remove-Item -LiteralPath $targetWeb -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $targetWeb | Out-Null
    Copy-Item -Path (Join-Path $atlasRoot 'studio\*') -Destination $targetWeb -Recurse -Force
    Remove-Item -LiteralPath (Join-Path $webRoot 'gpt-chat.html') -Force -ErrorAction SilentlyContinue
    $index = Join-Path $webRoot 'index.html'
    $content = Get-Content -LiteralPath $index -Raw -Encoding utf8
    $content = $content.Replace("switchUI(this, 'gpt-chat')", "switchUI(this, 'atlas')")
    $content = $content -replace '<span class="nav-text"\s*>AI助手</span>', '<span class="nav-text">Atlas · 重构视界</span>'
    $content = $content.Replace('data-i18n="nav.gpt"'.Replace('\', ''), '')
    $content = $content.Replace("'gpt-chat'", "'atlas'")
    $content = $content.Replace('id="frame-gpt-chat" data-src="/static/gpt-chat.html', 'id="frame-atlas" data-src="/static/atlas/index.html')
    Set-Content -LiteralPath $index -Value $content -Encoding utf8 -NoNewline
}

Write-Output "Atlas 已同步到 $ShiyinRoot"
