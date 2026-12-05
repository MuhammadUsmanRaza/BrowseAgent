"""The runs API. Plain `def` endpoints: FastAPI runs them in threads, as our code blocks."""

import logging
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg_pool import PoolTimeout

from app.agent.graph import ModelUnavailable
from app.agent.models import (
    ApprovalRequest,
    CreateRun,
    Next,
    RunCreated,
    RunSummary,
    RunView,
    StepRequest,
)
from app.agent.service import RunBusy, RunNotFound, RunService, WrongStep
from app.auth import CurrentUserDep
from app.db import LeaseLost

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/runs", tags=["runs"])


def get_service(request: Request) -> RunService:
    service = request.app.state.runs
    if service is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The agent is not configured: set DATABASE_URL and ANTHROPIC_API_KEY.",
        )
    return service


ServiceDep = Annotated[RunService, Depends(get_service)]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_run(body: CreateRun, user: CurrentUserDep, service: ServiceDep) -> RunCreated:
    return service.create(user.id, body)


@router.get("")
def history(
    user: CurrentUserDep, service: ServiceDep, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[RunSummary]:
    """The user's runs, newest first."""
    return service.history(user.id, limit)


@router.post("/{run_id}/step")
def step(run_id: UUID, body: StepRequest, user: CurrentUserDep, service: ServiceDep) -> Next:
    return service.step(user.id, run_id, body.observation)


@router.post("/{run_id}/approval")
def approval(
    run_id: UUID, body: ApprovalRequest, user: CurrentUserDep, service: ServiceDep
) -> Next:
    return service.approve(user.id, run_id, body)


@router.post("/{run_id}/cancel")
def cancel(run_id: UUID, user: CurrentUserDep, service: ServiceDep) -> Next:
    """Stop: works even while a step is running. Nothing is sent to the model afterwards."""
    return service.cancel(user.id, run_id)


@router.get("/{run_id}")
def get_run(run_id: UUID, user: CurrentUserDep, service: ServiceDep) -> RunView:
    return service.view(user.id, run_id)


def add_error_handlers(app: FastAPI) -> None:
    def reply(http_status: int, detail: str, **extra) -> JSONResponse:
        return JSONResponse({"detail": detail, **extra}, status_code=http_status)

    @app.exception_handler(RequestValidationError)
    def invalid_request(request: Request, exc: RequestValidationError):
        # The default handler repeats the input (page content, or text that cannot be encoded).
        problems = [f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()]
        text = "; ".join(problems)[:500].encode("ascii", "replace").decode()
        return reply(422, f"Invalid request: {text}", code="invalid")

    @app.exception_handler(RunNotFound)
    def not_found(request: Request, exc: RunNotFound):
        return reply(404, "Run not found")

    @app.exception_handler(RunBusy)
    @app.exception_handler(LeaseLost)
    def busy(request: Request, exc: Exception):
        return reply(409, "Another request is working on this run. Try again shortly.", code="busy")

    @app.exception_handler(WrongStep)
    def wrong_step(request: Request, exc: WrongStep):
        # Tells the extension where the run really is, so it can continue from there.
        expected = exc.expected.model_dump(mode="json")
        detail = "The run is waiting for something else."
        return reply(409, detail, code="wrong_step", next=expected)

    @app.exception_handler(ModelUnavailable)
    def model_unavailable(request: Request, exc: ModelUnavailable):
        logger.error("Model call failed: %s", exc)
        return reply(
            503, "The AI model is unavailable. Your run is saved; try again.", code="retry"
        )

    @app.exception_handler(psycopg.OperationalError)
    @app.exception_handler(PoolTimeout)
    def database_down(request: Request, exc: Exception):
        logger.error("Database problem: %s", type(exc).__name__)
        return reply(503, "The database is unavailable. Try again.", code="retry")
