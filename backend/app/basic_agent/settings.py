"""Agent settings, separate from the API settings so the CLI does not need Supabase."""

from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.config import ENV_FILE


class ModelPrice(BaseModel):
    """US dollars per million tokens."""

    input: Decimal
    output: Decimal
    cache_write: Decimal
    cache_read: Decimal


# Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-01)
DEFAULT_PRICES = {
    "claude-opus-5-5": {"input": "4", "output": "20", "cache_write": "5", "cache_read": "0.20"},
    "claude-sonnet-5-5": {
        "input": "2",
        "output": "10",
        "cache_write": "2.50",
        "cache_read": "0.10",
    },
}


class AgentSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    anthropic_api_key: SecretStr = Field(min_length=1)  # SecretStr never prints its value
    anthropic_model: str = "claude-opus-5-5"
    # extract() makes its own model call; empty = the same model as the agent.
    anthropic_extract_model: str | None = None
    model_prices: dict[str, ModelPrice] = Field(default=DEFAULT_PRICES, validate_default=True)
    agent_effort: Literal["low", "medium", "high", "xhigh", "max"] = "medium"
    agent_max_steps: int = Field(default=15, ge=1)
    agent_max_cost_usd: Decimal = Field(default=Decimal("0.50"), gt=0)
    agent_max_output_tokens: int = Field(default=16000, ge=1)
    agent_lease_seconds: int = Field(default=180, ge=1)
    agent_max_page_chars: int = Field(default=12000, ge=500)
    # The highest limits a user may choose for one run in the extension's settings.
    agent_max_steps_limit: int = Field(default=50, ge=1)
    agent_max_cost_limit_usd: Decimal = Field(default=Decimal("5.00"), gt=0)

    @model_validator(mode="after")
    def model_has_a_price(self) -> "AgentSettings":
        # Without a price the cost limit could not work, so refuse to start.
        for model in (self.anthropic_model, self.extract_model):
            if model not in self.model_prices:
                raise ValueError(f"MODEL_PRICES has no entry for {model!r}")
        if self.agent_max_steps > self.agent_max_steps_limit:
            raise ValueError("AGENT_MAX_STEPS is above AGENT_MAX_STEPS_LIMIT")
        if self.agent_max_cost_usd > self.agent_max_cost_limit_usd:
            raise ValueError("AGENT_MAX_COST_USD is above AGENT_MAX_COST_LIMIT_USD")
        return self

    @property
    def price(self) -> ModelPrice:
        return self.model_prices[self.anthropic_model]

    @property
    def extract_model(self) -> str:
        return self.anthropic_extract_model or self.anthropic_model
