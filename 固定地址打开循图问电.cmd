@echo off
setlocal
cd /d "%~dp0"
node "%~dp0local-preview\serve.cjs"
if errorlevel 1 pause
