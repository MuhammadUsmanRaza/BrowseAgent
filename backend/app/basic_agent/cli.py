"""Run with: uv run python -m app.basic_agent.cli "your research task" """

import argparse
import sys
from pathlib import Path

import anthropic
from pydantic import ValidationError

from app.basic_agent.fetch import PageFetcher
from app.basic_agent.log import RunLog
from app.basic_agent.loop import run_agent
from app.basic_agent.settings import AgentSettings
from app.basic_agent.tools import ToolRunner

RUNS_FOLDER = Path(__file__).resolve().parents[2] / "runs"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BrowseAgent plain research loop")
    parser.add_argument("task")
    parser.add_argument("--max-steps", type=int, help="overrides AGENT_MAX_STEPS")
    args = parser.parse_args(argv)
    # Web pages contain characters that the default Windows console encoding cannot print.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        overrides = {} if args.max_steps is None else {"agent_max_steps": args.max_steps}
        settings = AgentSettings(**overrides)
    except ValidationError as exc:
        # Only names and messages are printed, never the values (one of them is the API key).
        for error in exc.errors():
            name = ".".join(map(str, error["loc"])).upper() or "SETTINGS"
            print(f"Configuration problem: {name}: {error['msg']}", file=sys.stderr)
        print("Set it in backend/.env (see .env.example).", file=sys.stderr)
        return 2

    client = anthropic.Anthropic(api_key=settings.anthropic_api_key.get_secret_value(), timeout=120)
    log = RunLog(RUNS_FOLDER)
    tools = ToolRunner(PageFetcher(settings.agent_max_page_chars))
    try:
        result = run_agent(args.task, client, settings, tools, log)
    except KeyboardInterrupt:
        log({"event": "end", "status": "cancelled", "message": "Stopped by you.", "cost_usd": "?"})
        return 130

    if result.final and result.final.table:
        table = result.final.table
        print("\n" + "\n".join(" | ".join(row) for row in [table.columns, *table.rows]))
    for number, note in enumerate(result.notes, start=1):
        print(f"Note {number}: {note}")
    print(f"\n{result.steps} steps. Full log: {log.path}")
    return 0 if result.status == "finished" else 1


if __name__ == "__main__":
    sys.exit(main())
