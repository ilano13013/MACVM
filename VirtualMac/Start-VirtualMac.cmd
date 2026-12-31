@echo off
setlocal
chcp 65001 >nul
title VirtualMac
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Installation requise : lancez d'abord Install-VirtualMac.cmd.
  pause
  exit /b 1
)
node server\index.js
pause
