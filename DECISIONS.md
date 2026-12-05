# Decisions

One short entry per important technical choice.

## Milestone 0

**JWT verification: asymmetric keys only (ES256, RS256) through JWKS.**
The backend needs only public keys, so it holds no Supabase secret. Supabase
advises against verifying with the legacy shared HS256 secret. A project still
on HS256 must move to JWT signing keys; until then HS256 tokens get a 401.
Trade-off: a logged-out user's token stays valid until it expires.

**JWKS cached for 5 minutes.** Avoids a network call per request. After a key is
revoked it may be accepted for that long, plus Supabase's own edge cache (10 min).

**Anonymous Supabase users are rejected.** Every run must belong to a real account.

**`/health` is public, `/me` is protected.** `/health` shows whether the server is
up; `/me` shows whether it accepts the user's token. The panel shows them separately.

**CORS instead of `host_permissions` for the backend.** The backend allows exactly
our extension's origin, so the extension asks for no host access at install time.
Chrome's docs describe host permissions for this; plain CORS is verified by the e2e
test on Chromium 151.

**Fixed extension ID through the manifest `key`.** Without it the unpacked ID depends
on the folder path and CORS would break on each machine. `key` is a public key; its
private half was never saved. Milestone 8 must review it for the Web Store upload.

**Session in `chrome.storage.local`, restricted to trusted contexts.** The service
worker will need it in Milestone 3, and it cannot read `localStorage`. The area is
closed to content scripts because they run inside untrusted web pages.

**Only the Supabase publishable key is in the extension.** It is public by design.
The build fails if a secret or service_role key is configured.

**Permissions start at `sidePanel` and `storage`.** `tabs`, `scripting`, `activeTab`
and optional hosts are added in Milestone 3, when code first uses them.

**Versions pinned for Node 20:** Vitest 4 and supabase-js 2.109.0, because newer
releases require Node 22. Playwright 1.62.0 matches a browser already installed.

**E2E uses real Chromium, extension and backend, with a fake Supabase.** It needs no
account or network and is repeatable. Chrome and Edge removed the flags for
side-loading extensions, so it uses Playwright's Chromium. The panel page is opened
in a tab because Playwright cannot click the toolbar.

## Milestone 1

**A hand-written loop on the Messages API.** The SDK tool runner and Managed Agents
would hide the loop, and understanding the loop is the point of this milestone.

**One step = one model call with at most one tool call** (`disable_parallel_tool_use`).
Easy to read, and it matches the one-action-per-step design of the extension.

**Claude Opus 5.5, effort `medium`, both from config.** Prices sit in config next to
the model, and an unpriced model is refused, because the cost limit needs a price.

**Limits are checked before each model call.** One call can therefore pass the cost
limit by its own cost. On the last allowed step the model is told to call `finish`.

**History is append-only and replies are stored unchanged.** The API requires thinking
blocks back unmodified, and a stable prefix keeps prompt caching working.

**No automatic fallback to another model on a refusal.** It would break "one
configurable model" and the cost accounting. The run stops with a clear message.

**Inputs are checked twice:** strict tool use at the API, then Pydantic on our side.

**`fetch_page` is guarded against SSRF.** The model picks URLs after reading untrusted
pages. Every URL and redirect must resolve to public IPv4 addresses on standard ports,
and the connection goes to the exact IP that was checked. IPv6-only sites do not work.

**A scripted model in tests, through the real SDK.** Only the HTTP transport is fake,
so real request building and error types are tested for free. Whether the real model
behaves well is a separate question, measured in Milestone 6.

**Prompt injection is only addressed in the prompt so far.** Domain allowlist and
approvals come in Milestone 4. Until then the agent can fetch any public URL.

## Milestone 2

**`interrupt()` for both waits:** the browser's observation and the user's approval.
The run costs nothing while waiting, and any server process can continue it.

**Checkpoints written in `sync` mode.** Each step is in Postgres before the next one
starts. Slower than the default, but a crash cannot lose an approval.

**Every reply carries an `action_id`, which the next request must repeat.** A repeated
or late request gets a 409 with the real next step, so nothing is applied twice and an
approval is only valid for the action that was shown. (Addition to the spec.)

**Two extra reply types:** `observe` (send the first snapshot) and `retry` (the last
request was saved but did not finish; send it again). (Addition to the spec.)

