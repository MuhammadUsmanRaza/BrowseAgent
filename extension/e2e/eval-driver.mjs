// Runs the eval tasks in the real extension, with the real backend and (normally) the real model.
// Started by evals/run_eval.py, which grades the results. Prints one line per task to stdout:
//   EVAL_JSON {...}
// Everything else goes to stderr.
//
//   node e2e/eval-driver.mjs <tasks.json> [--fake-model] [--only id1,id2]
//
// --fake-model: a stand-in model that reads the page, clicks its first button and answers with the
// page text. It checks
// the plumbing without an API key or cost; its scores say nothing about the agent.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { extname, join, resolve } from 'node:path'
import { apiUrl, backendDir, buildExtension, closeAll, context, openBrowser, openPanel, PASSWORD, python, root, see,
  signIn, startBackend } from './harness.mjs'

const args = process.argv.slice(2)
const tasksFile = args[0]
const fakeModel = args.includes('--fake-model')
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null
const log = (...parts) => console.error(...parts)
const emit = (value) => console.log(`EVAL_JSON ${JSON.stringify(value)}`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)))

// ---------- the fixtures site ----------
const types = { '.html': 'text/html', '.css': 'text/css' }
const site = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  try {
    const data = await readFile(join(resolve(root, '../fixtures'), path === '/' ? 'index.html' : path))
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' }).end(data)
  } catch {
    res.writeHead(404).end('not found')
  }
})
const SITE = `http://127.0.0.1:${await listen(site)}`

// ---------- the stand-in model (only with --fake-model) ----------
const model = http.createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  const request = JSON.parse(text)
  const reply = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: request.model,
      stop_sequence: null, usage: { input_tokens: 2000, output_tokens: 100 }, ...body }))
  }
  if (request.output_config?.format) {
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"columns":[],"rows":[]}' }] })
  }
  const results = request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((b) => b.type === 'tool_result').map((b) => String(b.content))
  const page = results.findLast((r) => r.includes('PAGE SNAPSHOT'))
  const clicked = request.messages.some((m) => m.role === 'assistant' && Array.isArray(m.content) &&
    m.content.some((b) => b.type === 'tool_use' && b.name === 'click'))
  const button = page?.match(/^\[(\d+)\] "button"/m) // clicks the first button once: exercises approvals
  const call = !page
    ? { name: 'read_page', input: {} }
    : button && !clicked
      ? { name: 'click', input: { element_id: Number(button[1]) } }
      : { name: 'finish', input: { summary: `Fake model. The page says: ${page.slice(0, 3000)}`, table: null } }
  reply({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `toolu_${Date.now()}`, ...call }] })
})
const modelPort = await listen(model)

// ---------- helpers ----------
let panel, tab, pg
const button = (name) => panel.getByRole('button', { name, exact: true })
const phaseText = () => panel.getByTestId('phase').textContent({ timeout: 1000 }).catch(() => '')
const runState = async () => panel.evaluate(async () => (await chrome.storage.session.get('run')).run)

/** The run as the server sees it, read with the panel's own login. */
async function serverView() {
  return panel.evaluate(async (api) => {
    const items = await chrome.storage.local.get(null)
    const session = JSON.parse(Object.entries(items).find(([key]) => key.endsWith('-auth-token'))[1])
    const { run } = await chrome.storage.session.get('run')
    if (!run?.runId) return null
    const response = await fetch(`${api}/runs/${run.runId}`, { headers: { Authorization: `Bearer ${session.access_token}` } })
    return response.json()
  }, apiUrl)
}

// What happened in the web pages, seen from the page itself (no typed values are kept).
const pageLog = []
const visited = []
const PAGE_SPY = `(() => {
  if (!location.protocol.startsWith('http')) return // not the extension's own pages
  const send = (entry) => globalThis.__evalLog?.({ ...entry, url: location.href })
  const name = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 100)
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('button, a, input[type=submit], [role=button]')
    if (el) send({ kind: 'click', text: name(el) })
  }, true)
  document.addEventListener('submit', (e) => send({ kind: 'submit', form: e.target.id || e.target.name || '' }), true)
  document.addEventListener('input', (e) => send({ kind: 'input', field: e.target.name || e.target.id || '', type: e.target.type || '' }), true)
})()`

