"""Milestone 5: extract(), per-run limits and run history. Fake model, real everything else."""

import json
import threading
import uuid
from decimal import Decimal

import httpx2
import pytest
from pydantic import ValidationError

from app.agent.graph import EXTRACT_PROMPT, MAX_EXTRACTED_ROWS
from app.basic_agent.settings import AgentSettings
from tests.test_loop import STEP_COST, call, finish, text
from tests.test_runs import HOME, READ, Browser, last, world  # noqa: F401 - a fixture

PLANS = {"columns": ["Plan", "Monthly price"], "rows": [["Starter", "$9"], ["Pro", "$29"]]}
EXTRACT = call("extract", "e1", schema_description="plan name, monthly price")


def extracted(browser):
    return [e for e in browser.view()["events"] if e["type"] == "extracted"]


# ---------- extract ----------


def test_extract_returns_rows_to_the_model(world):
    browser, script = world(READ, EXTRACT, text(json.dumps(PLANS)), finish("done", PLANS))
    browser.start()
    assert browser.step()["type"] == "final"

    request = script.requests[2]  # the extraction call
    assert request["system"] == EXTRACT_PROMPT
    assert request["output_config"]["effort"] == "low"
    assert request["output_config"]["format"]["type"] == "json_schema"
    assert "tools" not in request and request["model"] == "claude-opus-5-5"
    asked = request["messages"][0]["content"]
    assert (
        asked.startswith('Columns wanted: "plan name, monthly price"') and "PAGE SNAPSHOT" in asked
    )

    result = script.requests[3]["messages"][-1]["content"][0]
    assert result["is_error"] is False and '"$29"' in result["content"]
    assert extracted(browser) == [
        {"type": "extracted", "step": 2, "url": HOME["url"], "table": PLANS}
    ]
    view = browser.view()
    assert Decimal(view["cost_usd"]) == STEP_COST * 4  # the extraction is paid for too


def test_extract_model_comes_from_settings(world):
    browser, script = world(
        READ, EXTRACT, text(json.dumps(PLANS)), finish(),
        anthropic_extract_model="claude-sonnet-5-5",
    )  # fmt: skip
    browser.start()
    browser.step()
    assert script.requests[2]["model"] == "claude-sonnet-5-5"
    assert script.requests[3]["model"] == "claude-opus-5-5"
    # Sonnet's price: 1000*2 + 100*10 + 200*2.50 + 5000*0.10 per million tokens.
    assert Decimal(browser.view()["cost_usd"]) == STEP_COST * 3 + Decimal("0.004")


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        (text('{"columns": ["a", "b"], "rows": [["only one"]]}'), "row 1 has 1 values"),
        (text("not json"), "unusable data"),
        ([], "unusable data"),
        ((text("{}"), "max_tokens"), "stopped early (max_tokens)"),
        ((text(""), "refusal"), "stopped early (refusal)"),
    ],
)
def test_bad_extraction_is_reported_to_the_model(world, reply, message):
    browser, script = world(READ, EXTRACT, reply, finish())
    browser.start()
    assert browser.step()["type"] == "final"
    result = last(script)[0]
    assert result["is_error"] is True and message in result["content"]
    assert extracted(browser) == []


def test_extraction_outage_keeps_the_run(world):
    outage = httpx2.Response(529, json={"type": "error", "error": {"type": "overloaded_error"}})
    browser, script = world(READ, EXTRACT, outage, text(json.dumps(PLANS)), finish())
    browser.start()
    response = browser.raw_step()
    assert (response.status_code, response.json()["code"]) == (503, "retry")
    assert browser.view()["next"]["type"] == "retry"
    assert browser.step()["type"] == "final"  # tried again, the model is not asked twice
    assert len(extracted(browser)) == 1 and len(script.requests) == 5


def test_extraction_respects_the_cost_limit(world):
    browser, script = world(READ, EXTRACT, agent_max_cost_usd=STEP_COST * 2)
    browser.start()
    assert browser.step()["status"] == "max_cost"
    assert len(script.requests) == 2  # the extraction call was never made


def test_huge_extraction_is_cut(world):
    rows = [[str(i)] for i in range(MAX_EXTRACTED_ROWS + 5)]
    browser, script = world(
        READ, EXTRACT, text(json.dumps({"columns": ["n"], "rows": rows})), finish()
    )
    browser.start()
    browser.step()
    assert len(extracted(browser)[0]["table"]["rows"]) == MAX_EXTRACTED_ROWS
    assert f"only the first {MAX_EXTRACTED_ROWS}" in last(script)[0]["content"]


def test_extract_is_offered_to_the_model(world):
    browser, script = world(READ, finish())
    browser.start()
    browser.step()
    tools = {tool["name"]: tool for tool in script.requests[0]["tools"]}
    assert tools["extract"]["input_schema"]["required"] == ["schema_description"]


# ---------- limits per run ----------


