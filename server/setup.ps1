$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "==> 1/4 Creating Python virtual environment (server\.venv)..." -ForegroundColor Cyan
if (-not (Test-Path ".venv")) {
    python -m venv .venv
}

$py = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"

Write-Host "==> 2/4 Upgrading pip and installing PyTorch (CUDA 12.4)..." -ForegroundColor Cyan
& $py -m pip install --upgrade pip
& $py -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124

Write-Host "==> 3/4 Cloning Tencent/Hunyuan3D-2 and Hunyuan3D-2.1..." -ForegroundColor Cyan
if (-not (Test-Path "Hunyuan3D-2")) {
    git clone --depth 1 https://github.com/Tencent/Hunyuan3D-2.git Hunyuan3D-2
}
if (-not (Test-Path "Hunyuan3D-2.1")) {
    git -c core.longpaths=true clone --depth 1 https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1.git Hunyuan3D-2.1
}

Write-Host "==> 4/4 Installing server requirements..." -ForegroundColor Cyan
& $py -m pip install -r requirements.txt

Write-Host ""
Write-Host "Setup complete! Run .\start.ps1 to launch the local Photo-to-3D server." -ForegroundColor Green
