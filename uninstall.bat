@echo off
cd /d "%~dp0"
node tools\build.js --uninstall
pause
