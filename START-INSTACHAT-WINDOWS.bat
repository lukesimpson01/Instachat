@echo off
setlocal
title InstaChat - Windows Launcher
cd /d "%~dp0"
echo.
echo Starting InstaChat for Windows...
echo Keep this window open while InstaChat is running.
echo.
node "scripts\dev-launcher.mjs"
if errorlevel 1 (
  echo.
  echo InstaChat could not start. Review the error above.
  pause
)
endlocal
