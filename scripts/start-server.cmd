@echo off
rem MIR (wu liao xun jian) server - started at boot by the scheduled task, can also be run by hand.
rem Output goes to logs\server.log so the reason for an exit can be found later.
cd /d "%~dp0.."
if not exist logs mkdir logs
echo.>> logs\server.log
echo ===== %date% %time% start =====>> logs\server.log
"C:\Program Files\nodejs\node.exe" server\src\index.js >> logs\server.log 2>&1
set code=%errorlevel%
echo ===== %date% %time% exit %code% =====>> logs\server.log
exit /b %code%
