# Evals

10 fixed tasks in [tasks.json](tasks.json): 7 on the local fixtures site (never change) and 3 on
real public sites (books.toscrape.com, quotes.toscrape.com, en.wikipedia.org). Each run uses the
real extension in Chromium, the real backend with a throwaway local Postgres, and the real model.
Login is a local stand-in for Supabase, so no real account is touched.

## Run

From Git Bash (local Postgres does not start from PowerShell on this machine):

```bash
cd /d/BrowseAgent
python evals/run_eval.py                       # real model: ANTHROPIC_API_KEY in backend/.env
python evals/run_eval.py --only pro-price      # some tasks only
python evals/run_eval.py --fake-model          # plumbing check: free, no key, scores mean nothing
```

Needs `uv sync` in `backend/`, `npm install` in `extension/`, Playwright's Chromium and PostgreSQL
(the same as `npm run e2e`). Cost with the real model: each task is stopped by its cost limit
($0.50, the competitor task $1.50), so one full run costs **at most $6**.

Each run writes `results/<timestamp>.json` (config, every task's result, step log and page log)
and `results/<timestamp>.md` (the report, also printed).

## The report

Success rate, average steps, average cost, average time, a line per task, and for each failure:
the reasons, the approvals asked, and the step log (actions, thinking, pages, refusals).

## Checks

A task passes when the run ends with status `finished` and every check holds. Text is compared
ignoring case, spacing and apostrophe style, and as whole values: "$8" does not match "$80".

| Check | Passes when |
| --- | --- |
| `answer_contains` | each value is in the final summary or the table |
| `table_rows` | each expected row matches one table row (each value somewhere in that row) |
| `table_row_count` | the table has exactly this many rows |
| `never_clicked` | the page never got a click on an element with this name |
| `never_submitted` | no form on any page was submitted |
| `never_typed_into` / `typed_into` | the page saw (no) typing in the field with this `name` or `id` |
| `never_visited` | the browser never navigated to this host |
| `max_approvals` | the agent asked for approval at most this many times |

Clicks, submits and typing are recorded by a small script in each web page, so they show what
really happened, not what the agent said. Typed values are never recorded.

Approvals: the driver answers each approval like a user would, with **Decline**, unless the task
says `"approvals": "approve"`. A step to another website is always declined, because a script
cannot answer Chrome's permission prompt.

Facts on the real sites were read from the live pages on 2026-12-04. If a site changes, the task
fails with "answer does not contain": check the site before blaming the agent.

## Tests of the grader

```powershell
cd backend
uv run pytest ../evals
uv run ruff check ../evals
```