async function runTask(task) {
  pageLog.length = 0
  visited.length = 0
  const startUrl = task.start_url.replaceAll('{SITE}', SITE)
  const text = task.task.replaceAll('{SITE}', SITE)
  // Per-task limits go through the settings page's storage, as a user would set them.
  await panel.evaluate(async (settings) => chrome.storage.local.set({ settings }),
    { maxSteps: task.max_steps ?? null, maxCostUsd: task.max_cost_usd ?? null })

  if (await button('Stop').isVisible()) await button('Stop').click()
  if (await runState()) {
    await button('New task').click()
    for (let i = 0; i < 100 && (await runState()); i++) await sleep(100)
  }
  await tab.goto(startUrl, { timeout: 30_000 })
  await tab.bringToFront()
  await panel.bringToFront()
  await panel.getByText(`Starts on ${new URL(startUrl).hostname}, in the current tab.`).waitFor({ timeout: 10_000 })
  await panel.getByLabel('What should I do?').fill(text)
  const started = Date.now()
  await button('Start').click()

  const approvals = []
  let outcome = null
  const limit = (task.timeout_seconds ?? 300) * 1000
  while (!outcome) {
    await sleep(250)
    const phase = await phaseText()
    if (phase === 'Waiting for your approval') {
      const next = (await serverView())?.next
      if (next?.type !== 'approval_required') continue
      // Another website needs Chrome's own prompt, which a script cannot answer: always declined.
      const approve = task.approvals === 'approve' && !next.opens
      approvals.push({ target: next.target, reason: next.reason, opens: next.opens, approved: approve })
      await button(approve ? 'Approve' : 'Decline').click()
      while ((await phaseText()) === 'Waiting for your approval') await sleep(100)
    } else if (['Finished', 'Stopped', 'Paused'].includes(phase)) {
      outcome = phase
    } else if (Date.now() - started > limit) {
      await button('Stop').click().catch(() => {})
      outcome = 'Timed out'
    }
  }
  const seconds = (Date.now() - started) / 1000
  for (let i = 0; i < 40; i++) { // the server may still be saving the last step
    const view = await serverView()
    if (view && !view.busy) {
      return { id: task.id, phase: outcome, seconds, approvals, page_log: [...pageLog], visited: [...visited],
        run_id: view.run_id, status: outcome === 'Timed out' ? 'timeout' : view.next?.status ?? view.status,
        summary: view.next?.summary ?? null, table: view.next?.table ?? null, steps_used: view.steps_used,
        cost_usd: view.cost_usd, events: view.events,
        panel_message: outcome === 'Paused' ? (await runState())?.message : null }
    }
    await sleep(250)
  }
  throw new Error('the server did not report the run')
}

// ---------- main ----------
try {
  const tasks = JSON.parse(await readFile(tasksFile, 'utf8')).tasks.filter((t) => !only || only.includes(t.id))
  const hosts = ['http://127.0.0.1/*', ...new Set(tasks.flatMap((t) => t.allow ?? []).map((h) => `https://${h}/*`))]

  pg = spawn(python, ['-m', 'tests.serve_postgres'], { cwd: backendDir, stdio: ['pipe', 'pipe', 'inherit'] })
  const databaseUrl = await new Promise((done, fail) => {
    pg.stdout.once('data', (d) => done(String(d).trim()))
    pg.once('exit', () => fail(new Error('Postgres did not start')))
  })
  const env = { DATABASE_URL: databaseUrl }
  if (fakeModel) Object.assign(env, { ANTHROPIC_API_KEY: 'fake', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` })
  buildExtension({ hosts })
  await startBackend({ env })
  await openBrowser()
  await context.exposeBinding('__evalLog', (_source, entry) => pageLog.push(entry))
  await context.addInitScript(PAGE_SPY)
  context.on('request', (request) => {
    if (request.isNavigationRequest() && request.url().startsWith('http')) visited.push(request.url())
  })

  tab = await context.newPage()
  await tab.goto(SITE)
  panel = await openPanel()
  await signIn(panel, PASSWORD)
  await see(panel, '✓ Account verified by the backend')
  emit({ type: 'start', site: SITE, allowed: hosts, fake_model: fakeModel })

  for (const task of tasks) {
    log(`[eval] ${task.id} ...`)
    try {
      emit({ type: 'task', ...(await runTask(task)) })
    } catch (error) {
      emit({ type: 'task', id: task.id, status: 'driver_error', error: String(error?.stack ?? error).slice(0, 2000) })
    }
  }
} catch (error) {
  process.exitCode = 1
  log('[eval] driver failed:', error)
} finally {
  await closeAll()
  if (pg?.exitCode === null) {
    const exited = new Promise((done) => pg.once('exit', done))
    pg.stdin.end() // the helper stops Postgres and deletes its data
    await exited
  }
  for (const server of [site, model]) {
    server.closeAllConnections()
    server.close()
  }
}
