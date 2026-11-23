param([int]$Port = 3031)
$ErrorActionPreference = 'Stop'
python (Join-Path $PSScriptRoot 'server.py') --port $Port
