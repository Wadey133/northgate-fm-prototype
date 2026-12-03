#!/bin/sh
# Starts the Northgate FM demo in Docker Desktop (Mac or Linux) and opens it in the browser.
# From the install package the app is in "app" beside this file; from a download of the repository it is the folder
# above. settings.env is always beside this file.
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1
SETTINGS="$HERE/settings.env"
if [ -f "$HERE/app/docker-compose.demo.yml" ]; then cd "$HERE/app"; else cd "$HERE/.."; fi || exit 1
if [ ! -f docker-compose.demo.yml ]; then
  echo "This folder does not contain the demo. Unzip the whole download, then run this from its demo-package folder."
  exit 1
fi
PORT=$(sed -n 's/^DEMO_PORT=\(.*\)$/\1/p' "$SETTINGS" 2>/dev/null | tr -d '\r')
PORT=${PORT:-8080}
if ! docker info >/dev/null 2>&1; then
  echo "Docker Desktop is not running. Start it, wait until it says it is running, then try again."
  exit 1
fi
echo "Starting the Northgate FM demo."
echo "The first time takes about 5 to 10 minutes: it builds the app and loads the demo data."
if ! docker compose --env-file "$SETTINGS" -f docker-compose.demo.yml up -d --build --wait --wait-timeout 1500 app; then
  echo "Something went wrong. The last lines of the demo's log are below: send them to whoever gave you the demo."
  docker compose --env-file "$SETTINGS" -f docker-compose.demo.yml logs --tail 40 setup app
  exit 1
fi
echo "The demo is running at http://localhost:$PORT"
echo "It keeps running in the background until you run stop.sh."
(open "http://localhost:$PORT" 2>/dev/null || xdg-open "http://localhost:$PORT" 2>/dev/null) || true
