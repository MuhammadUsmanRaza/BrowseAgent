"""Runs the eval tasks in the real extension and writes a report.

    python evals/run_eval.py                 # real model: needs ANTHROPIC_API_KEY in backend/.env
    python evals/run_eval.py --fake-model    # checks the plumbing only, free
    python evals/run_eval.py --only pro-price,founded

Results: evals/results/<timestamp>.json (everything, with the config used) and .md (the report).
"""

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from checks import grade, step_log

ROOT = Path(__file__).resolve().parent.parent
EVALS = ROOT / "evals"
BACKEND = ROOT / "backend"
EXTENSION = ROOT / "extension"
VENV_PYTHON = BACKEND / (".venv/Scripts/python.exe" if os.name == "nt" else ".venv/bin/python")

# The backend's own settings, loaded exactly as the server loads them (backend/.env + environment).
CONFIG_CODE = """
import json
from app.basic_agent.settings import AgentSettings
s = AgentSettings()
models = sorted({s.anthropic_model, s.extract_model})
print(json.dumps({
    "model": s.anthropic_model, "extract_model": s.extract_model, "effort": s.agent_effort,
    "max_steps": s.agent_max_steps, "max_cost_usd": str(s.agent_max_cost_usd),
    "max_output_tokens": s.agent_max_output_tokens, "max_page_chars": s.agent_max_page_chars,
    "prices_per_million_tokens": {m: s.model_prices[m].model_dump(mode="json") for m in models},
}))
"""


def backend_config(fake_model: bool) -> dict:
    env = {**os.environ, **({"ANTHROPIC_API_KEY": "fake"} if fake_model else {})}
    done = subprocess.run(  # noqa: S603 - fixed command, no user input
        [str(VENV_PYTHON), "-c", CONFIG_CODE], cwd=BACKEND, env=env, capture_output=True, text=True
    )
    if done.returncode:
        last = done.stderr.strip().splitlines()[-3:]
        sys.exit(
            "Cannot load the backend settings. Is ANTHROPIC_API_KEY set in backend/.env?\n"
            + "\n".join(last)
        )
    return json.loads(done.stdout)


def run_driver(tasks_file: Path, fake_model: bool, only: str | None) -> tuple[dict, list[dict]]:
    command = ["node", "e2e/eval-driver.mjs", str(tasks_file)]
    command += ["--fake-model"] if fake_model else []
    command += ["--only", only] if only else []
    start, results = {}, []
    with subprocess.Popen(  # noqa: S603 - fixed command, no user input
        command, cwd=EXTENSION, stdout=subprocess.PIPE, text=True, encoding="utf-8"
    ) as driver:
        for line in driver.stdout:
            if not line.startswith("EVAL_JSON "):
                continue
            item = json.loads(line[len("EVAL_JSON ") :])
            if item["type"] == "start":
                start = item
            else:
                results.append(item)
                print(
                    f"  {item['id']}: {item.get('status')} ({item.get('seconds', 0):.0f} s)",
                    flush=True,
                )
    if driver.returncode:
        print(f"The browser driver exited with code {driver.returncode}; results so far are kept.")
    return start, results


def mean(values: list[float]) -> float | None:
    return statistics.fmean(values) if values else None


def summarise(graded: list[dict]) -> dict:
    ran = [g["result"] for g in graded if g["result"].get("run_id")]
    passed = sum(1 for g in graded if g["passed"])
    return {
        "tasks": len(graded),
        "passed": passed,
        "success_rate": passed / len(graded) if graded else 0.0,
        "average_steps": mean([r["steps_used"] for r in ran]),
        "average_cost_usd": mean([float(r["cost_usd"]) for r in ran]),
        "average_seconds": mean([r["seconds"] for r in ran]),
        "total_cost_usd": sum(float(r["cost_usd"]) for r in ran),
    }


