param([int]$Port = 3033)
$ErrorActionPreference = 'Stop'
python "$PSScriptRoot/server.py" --port $Port
