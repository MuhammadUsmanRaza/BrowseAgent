import base64
import hashlib
import hmac
import json
import time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from tests.conftest import EC_KEY, RSA_KEY, USER_ID


def get_me(client, token):
    return client.get("/me", headers={"Authorization": f"Bearer {token}"})


def test_valid_es256_token(client, make_token):
    response = get_me(client, make_token())
    assert response.status_code == 200
    assert response.json() == {"id": USER_ID, "email": "user@example.com"}


def test_valid_rs256_token(client, make_token):
    assert get_me(client, make_token(RSA_KEY, "rsa-1", "RS256")).status_code == 200


def test_missing_token(client):
    response = client.get("/me")
    assert response.status_code == 401
    assert response.headers["WWW-Authenticate"] == "Bearer"


@pytest.mark.parametrize("token", ["abc", "a.b.c", "....", "e30.e30.e30"])
def test_garbage_token(client, supabase, token):
    assert get_me(client, token).status_code == 401
    assert supabase.hits == 0  # junk must not cause key downloads


def test_wrong_scheme(client):
    response = client.get("/me", headers={"Authorization": "Basic abc"})
    assert response.status_code == 401


def test_expired_token(client, make_token):
    response = get_me(client, make_token(exp=int(time.time()) - 60))
    assert response.status_code == 401
    assert response.json()["detail"] == "Token expired"


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "anon"},
        {"iss": "https://other-project.supabase.co/auth/v1"},
        {"role": "anon"},
        {"role": "service_role"},
        {"role": None},
        {"is_anonymous": True},
        {"sub": "not-a-uuid"},
        {"iat": int(time.time()) + 3600},
        {"sub": None},
        {"exp": None},
        {"iat": None},
        {"aud": None},
        {"iss": None},
    ],
)
def test_bad_claims(client, make_token, overrides):
    assert get_me(client, make_token(**overrides)).status_code == 401


def test_signed_by_another_key(client, make_token):
    attacker_key = ec.generate_private_key(ec.SECP256R1())
    assert get_me(client, make_token(attacker_key)).status_code == 401


def test_unknown_kid(client, make_token):
    assert get_me(client, make_token(kid="nope")).status_code == 401


def test_tampered_payload(client, make_token):
    head, _, signature = make_token().split(".")
    _, other_payload, _ = make_token(email="admin@example.com").split(".")
    assert get_me(client, f"{head}.{other_payload}.{signature}").status_code == 401


def test_alg_none(client, make_token):
    assert get_me(client, make_token(None, alg="none")).status_code == 401


def test_algorithm_confusion(client, make_token):
    """Attack: sign with HS256, using the server's PUBLIC key as the shared secret."""
    public_pem = EC_KEY.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    # Built by hand because PyJWT refuses to create such a token.
    header = json.dumps({"alg": "HS256", "typ": "JWT", "kid": "ec-1"}).encode()
    head = base64.urlsafe_b64encode(header).rstrip(b"=").decode()
    signing_input = f"{head}.{make_token().split('.')[1]}"
    mac = hmac.new(public_pem, signing_input.encode(), hashlib.sha256).digest()
    signature = base64.urlsafe_b64encode(mac).rstrip(b"=").decode()
    assert get_me(client, f"{signing_input}.{signature}").status_code == 401


def test_keys_are_cached(client, make_token, supabase):
    for _ in range(3):
        assert get_me(client, make_token()).status_code == 200
    assert supabase.hits == 1


@pytest.mark.parametrize("kind", ["down", "not_json"])
def test_supabase_unavailable_is_503(client, make_token, supabase, kind):
    token = make_token()
    if kind == "down":
        supabase.shutdown()
        supabase.server_close()
    else:
        supabase.body = "<html>maintenance</html>"
    assert get_me(client, token).status_code == 503


def test_project_without_asymmetric_keys_is_503(client, make_token, supabase):
    supabase.body = '{"keys": []}'
    assert get_me(client, make_token()).status_code == 503
