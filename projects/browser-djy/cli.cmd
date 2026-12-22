@echo off
setlocal
"%~dp0python\python.exe" -B -X utf8 "%~dp0djy.py" --json-lines %*
exit /b %errorlevel%
