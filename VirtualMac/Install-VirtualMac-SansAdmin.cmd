@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\Install-VirtualMac-NoAdmin.ps1"
pause
