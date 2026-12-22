@echo off
setlocal
"%~dp0python\python.exe" -B -X utf8 "%~dp0djy.py" probe %*
exit /b %errorlevel%