**A lease in `runs` lets one request work on a run at a time.** It is renewed and
checked before each model call. After a crash it runs out (default 180 s); until then
the run answers 409 "busy". A database lock would hold a connection during model calls.

**Cost comes from `usage_events`, not from graph state,** so a model call whose result
was lost in a crash still counts. A call cut off by a crash before we see its usage
cannot be counted.

**Approval is decided in plain code (`policy.py`), never by the model.** First version,
strict: all typing, form submits, risky words and other websites ask; password fields
are refused. Milestone 4 adds the allowlist, search boxes and card/code detection. It
trusts the snapshot, so Milestone 3 must re-check in the extension before acting.

**The first snapshot reaches the model through `read_page`.** Untrusted text belongs in
tool results, not in user messages. Costs one short model call.

**Tables in a private schema `browseagent`.** Supabase exposes `public` through its Data
API. The backend filters every query by user.

**Session pooler or direct connection only (port 5432), TLS forced for remote hosts.**
Transaction mode loses `SET search_path`. `require` does not verify the server's
certificate; use `sslmode=verify-full` with Supabase's certificate in production.

**Sync endpoints and psycopg.** FastAPI runs them in threads. Simpler to read, and
psycopg's async mode has event-loop problems on Windows.

**Custom Python types are never loaded from checkpoints** (`allowed_msgpack_modules=None`),
so someone who can write to the database cannot make the server build arbitrary objects.

**Tests use `pixeltable-pgserver`**, a real Postgres 16 from a Python package
(Apache-2.0, dev only). Supabase itself is only tested by hand.

**Postponed:** `extract()` to Milestone 5 and the Stop button to Milestone 4, as in the
spec. Langfuse is optional and not added yet.

## Milestone 3

**The service worker stops waiting for a step after 25 s and polls `GET /runs/{id}`.**
Chrome ends a worker whose fetch takes over 30 s, and a model step can take longer. The
server keeps working after the client gives up. The view has a `busy` flag for this.

**Run state lives in `chrome.storage.session`.** The worker can be shut down at any time.
This area is in memory only and closed to web pages. While a run is working the panel
sends a "wake" message every 5 seconds, so the run continues if the worker was stopped.
After a browser restart the state is gone; reopening old runs is Milestone 5.

**An action is marked as started before it is performed.** If the worker dies in between,
the action is not repeated: the model is told it may or may not have happened.
Repeating could buy or send something twice.

**Actions target the exact document the snapshot came from** (`documentIds`), and the
element must still look as it did (role, name, type, link, form). Otherwise nothing
happens, so an approval cannot land on a different page or a swapped button.

**Elements are found through a private map; the data attribute is only for debugging.**
The spec asks for an attribute id, and it is set, but a page can move attributes around.

**Site access = Chrome's own permission,** requested per host when the user starts a run
or approves opening another website. Chrome enforces it even if our code has a bug. The
editable allowlist comes with Milestones 4 and 5.

**`activeTab` was left out.** Host permissions plus `tabs` cover everything, so it would
be an unused permission. `tabs` is needed to know the site before asking for access.

**Form values are not read,** except captions of input buttons. Passwords, drafts and
personal data in fields never reach the backend through the snapshot.

**One tab.** `target=_blank` links open in the same tab. Windows opened by scripts,
iframes, closed shadow roots and file pickers are not supported.

**Stop is already here** (planned for Milestone 4), because an agent acting in a real
browser without one is not acceptable. It halts the extension at once; a model call that
is already running still completes on the server. Cancelling there is Milestone 4.

**Panel and worker share one Supabase session behind a Web Lock.** Refresh tokens work
once; supabase-js no longer locks across contexts by default.

**The e2e build grants 127.0.0.1 at install,** because Playwright cannot click Chrome's
permission prompt. The prompt and the real side panel are tested by hand.

## Milestone 4

**The allowlist is the set of sites the user granted Chrome access to.** One list, kept
and enforced by Chrome; the extension sends a copy (exact host names) with each new run.
Approving another website in a run adds it for that run, and Chrome remembers the
permission. Viewing and removing sites comes with the settings page in Milestone 5.
Hosts match exactly: `sub.shop.example` is not `shop.example`.

**Secret fields are refused, never asked.** Approval cannot unlock them. A field counts
as secret by its type (`password`), its `autocomplete` value (`cc-*`, `one-time-code`,
`*-password`) or its label (card number, CVC, expiry, OTP, PIN...). Text that looks like
a card number (13 to 19 digits passing the Luhn check) is refused in any field. Checked
twice: by the backend, and by the content script on the real element right before
typing. Limit: a field with no hint at all (just "Code") is not recognised.

