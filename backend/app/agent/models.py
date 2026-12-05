"""Everything that crosses a boundary: extension <-> backend, and model -> tools."""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.basic_agent.tools import Finish, SaveNote, ToolInput


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def remove_nul(cls, data: object) -> object:
        # Postgres cannot store the NUL character, and any web page may contain one.
        if not isinstance(data, dict):
            return data
        return {k: v.replace("\x00", "") if isinstance(v, str) else v for k, v in data.items()}


# ---------- what the extension sends ----------


class Element(Strict):
    id: int = Field(ge=0)
    role: str = Field(max_length=40)
    name: str = Field(max_length=200)
    type: str | None = Field(default=None, max_length=40)  # input type, e.g. "password"
    href: str | None = Field(default=None, max_length=2000)
    submits_form: bool = False
    autocomplete: str | None = Field(default=None, max_length=200)  # e.g. "cc-number"
    search: bool = False  # inside a search area of the page (role=search)


class Snapshot(Strict):
    url: str = Field(max_length=4000)
    title: str = Field(max_length=500)
    text: str = Field(max_length=20000)
    elements: list[Element] = Field(max_length=300)

    @model_validator(mode="after")
    def ids_are_unique(self) -> "Snapshot":
        ids = [element.id for element in self.elements]
        if len(ids) != len(set(ids)):
            raise ValueError("element ids must be unique")
        return self


class Observation(Strict):
    # Must equal the action_id we are waiting for, so a repeated request is never applied twice.
    action_id: str = Field(max_length=200)
    ok: bool = True
    error: str | None = Field(default=None, max_length=1000)
    snapshot: Snapshot | None = None

    @model_validator(mode="after")
    def success_has_snapshot(self) -> "Observation":
        if self.ok and self.snapshot is None:
            raise ValueError("a successful observation needs a snapshot")
        return self


Host = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9.:-]+$", max_length=253)]


class CreateRun(Strict):
    task: str = Field(min_length=1, max_length=4000)
    start_url: HttpUrl | None = None
    # The user's allowlist: the agent acts freely only on these exact hosts.
    allowed_hosts: list[Host] = Field(default_factory=list, max_length=500)
    # The user's limits from the extension settings. The server lowers them to its own maximum.
    max_steps: int | None = Field(default=None, ge=1, le=1000)
    max_cost_usd: Decimal | None = Field(default=None, gt=0, le=1000, decimal_places=2)

    @field_validator("allowed_hosts")
    @classmethod
    def lower_case(cls, hosts: list[str]) -> list[str]:
        return sorted({host.lower() for host in hosts})


class StepRequest(Strict):
    observation: Observation


class ApprovalRequest(Strict):
    action_id: str = Field(max_length=200)  # approves this exact action, not "whatever is next"
    approved: bool
    note: str | None = Field(default=None, max_length=1000)


# ---------- what the extension gets back ----------


class Next(BaseModel):
    """What the extension must do now."""

    # observe = send the first snapshot; retry = send the last request again (the model was
    # unreachable or the server stopped); the other three are in the spec.
    type: Literal["observe", "action", "approval_required", "final", "retry"]
    action_id: str | None = None
    action: dict[str, Any] | None = None
    reason: str | None = None
    target: str | None = None  # name of the element the action touches
    opens: str | None = None  # URL of another website this action would open
    start_url: str | None = None
    status: str | None = None
    summary: str | None = None
    table: dict[str, Any] | None = None


class RunCreated(BaseModel):
    run_id: UUID
    next: Next


class RunView(BaseModel):
    run_id: UUID
    task: str
    status: str
    busy: bool  # a request is being worked on right now; ask again in a moment
    cost_usd: str
    steps_used: int
    max_steps: int
    max_cost_usd: str
    notes: list[str]
    events: list[dict[str, Any]]
    next: Next


class RunSummary(BaseModel):
    """One line of the run history."""

    run_id: UUID
    task: str
    status: str  # active, finished, stopped, max_steps, ...
    cost_usd: str
    created_at: datetime
    updated_at: datetime


# ---------- tools the model can call ----------


class Navigate(ToolInput):
    """Open a URL in the current tab."""

    url: str = Field(description="Full URL starting with http:// or https://")


class Click(ToolInput):
    """Click an element from the latest page snapshot."""

    element_id: int


class Type(ToolInput):
    """Replace the content of an input from the latest page snapshot with text."""

    element_id: int
    text: str


class Scroll(ToolInput):
    """Scroll the page by about one screen."""

    direction: Literal["up", "down"]


class ReadPage(ToolInput):
    """Read the current page: its text and its numbered interactive elements."""


class Extract(ToolInput):
    """Copy data from the current page into a table. Describe the columns you want, for
    example "plan name, monthly price in USD". Returns the rows found on this page only.
    Check them before you use them in finish."""

    schema_description: str = Field(min_length=1, max_length=1000)


BROWSER_TOOLS: dict[str, type[ToolInput]] = {
    "navigate": Navigate,
    "click": Click,
    "type": Type,
    "scroll": Scroll,
    "read_page": ReadPage,
}
TOOLS: dict[str, type[ToolInput]] = {
    **BROWSER_TOOLS,
    "extract": Extract,
    "save_note": SaveNote,
    "finish": Finish,
}