def test_default_limits_are_shown(world):
    browser, _ = world(READ)
    browser.start()
    view = browser.view()
    assert (view["max_steps"], view["max_cost_usd"]) == (15, "0.50")


def test_users_step_limit(world):
    browser, script = world(*[call("save_note", "n", text="x")] * 5)
    browser.start(max_steps=3)
    final = browser.step()
    assert (final["status"], final["summary"]) == ("max_steps", "Stopped: step limit of 3 reached.")
    assert len(script.requests) == 3


def test_users_cost_limit(world):
    browser, script = world(*[call("save_note", "n", text="x")] * 5)
    browser.start(max_cost_usd="0.01")
    assert browser.step()["summary"] == "Stopped: cost limit of $0.01 reached."
    assert len(script.requests) == 2  # 0.008 spent after one call, 0.016 after two


def test_limits_above_the_servers_maximum_are_lowered(world):
    browser, _ = world(READ, agent_max_steps_limit=20, agent_max_cost_limit_usd=Decimal("1"))
    browser.start(max_steps=500, max_cost_usd="99.99")
    view = browser.view()
    assert (view["max_steps"], view["max_cost_usd"]) == (20, "1")


def test_longest_allowed_run_fits_the_recursion_limit(world):
    browser, _ = world(*[call("save_note", "n", text="x")] * 50)
    browser.start(max_steps=50)
    assert browser.step()["status"] == "max_steps"


@pytest.mark.parametrize(
    "body",
    [{"max_steps": 0}, {"max_cost_usd": "0"}, {"max_cost_usd": "-1"}, {"max_cost_usd": "0.001"}],
)
def test_bad_limits_are_rejected(world, body):
    browser, _ = world()
    assert browser.post("/runs", {"task": "t", **body}).status_code == 422


@pytest.mark.parametrize(
    "change",
    [
        {"anthropic_extract_model": "claude-unknown"},
        {"agent_max_steps": 60},
        {"agent_max_cost_usd": Decimal("9")},
    ],
)
def test_inconsistent_settings_are_refused(change):
    with pytest.raises(ValidationError):
        AgentSettings(_env_file=None, anthropic_api_key="k", **change)


# ---------- history ----------


def history(browser, **params):
    response = browser.http.get("/runs", params=params, headers=browser.headers)
    assert response.status_code == 200, response.text
    return response.json()


def test_history_lists_own_runs_newest_first(world, make_token):
    browser, _ = world(READ, finish("first done"), READ)
    browser = Browser(browser.http, make_token(sub=str(uuid.uuid4())))  # a user with no runs yet
    browser.start(task="first")
    first = browser.run_id
    browser.step()
    browser.start(task="second")
    runs = history(browser)
    assert [r["task"] for r in runs] == ["second", "first"]
    assert (runs[1]["run_id"], runs[1]["status"]) == (first, "finished")
    assert Decimal(runs[1]["cost_usd"]) == STEP_COST * 2
    assert runs[1]["created_at"] <= runs[0]["created_at"]
    assert runs[0]["status"] == "active" and Decimal(runs[0]["cost_usd"]) == 0
    assert [r["task"] for r in history(browser, limit=1)] == ["second"]

    stranger = Browser(browser.http, make_token(sub=str(uuid.uuid4())))
    assert history(stranger) == []


def test_stopped_run_shows_as_stopped(world):
    browser, _ = world(READ, call("click", "c1", element_id=2))
    browser.start()
    browser.step()
    browser.http.post(f"/runs/{browser.run_id}/cancel", headers=browser.headers)
    assert history(browser)[0]["status"] == "stopped"


@pytest.mark.parametrize("limit", [0, 201, "x"])
def test_bad_history_limit(world, limit):
    browser, _ = world()
    response = browser.http.get("/runs", params={"limit": limit}, headers=browser.headers)
    assert response.status_code == 422


def test_history_needs_login(client):
    assert client.get("/runs").status_code == 401


def test_reopened_run_continues_where_it_was(world):
    """What the extension does after a browser restart: GET the run, then answer its `next`."""
    browser, _ = world(READ, call("click", "c1", element_id=2), finish("bought"))
    browser.start()
    browser.step()
    reopened = Browser(browser.http, browser.headers["Authorization"].split()[1])
    reopened.run_id = history(browser)[0]["run_id"]
    pending = reopened.view()["next"]
    assert (pending["type"], pending["action_id"]) == ("approval_required", "c1")
    assert reopened.approve("c1", True)["type"] == "action"
    assert reopened.step("c1")["summary"] == "bought"


def test_stop_prevents_the_extraction_call(world):
    from tests.test_runs import cancel, slow_model

    browser, script = world(EXTRACT, text(json.dumps(PLANS)))
    entered, go_on = slow_model(script)
    browser.start()
    thread = threading.Thread(target=browser.raw_step)
    thread.start()
    assert entered.wait(10)
    cancel(browser)
    go_on.set()
    thread.join(20)
    assert len(script.requests) == 1 and extracted(browser) == []
