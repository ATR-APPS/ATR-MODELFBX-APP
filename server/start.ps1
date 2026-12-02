param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 8000
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$venvUvicorn = Join-Path $PSScriptRoot ".venv\Scripts\uvicorn.exe"
if (-not (Test-Path $venvUvicorn)) {
    Write-Error "Virtual environment not found. Run .\setup.ps1 first."
}

$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"

Write-Host "Starting ATR-MODELFBX Local Photo-to-3D Server on http://127.0.0.1:$Port ..." -ForegroundColor Cyan
& $venvUvicorn app:app --host 127.0.0.1 --port $Port
