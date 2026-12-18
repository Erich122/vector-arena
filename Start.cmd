@echo off
title Vector server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required. Download it from https://nodejs.org
  pause
  exit /b 1
)
if "%PORT%"=="" set PORT=8080
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul && start http://localhost:%PORT%"
node server\index.js
pause
