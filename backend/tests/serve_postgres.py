"""Temporary Postgres for the extension's e2e test. Prints its URL; stops when stdin closes."""

import sys
import tempfile

import pixeltable_pgserver

from app.db import migrate

server = pixeltable_pgserver.get_server(tempfile.mkdtemp(), cleanup_mode="delete")
migrate(server.get_uri())
print(server.get_uri(), flush=True)
sys.stdin.read()
server.cleanup()
