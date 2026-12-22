@echo off
setlocal
set "failed=0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0register.ps1" -Uninstall
if errorlevel 1 set "failed=1"
"%~dp0python\python.exe" -B -X utf8 "%~dp0dev\codex\hooks.py" --remove
if errorlevel 1 set "failed=1"
exit /b %failed%
