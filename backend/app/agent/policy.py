"""Decides in plain code, not by the model, what happens to an action.

    refuse: never done, whatever anyone says (secret fields, card numbers, non-web URLs)
    ask:    done only after the user approves this exact action
    allow:  done right away

The allowlist holds exact host names. Approving a new website adds it for the rest of the run.
"""

import re
from collections.abc import Collection
from typing import Literal, NamedTuple
from urllib.parse import urlsplit

from app.agent.detect import is_search_box, is_secret_field, looks_like_card_number
from app.agent.models import Click, Element, Navigate, Snapshot, Type
from app.basic_agent.tools import ToolInput

# No word boundaries on purpose: asking once too often is better than once too few.
RISKY_WORDS = re.compile(
    r"buy|pay|purchase|order|check\s*out|subscri|send|delete|remove|post|publish|confirm|submit",
    re.IGNORECASE,
)
NEVER_TYPED = "BrowseAgent never types passwords, card data or one-time codes."


class Verdict(NamedTuple):
    kind: Literal["allow", "ask", "refuse"]
    reason: str = ""
    opens: str | None = None  # a website that is not on the allowlist yet


def host_of(url: str | None) -> str | None:
    try:
        parts = urlsplit(url or "")
        return parts.hostname if parts.scheme in ("http", "https") else None
    except ValueError:
        return None


def check_action(action: ToolInput, snapshot: Snapshot | None, allowed: Collection[str]) -> Verdict:
    if isinstance(action, Navigate):
        host = host_of(action.url)
        if host is None:
            return Verdict("refuse", "Only full http:// or https:// URLs can be opened.")
        if host not in allowed:
            return Verdict("ask", f"Open {host}, which is not on your allowlist", action.url)
        return Verdict("allow")

    if not isinstance(action, Click | Type):
        return Verdict("allow")  # scroll and read_page change nothing

    element = find_element(snapshot, action.element_id)
    if snapshot is None or element is None:
        return Verdict("refuse", f"There is no element [{action.element_id}] on this page.")
    if isinstance(action, Type):
        if is_secret_field(element) or looks_like_card_number(action.text):
            return Verdict("refuse", NEVER_TYPED)
    # The page may have moved to another site, for example after a redirect.
    here = host_of(snapshot.url)
    if here not in allowed:
        return Verdict("ask", f"Act on {here}, which is not on your allowlist", snapshot.url)

    if isinstance(action, Type):
        if is_search_box(element):
            return Verdict("allow")
        return Verdict("ask", f'Type text into "{element.name}"')

    link_host = host_of(element.href)
    opens = element.href if link_host not in (None, *allowed) else None
    if element.submits_form:
        return Verdict("ask", f'Submit a form by clicking "{element.name}"', opens)
    if RISKY_WORDS.search(element.name):
        return Verdict("ask", f'Click "{element.name}"', opens)
    if opens:
        return Verdict(
            "ask", f"Follow a link to {link_host}, which is not on your allowlist", opens
        )
    return Verdict("allow")


def find_element(snapshot: Snapshot | None, element_id: int) -> Element | None:
    elements = snapshot.elements if snapshot else []
    return next((element for element in elements if element.id == element_id), None)