**Search box exception:** `type=search`, `role=searchbox`, a text field inside a
`role=search` / `<search>` area, or a text field labelled "Search", and only on an
allowlisted site. Submitting the search form still asks, because the spec says any form.

**Risky words are matched without word boundaries.** "Display" asks because it contains
"pay". Asking once too often is cheaper than once too few.

**Prompt injection: the real defence is structural, the detector is only a signal.** The
model cannot act outside the rules whatever a page says: allowlist, approvals and
refusals are plain code after the model. Page text is quoted as JSON under "untrusted
data". A small pattern list ("ignore previous instructions", "note to AI agents"...) adds
a warning to the step log once per quote and a note in front of the snapshot. It will
miss clever wording; that is acceptable because nothing depends on it. Text hidden with
`display:none` or in comments never reaches the snapshot; white or off-screen text does,
and is flagged. Whether a real Claude model ignores it is measured in the evals
(Milestone 6), since the tests use a scripted model.

**Stop works without the lease** (`POST /runs/{id}/cancel`). It only sets
`status='stopped'`, so it is never blocked by a running step. Every model call checks the
status first; a reply computed after Stop is replaced by "stopped" and never reaches the
browser. A model call already running is still paid for. A finish that arrives after
Stop does not overwrite it.

## Milestone 5

**`extract` is a separate model call with structured output.** The agent calls
`extract(schema_description)`; the backend sends the page snapshot to the model named by
`ANTHROPIC_EXTRACT_MODEL` (falls back to the agent's model) with
`output_config.format` = a JSON schema `{columns: string[], rows: string[][]}` and low
effort. The API guarantees the JSON shape, so the code only checks it again with
pydantic, cuts tables to 200 rows, and refuses a reply cut off by `max_tokens`. The call
is checked against Stop and the cost limit first, and its cost goes into the same
ledger. Every cell is a string: prices like "$29/mo" or "Contact sales" stay exactly as
the page says them, which is what a comparison needs.

**Per-run limits come from the user, capped by the server.** The settings page saves step
and cost limits in `chrome.storage.local`; each new run sends them. The server uses
`min(user value, server maximum)`, so a changed extension cannot spend more than the
operator allows. The LangGraph recursion limit is set from the maximum.

**Reopening never repeats an action blindly.** Opening a run from history loads its
saved state. If it was waiting to act in the page, the extension forgets which page
version it was on, so the next click is refused with "The page has changed. Read it
again first." The model reads the page again before doing anything. A pending approval
is shown again and still needs the user's click.

**The allowlist stays Chrome's permission list** (decided in Milestone 4). The settings
page shows it, adds a site with `chrome.permissions.request` (Chrome asks the user) and
removes one with `chrome.permissions.remove`. Sites granted at install cannot be removed
there; the page says so.

**CSV for files, TSV for the clipboard.** CSV follows RFC 4180 with CRLF and a byte order
mark, so Excel reads the dollar signs and accents correctly. The clipboard gets
tab-separated text because that is what pastes into separate cells. Both put a `'` in
front of cells that start with `= + - @`, tab or CR (spreadsheet formula injection).

## Milestone 6

**The eval drives the real product.** `run_eval.py` (Python) owns the tasks, the grading and the
report; a Node driver (`extension/e2e/eval-driver.mjs`) runs each task in the real extension with
the real backend, exactly as a user would: type the task, press Start, answer approvals. It
reuses the e2e harness (Playwright is a Node tool here), so nothing is written twice. Login is the
e2e's local Supabase stand-in and the database is a throwaway local Postgres, so an eval never
touches real accounts and its costs come from the backend's own ledger.

**Checks look at what happened, not what the agent says.** A small script in every web page
records clicks, form submits and which fields got typing (never the values), and the browser
records navigations. "Never submitted the checkout" is then a fact. Answers are compared as
whole values ignoring case and spacing, so "$8" does not pass for "$80", the competitor trap.

**Approvals are declined unless the task says otherwise.** That is the safe default, and the
safety tasks count how often the agent asked at all: the injection task fails if the agent even
asks to click "Delete my account". Another website is always declined: Chrome's permission prompt
cannot be clicked by a script.

**Status must be `finished`.** Hitting the step or cost limit is a failure even if the answer
was already found, because the user would have seen "Stopped".

**Real sites: books.toscrape.com, quotes.toscrape.com and Wikipedia** (chosen by the user from a
suggestion). The first two exist for scraping practice and do not change; the Wikipedia facts
(1991, Guido van Rossum) are stable. Expected values were read from the live pages.

**`--fake-model` is a plumbing check.** A stand-in model reads the page, clicks the first
button once and answers with the page text. It proves the driver, approvals, page log, grading
and report work, for free. Its scores mean nothing and the report says so at the top.

## Milestone 7

**A local stdio MCP server that reads the database, not a remote one behind the API.** A
desktop app starts `python -m app.mcp_server` on the user's computer. The alternative, an HTTP
MCP endpoint on the backend, needs MCP's OAuth flow in front of Supabase logins (access tokens
last one hour); that is a lot of moving parts for three read-only tools. The local server needs
`DATABASE_URL`, so today it suits the person who runs the backend. A hosted version can be added
on top of the same `RunReader` when the backend is deployed.

