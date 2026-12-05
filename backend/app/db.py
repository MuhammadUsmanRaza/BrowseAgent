"""Postgres access. Create or update the tables with: uv run python -m app.db

All tables live in the private schema `browseagent`. Supabase publishes the `public` schema
through its Data API, so nothing of ours may be there.
"""

import sys
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
from langgraph.checkpoint.postgres import PostgresSaver
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

SCHEMA = "browseagent"

TABLES = """
CREATE TABLE IF NOT EXISTS runs (
    id           uuid PRIMARY KEY,
    user_id      uuid NOT NULL,
    task         text NOT NULL,
    status       text NOT NULL DEFAULT 'active',
    lease_token  uuid,                -- set while one request is working on the run
    lease_until  timestamptz,         -- a crashed server's lease simply runs out
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS runs_user_idx ON runs (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS usage_events (
    id                  uuid PRIMARY KEY,
    run_id              uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    step                int NOT NULL,
    model               text NOT NULL,
    input_tokens        int NOT NULL,
    output_tokens       int NOT NULL,
    cache_write_tokens  int NOT NULL,
    cache_read_tokens   int NOT NULL,
    cost_usd            numeric(14, 8) NOT NULL,
    latency_ms          int NOT NULL,
    created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_events_run_idx ON usage_events (run_id);
"""


class LeaseLost(Exception):
    """Another request took over this run."""


class RunStopped(Exception):
    """The user pressed Stop. Raised before a model call, so nothing more is spent."""


def safe_conninfo(url: str) -> str:
    """Adds TLS for remote servers and refuses the pooler mode that would break us."""
    info = conninfo_to_dict(url)
    if str(info.get("port")) == "6543":
        raise ValueError(
            "DATABASE_URL uses port 6543 (transaction pooler). Use the session pooler or the "
            "direct connection, port 5432."
        )
    if info.get("host") not in ("localhost", "127.0.0.1", "::1"):
        # libpq's default ("prefer") silently falls back to an unencrypted connection.
        if info.get("sslmode") not in ("require", "verify-ca", "verify-full"):
            info["sslmode"] = "require"
    return make_conninfo(**info)


def _use_schema(conn: psycopg.Connection) -> None:
    conn.execute(f"SET search_path TO {SCHEMA}")


def open_pool(url: str, read_only: bool = False) -> ConnectionPool:
    kwargs: dict[str, Any] = {"autocommit": True, "row_factory": dict_row}  # for PostgresSaver
    if read_only:  # Postgres itself refuses every write on these connections
        kwargs["options"] = "-c default_transaction_read_only=on"
    return ConnectionPool(
        safe_conninfo(url),
        min_size=1,
        max_size=10,
        kwargs=kwargs,
        configure=_use_schema,
        check=ConnectionPool.check_connection,  # replaces connections the server has dropped
        open=True,
    )


def make_checkpointer(pool: ConnectionPool) -> PostgresSaver:
    # None = never rebuild custom Python classes from database content.
    return PostgresSaver(pool, serde=JsonPlusSerializer(allowed_msgpack_modules=None))


def migrate(url: str) -> None:
    with psycopg.connect(safe_conninfo(url), autocommit=True, row_factory=dict_row) as conn:
        conn.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
        conn.execute(f"REVOKE ALL ON SCHEMA {SCHEMA} FROM PUBLIC")
        _use_schema(conn)
        conn.execute(TABLES)
        PostgresSaver(conn).setup()


