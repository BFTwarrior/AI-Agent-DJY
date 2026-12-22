@echo off
setlocal
pushd "%~dp0" || exit /b 1
"%~dp0bin\node.exe" --test test/*.test.js dev/tabs.test.mjs
set "result=%errorlevel%"
popd
exit /b %result%