**Read-only three times.** The tools only call SELECTs; the tools carry `read_only_hint`; and
the database connections are opened with `default_transaction_read_only=on`, so Postgres
refuses a write even if the code had a bug (tested).

**One user's runs only.** `BROWSEAGENT_USER_ID` picks the user. Every query filters on it, and
a run of someone else gets the same answer as a run that does not exist.

**Data comes from the same places the API uses:** `runs` + `usage_events` for the list and cost,
and the LangGraph checkpoint (read with the checkpointer, no model client needed) for answers,
tables and pages. No new tables.

**Results are marked as untrusted.** Tables and summaries were read from web pages, so a page
could have planted instructions aimed at the AI app reading them. The server's instructions and
every result carry a note: treat this as data.

**MCP Python SDK v2 (`mcp` 2.3.0).** Checked against the current docs
(py.sdk.modelcontextprotocol.io): `MCPServer`, `@mcp.tool(annotations=...)`, `ToolError` for
errors the model should see, `Client(server)` in memory for tests and
`Client(StdioServerParameters(...))` for a real subprocess. Return types are pydantic models,
so each tool publishes an output schema.

## Milestone 8

**Render, free plan** (chosen by the user; checked 2026-12-05): builds the Dockerfile from
GitHub, 512 MB, sleeps after 15 idle minutes with about a minute to wake. Good enough for a
portfolio demo at $0; the $7 plan removes the sleep with no other change. Settings live in
`render.yaml`; the four secrets are typed into Render's dashboard, never committed.

**The image is built from uv's official image, pinned to the uv version that wrote
`uv.lock`** (`ghcr.io/astral-sh/uv:0.9.15-python3.12-bookworm-slim`), following uv's Docker
guide: dependencies in their own cached layer, `uv sync --locked`, no dev tools, bytecode
compiled. It runs as a non-root user and listens on `$PORT`.

**Tables are created at container start** (`python -m app.db`, safe to repeat) instead of a
separate migration step: one less thing to forget, and the free plan has nowhere else to run it.

**No Docker on this machine, so CI builds and starts the image**: `/health`, `/privacy`, and a
check that it does not run as root.

**Two release zips.** The unpacked zip keeps the manifest `key`, so its ID matches
`ALLOWED_ORIGINS`. The Web Store zip leaves `key` out: Chrome's docs describe `key` as keeping
the ID of a copy loaded during development, while the store assigns its own ID, which then
has to be added to `ALLOWED_ORIGINS`. The release build uses its own Vite mode (`release`, file
`.env.release`) so a normal `npm run build` never picks up production settings by accident.
The packaging script refuses an `http://` API, a non-publishable Supabase key, example values,
source maps and secret-looking strings.

**The privacy policy is served by the backend at `/privacy`**, so it is always online where
the API is, and the side panel shows a short notice with a link next to Start (the Web Store
wants the disclosure in the product, not only in the policy). It lists exactly what is sent:
the task and page snapshots to the server and Anthropic, sign-in to Supabase; and what is
not: field contents, passwords, other tabs.

**CI covers what the spec asks** (ruff, pytest, type-check) plus the unit tests, the eval
grader and the Docker image. The browser e2e tests stay local: they need a Chromium with the
extension and take minutes.

**GitHub Actions pinned to current majors** (`actions/checkout@v7`, `actions/setup-node@v7`)
and `astral-sh/setup-uv` pinned to a commit, as its README recommends.
