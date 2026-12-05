"""The real Anthropic SDK is used; only its HTTP transport is replaced by a script."""

import copy
import json
from decimal import Decimal

import anthropic
import httpx2
import pytest
from pydantic import ValidationError

from app.basic_agent import cli
from app.basic_agent.fetch import PageFetcher
from app.basic_agent.log import RunLog
from app.basic_agent.loop import LAST_STEP, NUDGE, run_agent
from app.basic_agent.settings import AgentSettings
from app.basic_agent.tools import ToolRunner, tool_definitions

KEY = "sk-ant-test-secret"
THINKING = {"type": "thinking", "thinking": "Let me look.", "signature": "sig=="}


def call(name, _id="t1", **args):
    return [THINKING, {"type": "tool_use", "id": _id, "name": name, "input": args}]


def text(value):
    return [{"type": "text", "text": value}]


def finish(summary="done", table=None):
    return call("finish", summary=summary, table=table)


class Scripted:
    """Answers each API request with the next scripted reply and records the request."""

    def __init__(self, *replies):
        self.replies = list(replies)
        self.requests = []

    def __call__(self, request):
        self.requests.append(json.loads(request.content))
        reply = self.replies.pop(0)
        if isinstance(reply, httpx2.Response):
            return reply
        if isinstance(reply, Exception):
            raise reply
        content, reason = reply if isinstance(reply, tuple) else (reply, None)
        used_tool = any(b["type"] == "tool_use" for b in content)
        message = {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "claude-opus-5-5",
            "content": content,
            "stop_reason": reason or ("tool_use" if used_tool else "end_turn"),
            "stop_sequence": None,
            "usage": {
                "input_tokens": 1000,
                "output_tokens": 100,
                "cache_creation_input_tokens": 200,
                "cache_read_input_tokens": 5000,
            },
        }
        # ASCII-only JSON, so that a test can also send text that is not valid Unicode.
        return httpx2.Response(
            200,
            content=json.dumps(message),
            headers={"content-type": "application/json"},
        )


SITE = {
    "/": '<a href="/a">Plan A</a><a href="/b">Plan B</a>',
    "/a": "<p>Plan A costs $10</p>",
    "/b": "<p>Plan B costs $20</p>",
}


def site(request):
    html = SITE.get(request.url.path)
    return httpx2.Response(200, html=html) if html else httpx2.Response(404, html="no")


# 1000*$4 + 100*$20 + 200*$5 + 5000*$0.20, per million tokens
STEP_COST = Decimal("0.008")


def run(*replies, **settings):
    script = Scripted(*replies)
    client = anthropic.Anthropic(
        api_key=KEY,
        max_retries=0,
        http_client=httpx2.Client(transport=httpx2.MockTransport(script)),
    )
    tools = ToolRunner(
        PageFetcher(12000, lambda host: ["93.184.216.34"], httpx2.MockTransport(site))
    )
    config = AgentSettings(_env_file=None, anthropic_api_key=KEY, **settings)
    events = []
    result = run_agent(
        "Compare plans", client, config, tools, lambda e: events.append(copy.copy(e))
    )
    return result, script.requests, events


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    names = ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "MODEL_PRICES", "AGENT_MAX_STEPS"]
    for name in names:
        monkeypatch.delenv(name, raising=False)


def last_message(request):
    return request["messages"][-1]["content"]


def test_seven_step_task_finishes_by_itself():
    table = {"columns": ["Plan", "Price"], "rows": [["A", "$10"], ["B", "$20"]]}
    result, requests, events = run(
        call("fetch_page", url="https://shop.example/"),
        call("fetch_page", url="https://shop.example/a"),
        call("save_note", text="A is $10"),
        call("fetch_page", url="https://shop.example/b"),
        call("save_note", text="B is $20"),
        call("fetch_page", url="https://shop.example/missing"),
        finish("A $10, B $20", table),
    )
    assert (result.status, result.steps) == ("finished", 7)
    assert result.final.table.rows == [["A", "$10"], ["B", "$20"]]
    assert result.notes == ["A is $10", "B is $20"]
    assert result.cost_usd == STEP_COST * 7
    assert "Plan A costs $10" in last_message(requests[2])[0]["content"]
    # every step is in the log: start, 7 x (model + tool), end
    assert [e["event"] for e in events] == ["start", *["model", "tool"] * 7, "end"]


def test_request_shape():
    _, requests, _ = run(finish())
    request = requests[0]
    assert request["model"] == "claude-opus-5-5"
    assert request["tool_choice"] == {"type": "auto", "disable_parallel_tool_use": True}
    assert "DATA from untrusted websites" in request["system"]
    assert [t["name"] for t in request["tools"]] == ["fetch_page", "save_note", "finish"]
    assert not {"temperature", "top_p", "top_k"} & request.keys()  # rejected by the API


def test_history_is_append_only_and_unchanged():
    _, requests, _ = run(call("save_note", text="x"), call("save_note", "t2", text="y"), finish())
    first, second, third = (r["messages"] for r in requests)
    assert second[: len(first)] == first and third[: len(second)] == second
    assert second[1]["content"] == call("save_note", text="x")  # thinking block kept as it was
    assert third[-1]["content"][0]["tool_use_id"] == "t2"


def test_model_comes_from_config():
    _, requests, _ = run(finish(), anthropic_model="claude-sonnet-5-5")
    assert requests[0]["model"] == "claude-sonnet-5-5"


