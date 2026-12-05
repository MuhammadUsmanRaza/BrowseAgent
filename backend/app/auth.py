"""Checks the Supabase access token sent as `Authorization: Bearer <jwt>`."""

import logging
from functools import lru_cache
from json import JSONDecodeError
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import PyJWKClientConnectionError, PyJWKSetError, PyJWTError
from pydantic import UUID4, BaseModel, ValidationError

from app.config import Settings, get_settings

logger = logging.getLogger(__name__)

# Fixed here and never taken from the token: an attacker controls the token header.
# HS256 is left out on purpose (see DECISIONS.md).
ALLOWED_ALGORITHMS = ["ES256", "RS256"]

bearer_scheme = HTTPBearer(auto_error=False)


class CurrentUser(BaseModel):
    id: UUID4
    email: str | None = None


@lru_cache
def get_jwks_client(jwks_url: str) -> jwt.PyJWKClient:
    # One client per URL, so the public keys are cached (5 min) between requests.
    return jwt.PyJWKClient(jwks_url, lifespan=300, timeout=5)


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED, detail, headers={"WWW-Authenticate": "Bearer"}
    )


# A plain `def` (not async): fetching keys blocks, so FastAPI runs this in a thread.
def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CurrentUser:
    if credentials is None:
        raise _unauthorized("Not authenticated")
    token = credentials.credentials

    try:
        # Cheap check first, so junk tokens never trigger a key download.
        if jwt.get_unverified_header(token).get("alg") not in ALLOWED_ALGORITHMS:
            raise _unauthorized("Unsupported token algorithm")

        key = get_jwks_client(settings.supabase_jwks_url).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            key,
            algorithms=ALLOWED_ALGORITHMS,
            audience="authenticated",
            issuer=settings.supabase_issuer,
            leeway=10,  # small clock differences between servers
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
        # Anonymous sign-ins are real Supabase users, but BrowseAgent needs a real account.
        if claims.get("role") != "authenticated" or claims.get("is_anonymous"):
            raise _unauthorized("A signed-in account is required")
        return CurrentUser(id=claims["sub"], email=claims.get("email"))
    except (PyJWKClientConnectionError, PyJWKSetError, JSONDecodeError) as exc:
        # Not the user's fault: Supabase is down, or has no asymmetric signing key.
        logger.error("Could not load public keys: %s", exc)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Auth service is unavailable"
        ) from exc
    except jwt.ExpiredSignatureError as exc:
        raise _unauthorized("Token expired") from exc
    except (PyJWTError, ValidationError) as exc:
        # The reason goes to the log only; callers get no hints.
        logger.info("Token rejected: %s", type(exc).__name__)
        raise _unauthorized("Invalid token") from exc


CurrentUserDep = Annotated[CurrentUser, Depends(get_current_user)]
