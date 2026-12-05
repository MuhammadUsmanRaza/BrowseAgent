import pytest
from pydantic import ValidationError

from app.config import Settings
from tests.conftest import ORIGIN


def test_health_is_public(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_privacy_policy_is_public(client):
    response = client.get("/privacy")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    page = response.text
    for must_say in ("Anthropic", "Supabase", "Render", "never sent", "not sold", "deleted"):
        assert must_say in page, must_say


def test_cors_allows_our_extension(client):
    response = client.get("/health", headers={"Origin": ORIGIN})
    assert response.headers["access-control-allow-origin"] == ORIGIN


def test_cors_preflight_allows_authorization_header(client):
    headers = {
        "Origin": ORIGIN,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
    }
    assert client.options("/me", headers=headers).status_code == 200


@pytest.mark.parametrize("origin", ["https://evil.example", "chrome-extension://" + "a" * 32])
def test_cors_blocks_other_origins(client, origin):
    response = client.get("/health", headers={"Origin": origin})
    assert "access-control-allow-origin" not in response.headers


def test_supabase_url_is_required(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_settings_from_env(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://abc.supabase.co/")
    monkeypatch.setenv("ALLOWED_ORIGINS", f'["{ORIGIN}"]')
    settings = Settings(_env_file=None)
    assert settings.allowed_origins == [ORIGIN]
    assert settings.supabase_issuer == "https://abc.supabase.co/auth/v1"
    assert settings.supabase_jwks_url == "https://abc.supabase.co/auth/v1/.well-known/jwks.json"
