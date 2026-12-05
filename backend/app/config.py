"""All configuration comes from environment variables (or backend/.env)."""

from functools import lru_cache
from pathlib import Path

from pydantic import HttpUrl, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).resolve().parent.parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    # Project URL only, e.g. https://abcd1234.supabase.co
    supabase_url: HttpUrl
    # Exact browser origins that may call this API (JSON list in the env var).
    allowed_origins: list[str] = []
    # Needed from Milestone 2 on. Without it /runs answers 503 but login still works.
    database_url: SecretStr | None = None

    @field_validator("database_url", mode="before")
    @classmethod
    def empty_means_not_set(cls, value: object) -> object:
        return value or None

    @property
    def supabase_issuer(self) -> str:
        """Value of the `iss` claim in this project's tokens."""
        return f"{str(self.supabase_url).rstrip('/')}/auth/v1"

    @property
    def supabase_jwks_url(self) -> str:
        return f"{self.supabase_issuer}/.well-known/jwks.json"


@lru_cache
def get_settings() -> Settings:
    return Settings()
