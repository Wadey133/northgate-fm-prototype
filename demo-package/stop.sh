#!/bin/sh
# Stops the Northgate FM demo. Its data is kept for next time.
# From the install package the app is in "app" beside this file; from a download of the repository it is the folder
# above. settings.env is always beside this file.
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1
SETTINGS="$HERE/settings.env"
if [ -f "$HERE/app/docker-compose.demo.yml" ]; then cd "$HERE/app"; else cd "$HERE/.."; fi || exit 1
if [ ! -f docker-compose.demo.yml ]; then
  echo "This folder does not contain the demo. Unzip the whole download, then run this from its demo-package folder."
  exit 1
fi
docker compose --env-file "$SETTINGS" -f docker-compose.demo.yml stop && echo "The demo has stopped. Its data is kept for next time."
