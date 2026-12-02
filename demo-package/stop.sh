#!/bin/sh
# Stops the Northgate FM demo. Its data is kept for next time.
cd "$(dirname "$0")/app" || exit 1
docker compose --env-file ../settings.env -f docker-compose.demo.yml stop && echo "The demo has stopped. Its data is kept for next time."
