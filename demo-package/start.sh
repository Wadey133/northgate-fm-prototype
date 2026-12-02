#!/bin/sh
# Starts the Northgate FM demo in Docker Desktop (Mac or Linux) and opens it in the browser.
cd "$(dirname "$0")/app" || exit 1
PORT=$(sed -n 's/^DEMO_PORT=\(.*\)$/\1/p' ../settings.env 2>/dev/null | tr -d '\r')
PORT=${PORT:-8080}
if ! docker info >/dev/null 2>&1; then
  echo "Docker Desktop is not running. Start it, wait until it says it is running, then try again."
  exit 1
fi
echo "Starting the Northgate FM demo."
echo "The first time takes about 5 to 10 minutes: it builds the app and loads the demo data."
if ! docker compose --env-file ../settings.env -f docker-compose.demo.yml up -d --build --wait --wait-timeout 1500 app; then
  echo "Something went wrong. The last lines of the demo's log are below: send them to whoever gave you the demo."
  docker compose --env-file ../settings.env -f docker-compose.demo.yml logs --tail 40 setup app
  exit 1
fi
echo "The demo is running at http://localhost:$PORT"
echo "It keeps running in the background until you run stop.sh."
(open "http://localhost:$PORT" 2>/dev/null || xdg-open "http://localhost:$PORT" 2>/dev/null) || true
