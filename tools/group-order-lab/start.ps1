param([int]$Port = 3027)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Push-Location $projectRoot
try { python tools/group-order-lab/server.py --port $Port }
finally { Pop-Location }
