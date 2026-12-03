@echo off
rem Stops the Northgate FM demo. Its data is kept for next time.
setlocal
rem From the install package the app is in "app" beside this file; from a download of the repository it is the
rem folder above. settings.env is always beside this file.
set "SETTINGS=%~dp0settings.env"
if exist "%~dp0app\docker-compose.demo.yml" (cd /d "%~dp0app") else (cd /d "%~dp0..")
if not exist "docker-compose.demo.yml" (
  echo This folder does not contain the demo. Unzip the whole download, then run this file from its demo-package folder.
  pause
  exit /b 1
)
title Northgate FM demo
docker compose --env-file "%SETTINGS%" -f docker-compose.demo.yml stop
if errorlevel 1 (
  echo.
  echo The demo could not be stopped. Is Docker Desktop running?
  pause
  exit /b 1
)
echo.
echo The demo has stopped. Its data is kept for next time.
timeout /t 5 >nul
