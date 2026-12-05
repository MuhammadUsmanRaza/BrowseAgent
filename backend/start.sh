#!/bin/sh
# Container start: create or update the database tables (safe to repeat), then serve the API.
set -e
if [ -n "$DATABASE_URL" ]; then
  python -m app.db
fi
exec uvicorn app.main:create_app --factory --host 0.0.0.0 --port "$PORT"
