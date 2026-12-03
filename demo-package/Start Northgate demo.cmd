@echo off
rem Starts the Northgate FM demo in Docker Desktop and opens it in the browser.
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

set PORT=8080
if exist "%SETTINGS%" for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%SETTINGS%") do if /i "%%a"=="DEMO_PORT" if not "%%b"=="" set PORT=%%b

docker info >nul 2>&1
if errorlevel 1 (
  echo Starting Docker Desktop...
  if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
  set /a tries=0
  goto waitdocker
)
goto dockerok

:waitdocker
timeout /t 5 /nobreak >nul
docker info >nul 2>&1
if not errorlevel 1 goto dockerok
set /a tries+=1
if %tries% lss 36 goto waitdocker
echo.
echo Docker Desktop is not running. Start it from the Start menu, wait until it says it is running, then try again.
pause
exit /b 1

:dockerok
echo.
echo Starting the Northgate FM demo.
echo The first time takes about 5 to 10 minutes: it builds the app and loads the demo data.
echo After that it starts in under a minute.
echo.
docker compose --env-file "%SETTINGS%" -f docker-compose.demo.yml up -d --build --wait --wait-timeout 1500 app
if errorlevel 1 goto fail

echo.
echo The demo is running at http://localhost:%PORT%
echo It keeps running in the background until you run "Stop Northgate demo".
start "" "http://localhost:%PORT%"
timeout /t 10 >nul
exit /b 0

:fail
echo.
echo Something went wrong. The last lines of the demo's log are below: send them to whoever gave you the demo.
docker compose --env-file "%SETTINGS%" -f docker-compose.demo.yml logs --tail 40 setup app
pause
exit /b 1
