# Lets the web app start this server through an atr-photo3d:// link.
#   Enable (once):  powershell -NoProfile -ExecutionPolicy Bypass -File "launcher.ps1" -Install
#   Disable:        powershell -NoProfile -ExecutionPolicy Bypass -File "launcher.ps1" -Uninstall
#
# Any website can open such a link, so it can only carry a port number.
# What gets executed is always the start.ps1 next to this file.
param(
    [switch]$Install,
    [switch]$Uninstall,
    [string]$Url
)

$ErrorActionPreference = "Stop"
$key = "HKCU:\Software\Classes\atr-photo3d"

if ($Install) {
    $command = '"{0}\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Url "%1"' -f $env:SystemRoot, $PSCommandPath
    New-Item -Path "$key\shell\open\command" -Force | Out-Null
    Set-Item -Path $key -Value "URL:ATR Photo-to-3D"
    Set-ItemProperty -Path $key -Name "URL Protocol" -Value ""
    Set-Item -Path "$key\shell\open\command" -Value $command
    Write-Host "Done. You can now start the server from the web app." -ForegroundColor Green
    exit 0
}

if ($Uninstall) {
    if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force }
    Write-Host "Done. The web app can no longer start the server." -ForegroundColor Green
    exit 0
}

if ($Url -notmatch '^atr-photo3d://start/?\?port=([0-9]{4,5})$') {
    Write-Host "Invalid link." -ForegroundColor Red
    exit 1
}
$port = [int]$Matches[1]
if ($port -lt 1024 -or $port -gt 65535) {
    Write-Host "Invalid port: $port" -ForegroundColor Red
    exit 1
}

$Host.UI.RawUI.WindowTitle = "ATR Photo-to-3D - port $port (close this window to stop)"
try {
    & (Join-Path $PSScriptRoot "start.ps1") -Port $port
    if ($LASTEXITCODE) { throw "The server stopped with code $LASTEXITCODE. Is port $port already in use?" }
} catch {
    Write-Host $_ -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
}
