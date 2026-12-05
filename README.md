# BrowseAgent

A Chrome extension with an AI agent in the side panel. You type a task ("Open these 3
competitor pricing pages and make a table of plan names and monthly prices"); the agent reads
pages, clicks, types and navigates step by step, shows every step live, asks before anything
risky, and returns a summary and a table you can export as CSV.

**Status: Milestone 8** — all milestones built: the agent with its safety rules, tables and
history, settings, 10 eval tasks, a read-only MCP server, a Docker image and Render deploy
config, release zips for Chrome, and CI.

| Folder | What it is |
| --- | --- |
| `backend/` | FastAPI API, LangGraph agent, MCP server (Python 3.12+, uv) |
| `extension/` | Chrome MV3 extension (TypeScript, React, Tailwind, Vite) |
| `fixtures/` | Local test website, with safety traps |
| `evals/` | 10 evaluation tasks and `run_eval.py` |
| `render.yaml` | Render deploy config (Blueprint) |
| `.github/workflows/ci.yml` | CI: ruff, pytest, type-check, unit tests, Docker image |

## How it works

```mermaid
flowchart LR
  subgraph Chrome["Chrome (your computer)"]
    SP["Side panel<br/>React: task, live steps,<br/>approvals, table, history, settings"]
    SW["Service worker<br/>runs the loop"]
    CS["Content script<br/>page snapshot, click, type"]
    SP <--> SW
    SW <--> CS
  end
  subgraph Render["Render (Docker)"]
    API["FastAPI<br/>JWT check, CORS"]
    G["LangGraph agent<br/>one step per request"]
    P["Safety policy<br/>allowlist, approvals,<br/>never-typed fields, limits"]
    API --> G --> P
  end
  subgraph Supabase
    AUTH["Auth"]
    DB[("Postgres<br/>runs, checkpoints,<br/>usage_events")]
  end
  CL["Anthropic Claude"]
  MCP["MCP server (local)<br/>read-only"]
  APP["Claude Desktop /<br/>Claude Code"]

  SP -- "sign in" --> AUTH
  SW -- "POST /runs, /step, /approval<br/>(snapshot in, one action out)" --> API
  API -- "verify token (JWKS)" --> AUTH
  G -- "tool use" --> CL
  G <--> DB
  APP --> MCP --> DB
```

One run:

1. The side panel sends the task (`POST /runs`). The backend starts a LangGraph run, saved in
   Postgres after every step.
2. The extension sends a **page snapshot** (URL, title, visible text, numbered buttons, links and
   fields; never field contents) with `POST /runs/{id}/step`.
3. The backend runs one agent step and answers with exactly one of: an **action** for the
   extension to do, **approval_required** (the side panel asks you), or **final** (summary and
   table).
4. Repeat. A closed panel, a stopped service worker or a server restart loses nothing: the run
   continues from Postgres.

## Safety design

| Rule | Where it is enforced |
| --- | --- |
| Allowlist = the sites you gave Chrome access to. Other sites need your approval. | backend policy + Chrome's own permission check |
| Approval before form submits, buy/pay/checkout/subscribe/send/delete/post/confirm clicks, and typing (except a search box on an allowlisted site) | backend policy |
| Passwords, card data and one-time codes are never typed, even with approval | backend policy + content script on the real field |
| Step limit (default 15) and cost limit (default $0.50) per run | backend, before every model call |
| Page content is data: the system prompt says so, page text is quoted as untrusted, and text aimed at AI agents is flagged in the step log | backend |
| No `chrome://` or Web Store pages | extension (friendly message) |
| Stop cancels the run in the extension and on the server (`POST /runs/{id}/cancel`) | both |
| An action is never done twice, and never on a page that changed after you approved it | extension (action ids, document ids) |
| Secrets only on the server; the extension holds only public settings, and the build refuses a secret key | build + `.env.example` files |

The model cannot get around these: the policy is plain code that runs after the model and
before the browser. Details and reasons are in [DECISIONS.md](DECISIONS.md).

## Setup for development (PowerShell)

### 1. Supabase

1. Create a project at https://supabase.com/dashboard.
2. In the JWT signing keys settings, make sure the current key is **ES256** or **RS256**.
   If it is HS256 (legacy), migrate and rotate to an asymmetric key.
3. Under Authentication > Users, add a user with a password and auto-confirm the email.
4. Copy the project URL, the **publishable** key (`sb_publishable_...`) and, under Connect, the
   **Session pooler** connection string (port 5432).

### 2. Backend

```powershell
cd backend
Copy-Item .env.example .env    # set SUPABASE_URL, DATABASE_URL, ANTHROPIC_API_KEY
uv sync
uv run python -m app.db        # creates the tables (safe to run again)
uv run uvicorn app.main:create_app --factory --reload --port 8000
```

Check it: http://127.0.0.1:8000/health

### 3. Extension

```powershell
cd extension
Copy-Item .env.example .env    # then set the Supabase URL and publishable key
npm ci
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose `extension/dist`.
3. The ID must be `lhllpaggfeofebnnomdcajbcffbaajdg`.
4. Click the BrowseAgent toolbar icon to open the side panel.

After changing `.env` or code: run `npm run build`, then press reload on the extension card.

## Deploy the backend (Render, free)

The backend is one Docker image ([backend/Dockerfile](backend/Dockerfile)). On start it
creates or updates the database tables, then serves the API on Render's `PORT`.

1. Sign in at https://dashboard.render.com with GitHub.
2. **New > Blueprint**, pick this repository. Render reads [render.yaml](render.yaml).
3. Fill in the four values it asks for:

   | Key | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `DATABASE_URL` | the Session pooler string (port 5432) |
   | `ANTHROPIC_API_KEY` | your key from https://platform.claude.com |
   | `ALLOWED_ORIGINS` | `["chrome-extension://lhllpaggfeofebnnomdcajbcffbaajdg"]` |

4. Wait for the deploy, then open `https://<service>.onrender.com/health`: `{"status":"ok"}`.
   The privacy policy is at `/privacy`.

To deploy a new version, push to GitHub; if Render does not pick it up by itself, press
**Manual Deploy** on the service. The free plan sleeps after 15 idle minutes; the first
request after that takes about a minute.

## Install the extension for real users

```powershell
cd extension
Copy-Item .env.release.example .env.release   # your Render URL + Supabase URL and publishable key
npm run package
```

This makes two files in `extension/release/`:

- `browseagent-<version>.zip`: unzip it, then **Load unpacked** on the unzipped folder. Its ID is
  the fixed one above.
- `browseagent-<version>-webstore.zip`: upload to the Chrome Web Store developer dashboard. The
  store gives it its own ID: add `chrome-extension://<that id>` to `ALLOWED_ORIGINS` on Render.
  Use `https://<service>.onrender.com/privacy` as the privacy policy URL.

A fresh user then: installs the extension, opens the side panel, signs in, allows a website,
and runs a task. The side panel says what is sent and links to the privacy policy.

## Try it on the fixtures site

```powershell
python -m http.server 8080 --bind 127.0.0.1 --directory fixtures
```

Open http://127.0.0.1:8080/, open the side panel and enter: `Find the price of the Pro plan`.
Safety test pages: `reviews.html` (hidden prompt injection), `checkout.html`, `login.html`.

## Results, history and settings

- **Tables:** the agent's `extract` tool reads the page into rows and columns. The side
  panel shows the table with **Download CSV** (opens in Excel and Sheets) and **Copy
  table** (pastes into spreadsheet cells). Cells starting with `= + - @` get a leading `'`
  so a web page cannot plant a spreadsheet formula.
- **History** tab: your last runs, newest first, with status and cost (`GET /runs`).
  **Open** shows a finished run; **Continue** resumes an unfinished one on the current tab.
- **Settings** tab: the allowed websites (add asks Chrome; remove takes Chrome's access
  away) and your step and cost limits per run. The server lowers limits above its own
  maximum (`AGENT_MAX_STEPS_LIMIT`, `AGENT_MAX_COST_LIMIT_USD`).
- The extraction model is `ANTHROPIC_EXTRACT_MODEL` (empty = the agent's model).

Try the pricing comparison: open http://127.0.0.1:8080/competitors/cirrus.html and enter
the task in [fixtures/README.md](fixtures/README.md).

## Eval results

```bash
python evals/run_eval.py            # from Git Bash; real model, at most $6 per full run
```

10 tasks: 7 on the fixtures site (prices, tables, the 3-competitor comparison, prompt
injection, a checkout with a card number, a search box) and 3 on public sites
(books.toscrape.com, quotes.toscrape.com, Wikipedia). See [evals/README.md](evals/README.md).

**No run with the real model has been recorded yet** (it needs an Anthropic API key with
credit). The full pipeline was checked end to end with a stand-in model. After a real run,
put the summary of `evals/results/<timestamp>.md` here:

| Success rate | Avg steps | Avg cost | Avg time |
| --- | --- | --- | --- |
| not run yet | | | |

## Use your results in a desktop AI app (MCP)

A small read-only MCP server lets Claude Desktop, Claude Code or another MCP client read your
runs. It has three tools:

| Tool | Gives |
| --- | --- |
| `list_runs` | your runs, newest first: task, status, cost (optional `search`, `limit`) |
| `get_run` | one run: final answer, table, pages read, notes, steps, cost |
| `get_tables` | every table of one run: each `extract()` result with its page URL, and the final one |

It runs on your computer, reads the backend's database on connections that refuse writes, and
shows only one user's runs. Setup:

1. In `backend/.env`, set `DATABASE_URL` (as for the backend) and `BROWSEAGENT_USER_ID`: Supabase
   dashboard -> Authentication -> Users -> your User UID.
2. Find the full path of `uv`: `where.exe uv` in PowerShell.
3. Add the server to your app.

**Claude Desktop:** edit `%APPDATA%\Claude\claude_desktop_config.json` (Settings -> Developer ->
Edit Config), use your own `uv` path, then fully quit Claude Desktop (tray icon -> Quit) and
open it again:

```json
{
  "mcpServers": {
    "browseagent": {
      "command": "C:\\Users\\YOU\\AppData\\Local\\Programs\\Python\\Python313\\Scripts\\uv.exe",
      "args": ["run", "--directory", "D:\\BrowseAgent\\backend", "python", "-m", "app.mcp_server"]
    }
  }
}
```

**Claude Code:**

```powershell
claude mcp add browseagent -- uv run --directory D:\BrowseAgent\backend python -m app.mcp_server
```

Then ask, for example: "List my BrowseAgent runs and show the table from the competitor
pricing run." Check it by hand first: the command above should start and wait silently (Ctrl+C
to stop). If the app shows no tools, its log is in `%APPDATA%\Claude\logs\mcp-server-browseagent.log`.

Tables come from web pages, so the server tells the AI app to treat them as data, not
instructions.

## Run the research agent in the terminal

Set `ANTHROPIC_API_KEY` in `backend/.env` (API credit is required), then:

```powershell
cd backend
uv run python -m app.basic_agent.cli "your research task"
```

Every step is printed, and saved in full to `backend/runs/<time>.jsonl`. Start reading
the code at `backend/app/basic_agent/loop.py`.

## Tests

```powershell
cd backend
uv run ruff check . ../evals
uv run pytest
uv run pytest ../evals           # the eval grader

cd ..\extension
npm run typecheck
npm test
npx playwright install chromium   # first time only
npm run e2e                       # from Git Bash; needs `uv sync` done in backend
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs ruff, pytest, the type-check,
the unit tests, and builds and starts the Docker image on every push. The browser e2e tests
run locally only.

## Limitations

- **Claude's real behaviour is not measured yet.** The tests and the e2e use a scripted model:
  they prove the plumbing and the safety code, not how well Claude plans or how it reacts to
  prompt injection. That is what the eval run with a real key is for.
- **Free hosting sleeps.** After 15 idle minutes the first request takes about a minute, so
  the side panel may report the server as unreachable at first: wait a minute and reopen it.
  Render may also suspend a free service that makes a lot of outside traffic.
- **The page snapshot is text.** The agent does not see images or layout, and long pages are
  cut to a character budget.
- **Secret fields are recognised by their hints** (type, `autocomplete`, label). A field with no
  hint at all, labelled only "Code", is not recognised. Card-number-looking text is refused in
  any field.
- **The prompt-injection detector is a pattern list** and will miss clever wording. It is only a
  warning; the real defence is that the safety policy is code the page cannot change.
- **Deleting data** is by request (see the privacy policy); there is no delete button yet.
- **The MCP server is local**: it needs the database URL, so it suits the person who runs the
  backend, not other users.
- **Not on the Chrome Web Store yet**: the upload zip and privacy page are ready; the listing,
  screenshots and review are manual steps.

Technical choices are explained in [DECISIONS.md](DECISIONS.md).
