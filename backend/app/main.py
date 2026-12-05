"""FastAPI app. Run with: uv run uvicorn app.main:create_app --factory --reload"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import anthropic
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ValidationError

from app.agent.routes import add_error_handlers, router
from app.agent.service import RunService
from app.auth import CurrentUser, CurrentUserDep
from app.basic_agent.settings import AgentSettings
from app.config import Settings, get_settings
from app.db import open_pool

VERSION = "0.2.0"
PRIVACY_PAGE = Path(__file__).with_name("privacy.html")
logger = logging.getLogger("uvicorn.error")


class Health(BaseModel):
    status: str
    version: str


def load_agent_settings(settings: Settings) -> AgentSettings | None:
    """None when the agent is not set up. Login and /health still work then."""
    if settings.database_url is None:
        logger.warning("Agent disabled: DATABASE_URL is not set")
        return None
    try:
        return AgentSettings()
    except ValidationError as exc:
        for error in exc.errors():  # names and messages only, never values
            name = ".".join(map(str, error["loc"])).upper() or "SETTINGS"
            logger.warning("Agent disabled: %s: %s", name, error["msg"])
        return None


def create_app() -> FastAPI:
    settings = get_settings()
    return build_app(settings, load_agent_settings(settings))


def build_app(settings: Settings, agent_settings: AgentSettings | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if agent_settings is None or settings.database_url is None:
            yield
            return
        client = anthropic.Anthropic(
            api_key=agent_settings.anthropic_api_key.get_secret_value(),
            timeout=60,  # two tries must fit inside agent_lease_seconds
            max_retries=1,
        )
        pool = open_pool(settings.database_url.get_secret_value())
        app.state.runs = RunService(pool, client, agent_settings)
        try:
            yield
        finally:
            pool.close()
            client.close()

    app = FastAPI(title="BrowseAgent API", version=VERSION, lifespan=lifespan)
    app.state.runs = None
    # Every Depends(get_settings) sees the same settings the app was built with.
    app.dependency_overrides[get_settings] = lambda: settings

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.get("/health")
    def health() -> Health:
        """Public: is the server up? Says nothing about the user."""
        return Health(status="ok", version=VERSION)

    @app.get("/privacy", response_class=HTMLResponse)
    def privacy() -> str:
        """Public: the privacy policy linked from the side panel and the Chrome Web Store."""
        return PRIVACY_PAGE.read_text(encoding="utf-8")

    @app.get("/me")
    def me(user: CurrentUserDep) -> CurrentUser:
        """Protected: proves the backend accepted this user's token."""
        return user

    app.include_router(router)
    add_error_handlers(app)
    return app
