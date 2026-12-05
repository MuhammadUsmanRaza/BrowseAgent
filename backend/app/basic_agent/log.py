"""Writes every step twice: full detail to a JSONL file, a readable version to the screen."""

import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

PREVIEW = 600
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _preview(text: str) -> str:
    # Page text is untrusted: control codes could rewrite what the terminal shows.
    text = CONTROL_CHARS.sub("", text)
    if len(text) > PREVIEW:
        text = text[:PREVIEW] + f" ... [{len(text) - PREVIEW} more characters in the log file]"
    return text.replace("\n", "\n    ")


class RunLog:
    def __init__(self, folder: Path):
        folder.mkdir(parents=True, exist_ok=True)
        self.path = folder / f"{datetime.now(UTC):%Y%m%dT%H%M%S_%f}.jsonl"

    def __call__(self, event: dict[str, Any]) -> None:
        line = {"time": datetime.now(UTC).isoformat(), **event}
        # Opened per event, so the log is complete up to the last step even after a crash.
        with self.path.open("a", encoding="utf-8") as file:
            file.write(json.dumps(line, ensure_ascii=False) + "\n")
        self._show(event)

    def _show(self, event: dict[str, Any]) -> None:
        match event["event"]:
            case "start":
                print(f"TASK   {_preview(event['task'])}\nMODEL  {event['model']}")
            case "model":
                print(f"\n=== STEP {event['step']}  ${event['cost_usd']}  {event['seconds']}s ===")
                if event["thinking"]:
                    print(f"THINK  {_preview(event['thinking'])}")
                if event["text"]:
                    print(f"SAYS   {_preview(event['text'])}")
                for call in event["calls"]:
                    args = json.dumps(call["input"], ensure_ascii=False)
                    print(f"ACTION {call['tool']} {_preview(args)}")
            case "tool":
                print(f"{'ERROR ' if event['error'] else 'RESULT'} {_preview(event['out'])}")
            case "end":
                print(f"\n=== END: {event['status']}  total ${event['cost_usd']} ===")
                print(_preview(event["message"]))
