"""Connects HTTP requests to the graph: loads a saved run, resumes it, reports what is next."""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

import anthropic
from langgraph.types import Command, StateSnapshot
from psycopg_pool import ConnectionPool

from app.agent.graph import build_graph, initial_state
from app.agent.models import (
    ApprovalRequest,
    CreateRun,
    Next,
    Observation,
    RunCreated,
    RunSummary,
    RunView,
)
from app.basic_agent.settings import AgentSettings
from app.db import RunStopped, RunStore, make_checkpointer

logger = logging.getLogger(__name__)
STOPPED = {"type": "final", "status": "stopped", "summary": "You stopped this run."}


class RunNotFound(Exception):
    pass


class RunBusy(Exception):
    """Another request is working on this run right now."""


class WrongStep(Exception):
    """The request does not match what the run is waiting for."""

    def __init__(self, expected: Next):
        self.expected = expected


class RunService:
    def __init__(self, pool: ConnectionPool, client: anthropic.Anthropic, settings: AgentSettings):
        self.settings = settings
        self.store = RunStore(pool, settings.agent_lease_seconds)
        self.graph = build_graph(client, settings, self.store, make_checkpointer(pool))
        # Each step passes through at most 4 nodes; a run may use up to the highest limit.
        self.recursion_limit = settings.agent_max_steps_limit * 4 + 10

    # ---------- the four endpoints ----------

    def create(self, user_id: UUID, body: CreateRun) -> RunCreated:
        run_id = self.store.create(user_id, body.task)
        start_url = str(body.start_url) if body.start_url else None
        # The user's limits, but never above the server's maximum.
        s = self.settings
        steps = min(body.max_steps or s.agent_max_steps, s.agent_max_steps_limit)
        cost = min(body.max_cost_usd or s.agent_max_cost_usd, s.agent_max_cost_limit_usd)
        state = initial_state(body.task, start_url, body.allowed_hosts, steps, cost)
        try:
            with self._lease(run_id) as lease:
                self._invoke(run_id, lease, state)
        except Exception:
            self.store.delete(run_id)  # do not leave a run that can never start
            raise
        row = self._require_run(user_id, run_id)
        return RunCreated(run_id=run_id, next=self._next(self._load(run_id), row))

    def step(self, user_id: UUID, run_id: UUID, observation: Observation) -> Next:
        return self._resume(
            user_id,
            run_id,
            ("observe", "action"),
            observation.action_id,
            observation.model_dump(mode="json", exclude={"action_id"}),
        )

    def approve(self, user_id: UUID, run_id: UUID, body: ApprovalRequest) -> Next:
        decision = {"approved": body.approved, "note": body.note}
        return self._resume(user_id, run_id, ("approval_required",), body.action_id, decision)

    def cancel(self, user_id: UUID, run_id: UUID) -> Next:
        self._require_run(user_id, run_id)
        self.store.stop(run_id, user_id)
        return self._next(self._load(run_id), self._require_run(user_id, run_id))

    def history(self, user_id: UUID, limit: int) -> list[RunSummary]:
        rows = self.store.history(user_id, limit)
        return [RunSummary(**{**row, "cost_usd": str(row["cost_usd"])}) for row in rows]

    def view(self, user_id: UUID, run_id: UUID) -> RunView:
        row = self._require_run(user_id, run_id)
        saved = self._load(run_id)
        next_ = self._next(saved, row)
        events = saved.values.get("events", [])
        if not saved.values.get("final") and next_.type == "final":
            events = [*events, next_.model_dump(exclude_none=True)]
        return RunView(
            run_id=run_id,
            task=row["task"],
            status=next_.status if next_.type == "final" else "active",
            busy=row["busy"],
            cost_usd=str(self.store.spent(str(run_id))),
            steps_used=saved.values.get("step", 0),
            max_steps=saved.values.get("max_steps") or self.settings.agent_max_steps,
            max_cost_usd=saved.values.get("max_cost_usd") or str(self.settings.agent_max_cost_usd),
            notes=saved.values.get("notes", []),
            events=events,
            next=next_,
        )

    # ---------- shared logic ----------

    def _resume(
        self, user_id: UUID, run_id: UUID, types: tuple[str, ...], action_id: str, value: dict
    ) -> Next:
        self._require_run(user_id, run_id)
        with self._lease(run_id) as lease:
            # Loaded only after the lease is ours, so nobody can change it under us.
            expected = self._next(self._load(run_id), self._require_run(user_id, run_id))
            try:
                if expected.type == "retry":
                    # An earlier request was saved but did not finish. Its data is already in
                    # the saved state, so continue from there and ignore this copy.
                    self._invoke(run_id, lease, None)
                elif expected.type in types and expected.action_id == action_id:
                    self._invoke(run_id, lease, Command(resume=value))
                else:
                    raise WrongStep(expected)
            except RunStopped:
                pass  # the reply below says "stopped"
            saved = self._load(run_id)
            if saved.values.get("final"):
                self.store.set_status(run_id, saved.values["final"]["status"])
        # Read again: Stop may have been pressed while the model was thinking.
        return self._next(saved, self._require_run(user_id, run_id))

    def _config(self, run_id: UUID, lease: str = "") -> dict:
        return {
            "configurable": {"thread_id": str(run_id), "lease": lease},
            "recursion_limit": self.recursion_limit,
        }

    def _invoke(self, run_id: UUID, lease: str, value: object) -> None:
        # "sync" = each step is in Postgres before the next one starts.
        self.graph.invoke(value, self._config(run_id, lease), durability="sync")

    def _load(self, run_id: UUID) -> StateSnapshot:
        return self.graph.get_state(self._config(run_id))

    def _require_run(self, user_id: UUID, run_id: UUID) -> dict:
        row = self.store.get(run_id, user_id)
        if row is None:  # same answer for "does not exist" and "belongs to someone else"
            raise RunNotFound
        return row

    @contextmanager
    def _lease(self, run_id: UUID) -> Iterator[str]:
        lease = self.store.take_lease(run_id)
        if lease is None:
            raise RunBusy
        try:
            yield lease
        finally:
            try:
                self.store.release_lease(run_id, lease)
            except Exception:  # the lease runs out by itself; keep the original error
                logger.exception("Could not release the lease of run %s", run_id)

    @staticmethod
    def _next(saved: StateSnapshot, row: dict) -> Next:
        if row["status"] == "stopped":  # wins over anything the graph did afterwards
            return Next(**STOPPED)
        final = saved.values.get("final")
        if final:
            return Next(type="final", **final)
        if saved.interrupts:
            return Next(**saved.interrupts[0].value)
        return Next(type="retry")
