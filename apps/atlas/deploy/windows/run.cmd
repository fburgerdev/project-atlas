@echo off
rem Starts Atlas without a window; run at login by "Atlas.vbs" in the Startup folder (install.ps1).
rem Takes the newest version from GitHub first. What it prints goes to atlas.log in the data folder.
cd /d "%~dp0..\.."
set "DATA=%LOCALAPPDATA%\atlas"
if defined ATLAS_DATA set "DATA=%ATLAS_DATA%"
if not exist "%DATA%" mkdir "%DATA%"
set "OUT=%DATA%\atlas.log"
echo %date% %time% starting > "%OUT%"
git pull --ff-only -q >> "%OUT%" 2>&1
rem A changed icon reaches the Start-menu and desktop shortcuts (see shortcuts.ps1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\deploy\windows\shortcuts.ps1" >> "%OUT%" 2>&1
set "RESTARTS=0"
:run
node "%CD%\server.mjs" >> "%OUT%" 2>&1
set "CODE=%errorlevel%"
echo %date% %time% stopped with code %CODE% >> "%OUT%"
rem 75: Atlas took a new version of itself (runner.mjs) and starts again at once.
if "%CODE%"=="75" goto run
rem 0 is a stop on purpose (or Atlas already running). Anything else starts it again, up to 20 times.
if "%CODE%"=="0" goto :eof
set /a RESTARTS+=1
if %RESTARTS% gtr 20 goto :eof
ping -n 6 127.0.0.1 >nul
goto run
