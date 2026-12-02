@echo off
rem Stops the Northgate FM demo. Its data is kept for next time.
setlocal
cd /d "%~dp0app"
title Northgate FM demo
docker compose --env-file "..\settings.env" -f docker-compose.demo.yml stop
if errorlevel 1 (
  echo.
  echo The demo could not be stopped. Is Docker Desktop running?
  pause
  exit /b 1
)
echo.
echo The demo has stopped. Its data is kept for next time.
timeout /t 5 >nul
