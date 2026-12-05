"""Tests run against a real local JWKS server with keys made on the fly. No network."""

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi.testclient import TestClient

from app.auth import get_jwks_client
from app.config import Settings
from app.main import build_app

ORIGIN = "chrome-extension://lhllpaggfeofebnnomdcajbcffbaajdg"
USER_ID = str(uuid.uuid4())
EC_KEY = ec.generate_private_key(ec.SECP256R1())
RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _jwks() -> dict:
    ec_jwk = jwt.algorithms.ECAlgorithm.to_jwk(EC_KEY.public_key(), as_dict=True)
    rsa_jwk = jwt.algorithms.RSAAlgorithm.to_jwk(RSA_KEY.public_key(), as_dict=True)
    return {
        "keys": [
            {**ec_jwk, "kid": "ec-1", "alg": "ES256", "use": "sig"},
            {**rsa_jwk, "kid": "rsa-1", "alg": "RS256", "use": "sig"},
        ]
    }


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.hits += 1
        found = self.path == "/auth/v1/.well-known/jwks.json"
        self.send_response(200 if found else 404)
        self.end_headers()
        self.wfile.write(self.server.body.encode() if found else b"")

    def log_message(self, *args):
        pass


class FakeSupabase(HTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), _Handler)
        self.body = json.dumps(_jwks())
        self.hits = 0
        self.url = f"http://127.0.0.1:{self.server_port}"


@pytest.fixture
def supabase():
    get_jwks_client.cache_clear()
    server = FakeSupabase()
    thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def client(supabase):
    settings = Settings(
        _env_file=None, database_url=None, supabase_url=supabase.url, allowed_origins=[ORIGIN]
    )
    return TestClient(build_app(settings))


@pytest.fixture
def make_token(supabase):
    """make_token(claim=value) overrides a claim; claim=None removes it."""

    def build(key=EC_KEY, kid="ec-1", alg="ES256", **overrides):
        now = int(time.time())
        claims = {
            "iss": f"{supabase.url}/auth/v1",
            "aud": "authenticated",
            "sub": USER_ID,
            "role": "authenticated",
            "email": "user@example.com",
            "is_anonymous": False,
            "iat": now,
            "exp": now + 3600,
        }
        claims.update(overrides)
        claims = {k: v for k, v in claims.items() if v is not None}
        return jwt.encode(claims, key, algorithm=alg, headers={"kid": kid})

    return build


@pytest.fixture(scope="session")
def database_url(tmp_path_factory):
    """A real, temporary Postgres 16. Needs no Docker and no installation."""
    import pixeltable_pgserver

    from app.db import migrate

    server = pixeltable_pgserver.get_server(tmp_path_factory.mktemp("pg"), cleanup_mode="delete")
    migrate(server.get_uri())
    yield server.get_uri()
    server.cleanup()