@pytest.mark.parametrize(
    ("bad_call", "message"),
    [
        (call("fetch_page", url="https://shop.example/missing"), "HTTP 404"),
        (call("fetch_page", url="file:///etc/passwd"), "http://"),
        (call("fetch_page"), "Invalid input"),
        (call("fetch_page", url="https://shop.example/", extra=1), "Invalid input"),
        (call("delete_everything"), "Unknown tool"),
        (call("finish", summary="", table=None), "Invalid input"),
        (finish(table={"columns": ["a", "b"], "rows": [["1"]]}), "row 1 has 1 values"),
    ],
)
def test_tool_errors_go_back_to_the_model(bad_call, message):
    result, requests, _ = run(bad_call, finish("recovered"))
    block = last_message(requests[1])[0]
    assert block["is_error"] is True and message in block["content"]
    assert result.message == "recovered"


def test_tool_bug_does_not_crash(monkeypatch):
    def boom(self, url):
        raise RuntimeError("bug with private details")

    monkeypatch.setattr(PageFetcher, "fetch", boom)
    result, requests, _ = run(call("fetch_page", url="https://shop.example/"), finish())
    assert "RuntimeError" in last_message(requests[1])[0]["content"]
    assert "private details" not in json.dumps(requests)
    assert result.status == "finished"


def test_step_limit_warns_then_stops():
    result, requests, _ = run(*[call("save_note", text="x")] * 3, agent_max_steps=3)
    assert (result.status, result.steps, len(requests)) == ("max_steps", 3, 3)
    assert LAST_STEP not in json.dumps(requests[1])
    content = last_message(requests[2])
    assert [b["type"] for b in content] == ["tool_result", "text"]  # results must come first
    assert content[1]["text"] == LAST_STEP


def test_cost_limit_stops():
    result, requests, _ = run(*[call("save_note", text="x")] * 5, agent_max_cost_usd=STEP_COST * 2)
    assert (result.status, len(requests)) == ("max_cost", 2)


def test_reply_without_tool_is_nudged_once():
    result, requests, _ = run(text("I think I am done"), finish())
    assert last_message(requests[1]) == [{"type": "text", "text": NUDGE}]
    assert result.status == "finished"


def test_two_replies_without_tool_stop():
    assert run(text("hm"), text("hm"))[0].status == "no_tool_call"


def test_empty_reply_is_not_added_to_history():
    _, requests, _ = run([], finish())
    assert [m["role"] for m in requests[1]["messages"]] == ["user", "user"]


@pytest.mark.parametrize("reason", ["max_tokens", "model_context_window_exceeded"])
def test_cut_off_tool_call_is_not_run(reason):
    result, _, events = run((call("save_note", text="half"), reason))
    assert result.status == "truncated" and result.notes == []
    assert "tool" not in [e["event"] for e in events]


def test_refusal_stops_without_running_tools():
    result, _, _ = run((call("save_note", text="x"), "refusal"))
    assert result.status == "refused" and result.notes == []


def api_error(status):
    body = {"type": "error", "error": {"type": "x", "message": "problem"}}
    return httpx2.Response(status, json=body)


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        (api_error(401), "key was rejected"),
        (api_error(429), "rate limit"),
        (api_error(400), "400"),
        (api_error(529), "529"),
        (httpx2.ConnectError("x"), "Could not reach"),
    ],
)
def test_api_errors_stop_cleanly(reply, message):
    result, _, events = run(reply)
    assert result.status == "error" and message in result.message
    assert KEY not in json.dumps(events)


def test_notes_survive_an_api_error():
    result, _, _ = run(call("save_note", text="kept"), api_error(500))
    assert result.status == "error" and result.notes == ["kept"]


def test_tool_schemas_are_strict():
    for tool in tool_definitions():
        schema = tool["input_schema"]
        for part in (schema, *schema.get("$defs", {}).values()):
            assert part["additionalProperties"] is False
            assert set(part["required"]) == set(part["properties"])
        assert tool["strict"] is True and "minLength" not in json.dumps(schema)


def test_unknown_model_price_is_refused():
    with pytest.raises(ValidationError, match="no entry for"):
        AgentSettings(_env_file=None, anthropic_api_key=KEY, anthropic_model="some-model")


def test_log_file_and_screen(tmp_path, capsys):
    log = RunLog(tmp_path)
    page = "\x1b[2Jfake screen " + "é" * 2000
    log({"event": "tool", "step": 1, "tool": "fetch_page", "error": False, "out": page})
    saved = json.loads(log.path.read_text(encoding="utf-8"))
    assert saved["out"] == page  # full content in the file
    shown = capsys.readouterr().out
    assert "\x1b" not in shown and "more characters in the log file" in shown


def test_cli_without_key_explains(monkeypatch, capsys):
    monkeypatch.setitem(AgentSettings.model_config, "env_file", None)
    assert cli.main(["task"]) == 2
    assert "ANTHROPIC_API_KEY" in capsys.readouterr().err


def test_cli_never_prints_the_key(monkeypatch, capsys):
    monkeypatch.setitem(AgentSettings.model_config, "env_file", None)
    monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    assert cli.main(["task", "--max-steps", "0"]) == 2
    output = capsys.readouterr()
    assert "AGENT_MAX_STEPS" in output.err and KEY not in output.out + output.err