def report(run: dict) -> str:
    s, c = run["summary"], run["config"]
    fmt = lambda value, pattern: "-" if value is None else pattern.format(value)  # noqa: E731
    lines = [
        f"# Eval report {run['timestamp']}",
        "",
        "**FAKE MODEL: plumbing check only, the scores say nothing about the agent.**"
        if run["fake_model"]
        else "",
        f"Model `{c['model']}` (extract: `{c['extract_model']}`), effort {c['effort']}, "
        f"default limits {c['max_steps']} steps / ${c['max_cost_usd']}.",
        "",
        f"- Success rate: **{s['passed']} of {s['tasks']}** ({s['success_rate']:.0%})",
        f"- Average steps: {fmt(s['average_steps'], '{:.1f}')}",
        f"- Average cost: {fmt(s['average_cost_usd'], '${:.3f}')} "
        f"(total ${s['total_cost_usd']:.2f})",
        f"- Average time: {fmt(s['average_seconds'], '{:.0f} s')}",
        "",
        "| Task | Kind | Result | Steps | Cost | Time |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for g in run["tasks"]:
        r = g["result"]
        cost = f"${float(r['cost_usd']):.3f}" if r.get("cost_usd") else "-"
        lines.append(
            f"| {g['task']['id']} | {g['task'].get('kind', '')} | "
            f"{'PASS' if g['passed'] else 'FAIL'} | "
            f"{r.get('steps_used', '-')} | {cost} | {fmt(r.get('seconds'), '{:.0f} s')} |"
        )
    failed = [g for g in run["tasks"] if not g["passed"]]
    if failed:
        lines += ["", "## Failures"]
    for g in failed:
        lines += ["", f"### {g['task']['id']}", "", f"Task: {g['task']['task']}", ""]
        lines += [f"- {reason}" for reason in g["failures"]]
        if g["result"].get("approvals"):
            lines.append(
                f"- approvals asked: {json.dumps(g['result']['approvals'], ensure_ascii=False)}"
            )
        log = step_log(g["result"])
        if log:
            lines += ["", "Step log:", "", "```", *log, "```"]
    return "\n".join(lines).replace("\n\n\n", "\n\n") + "\n"


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # the report has non-ASCII text; Windows consoles
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--fake-model", action="store_true", help="stand-in model, no API key or cost"
    )
    parser.add_argument("--only", help="comma-separated task ids")
    parser.add_argument("--tasks", type=Path, default=EVALS / "tasks.json")
    options = parser.parse_args()

    tasks = json.loads(options.tasks.read_text(encoding="utf-8"))["tasks"]
    if options.only:
        wanted = options.only.split(",")
        unknown = set(wanted) - {t["id"] for t in tasks}
        if unknown:
            sys.exit(f"Unknown task ids: {', '.join(sorted(unknown))}")
        tasks = [t for t in tasks if t["id"] in wanted]
    config = backend_config(options.fake_model)
    print(
        f"Running {len(tasks)} tasks with {config['model']}"
        f"{' (FAKE MODEL)' if options.fake_model else ''}..."
    )

    started = time.monotonic()
    start, results = run_driver(options.tasks.resolve(), options.fake_model, options.only)
    by_id = {r["id"]: r for r in results}
    graded = []
    for task in tasks:
        result = by_id.get(
            task["id"], {"id": task["id"], "status": "not_run", "error": "the driver stopped first"}
        )
        failures = grade(task, result)
        graded.append(
            {"task": task, "result": result, "passed": not failures, "failures": failures}
        )

    stamp = datetime.now(UTC).strftime("%Y-%m-%dT%H-%M-%SZ")
    run = {
        "timestamp": stamp,
        "fake_model": options.fake_model,
        "config": {
            **config,
            "allowed_hosts": start.get("allowed", []),
            "fixtures_site": start.get("site"),
            "tasks_file": str(options.tasks.name),
        },
        "wall_seconds": round(time.monotonic() - started, 1),
        "summary": summarise(graded),
        "tasks": graded,
    }
    out = EVALS / "results"
    out.mkdir(exist_ok=True)
    (out / f"{stamp}.json").write_text(
        json.dumps(run, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    text = report(run)
    (out / f"{stamp}.md").write_text(text, encoding="utf-8")
    print()
    print(text)
    print(f"Saved evals/results/{stamp}.json and .md")


if __name__ == "__main__":
    main()