class RunStore:
    """Plain SQL for `runs` and `usage_events`. Every read is limited to one user."""

    def __init__(self, pool: ConnectionPool, lease_seconds: int):
        self.pool = pool
        self.lease_seconds = lease_seconds

    def create(self, user_id: UUID, task: str) -> UUID:
        run_id = uuid4()
        with self.pool.connection() as conn:
            conn.execute(
                "INSERT INTO runs (id, user_id, task) VALUES (%s, %s, %s)", (run_id, user_id, task)
            )
        return run_id

    def delete(self, run_id: UUID) -> None:
        with self.pool.connection() as conn:
            conn.execute("DELETE FROM runs WHERE id = %s", (run_id,))

    def get(self, run_id: UUID, user_id: UUID) -> dict[str, Any] | None:
        with self.pool.connection() as conn:
            return conn.execute(
                "SELECT id, task, status, coalesce(lease_until > now(), false) AS busy "
                "FROM runs WHERE id = %s AND user_id = %s",
                (run_id, user_id),
            ).fetchone()

    def history(self, user_id: UUID, limit: int, search: str | None = None) -> list[dict[str, Any]]:
        """The user's newest runs with what each one cost. `search`: words in the task."""
        pattern = None
        if search:
            escaped = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"%{escaped}%"
        with self.pool.connection() as conn:
            return conn.execute(
                """SELECT r.id AS run_id, r.task, r.status, r.created_at, r.updated_at,
                          coalesce(sum(u.cost_usd), 0) AS cost_usd
                   FROM runs r LEFT JOIN usage_events u ON u.run_id = r.id
                   WHERE r.user_id = %s AND (%s::text IS NULL OR r.task ILIKE %s)
                   GROUP BY r.id
                   ORDER BY r.created_at DESC
                   LIMIT %s""",
                (user_id, pattern, pattern, limit),
            ).fetchall()

    def set_status(self, run_id: UUID, status: str) -> None:
        # Only an active run changes: a Stop that came first is never overwritten.
        with self.pool.connection() as conn:
            conn.execute(
                """UPDATE runs SET status = %s, updated_at = now()
                   WHERE id = %s AND status = 'active'""",
                (status, run_id),
            )

    def stop(self, run_id: UUID, user_id: UUID) -> None:
        """Works without the lease, so Stop is never blocked by a running step."""
        with self.pool.connection() as conn:
            conn.execute(
                """UPDATE runs SET status = 'stopped', updated_at = now()
                   WHERE id = %s AND user_id = %s AND status = 'active'""",
                (run_id, user_id),
            )

    # ---------- lease: only one request may work on a run at a time ----------

    def take_lease(self, run_id: UUID) -> str | None:
        token = uuid4()
        with self.pool.connection() as conn:
            row = conn.execute(
                """UPDATE runs SET lease_token = %s,
                          lease_until = now() + make_interval(secs => %s)
                   WHERE id = %s AND (lease_until IS NULL OR lease_until < now())
                   RETURNING id""",
                (token, self.lease_seconds, run_id),
            ).fetchone()
        return str(token) if row else None

    def before_model_call(self, run_id: str, lease: str) -> None:
        """Renews the lease. Fails if the run was stopped or someone else took it over."""
        with self.pool.connection() as conn:
            row = conn.execute(
                """UPDATE runs SET lease_until = now() + make_interval(secs => %s)
                   WHERE id = %s AND lease_token = %s RETURNING status""",
                (self.lease_seconds, run_id, lease),
            ).fetchone()
        if row is None:
            raise LeaseLost
        if row["status"] == "stopped":
            raise RunStopped

    def release_lease(self, run_id: UUID, lease: str) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """UPDATE runs SET lease_token = NULL, lease_until = NULL
                   WHERE id = %s AND lease_token = %s""",
                (run_id, lease),
            )

    # ---------- usage ----------

    def spent(self, run_id: str) -> Decimal:
        with self.pool.connection() as conn:
            row = conn.execute(
                "SELECT coalesce(sum(cost_usd), 0) AS total FROM usage_events WHERE run_id = %s",
                (run_id,),
            ).fetchone()
        return row["total"]

    def record_usage(self, run_id: str, **usage: Any) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """INSERT INTO usage_events (id, run_id, step, model, input_tokens, output_tokens,
                     cache_write_tokens, cache_read_tokens, cost_usd, latency_ms)
                   VALUES (%(id)s, %(run_id)s, %(step)s, %(model)s, %(input_tokens)s,
                     %(output_tokens)s, %(cache_write_tokens)s, %(cache_read_tokens)s,
                     %(cost_usd)s, %(latency_ms)s)""",
                {"id": uuid4(), "run_id": run_id, **usage},
            )


if __name__ == "__main__":
    from app.config import get_settings

    database_url = get_settings().database_url
    if database_url is None:
        sys.exit("Set DATABASE_URL in backend/.env first.")
    migrate(database_url.get_secret_value())
    print("Database is ready.")
