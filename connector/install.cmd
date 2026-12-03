@echo off
setlocal
title ATR MODELFBX - Claude
echo.
echo   ATR MODELFBX - Claude
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo   Falta Node.js. Instalalo desde https://nodejs.org y abre este archivo otra vez.
  echo   Node.js is missing. Install it from https://nodejs.org and open this file again.
  echo.
  pause
  exit /b 1
)
set "ATR_SELF=%~f0"
set "ATR_OUT=%TEMP%\atr-claude-%RANDOM%.mjs"
node -e "const fs=require('fs'),s=fs.readFileSync(process.env.ATR_SELF,'utf8'),m='//'+'#connector';fs.writeFileSync(process.env.ATR_OUT,s.slice(s.indexOf(m)))"
node "%ATR_OUT%" install
del "%ATR_OUT%" >nul 2>nul
echo.
pause
exit /b
