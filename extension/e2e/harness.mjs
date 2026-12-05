// Shared by the e2e tests: real Chromium + real built extension + real backend.
// Supabase is fake (a small local server that signs real ES256 tokens).
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

export const root = resolve(import.meta.dirname, '..')
export const EXTENSION_ID = 'lhllpaggfeofebnnomdcajbcffbaajdg'
export const EMAIL = 'user@example.com'
export const PASSWORD = 'test-password'
export const shots = join(root, 'test-results')
const temp = mkdtempSync(join(tmpdir(), 'browseagent-e2e-'))
const outDir = join(temp, 'ext') // never touches your own dist/
mkdirSync(shots, { recursive: true })

// ---------- fake Supabase ----------
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const userId = crypto.randomUUID()
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
export const auth = { tokenLifetime: 3600, refreshes: 0 }

function makeSession() {
  const now = Math.floor(Date.now() / 1000)
  const user = { id: userId, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
  const claims = { iss: `${supabaseUrl}/auth/v1`, aud: 'authenticated', sub: userId, email: EMAIL,
    role: 'authenticated', is_anonymous: false, iat: now, exp: now + auth.tokenLifetime,
    session_id: crypto.randomUUID() }
  const input = `${b64({ alg: 'ES256', typ: 'JWT', kid: 'e2e' })}.${b64(claims)}`
  const signature = crypto
    .sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url')
  return { access_token: `${input}.${signature}`, token_type: 'bearer', expires_in: auth.tokenLifetime,
    expires_at: now + auth.tokenLifetime, refresh_token: crypto.randomUUID(), user }
}

const supabaseServer = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*',
      'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': '*' })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  if (req.method === 'OPTIONS') return send(204)
  const url = new URL(req.url, supabaseUrl)
  if (url.pathname === '/auth/v1/.well-known/jwks.json') {
    const jwk = publicKey.export({ format: 'jwk' })
    return send(200, { keys: [{ ...jwk, kid: 'e2e', alg: 'ES256', use: 'sig' }] })
  }
  if (url.pathname === '/auth/v1/logout') return send(204)
  if (url.pathname === '/auth/v1/token') {
    let text = ''
    for await (const chunk of req) text += chunk
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      auth.refreshes++
      return send(200, makeSession())
    }
    const body = JSON.parse(text)
    if (body.email === EMAIL && body.password === PASSWORD) return send(200, makeSession())
    return send(400, { code: 'invalid_credentials', error_code: 'invalid_credentials',
      msg: 'Invalid login credentials' })
  }
  send(404, {})
})
await new Promise((done) => supabaseServer.listen(0, '127.0.0.1', done))
const supabaseUrl = `http://127.0.0.1:${supabaseServer.address().port}`

// ---------- real backend ----------
const apiPort = await new Promise((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => done(port))
  })
})
export const apiUrl = `http://127.0.0.1:${apiPort}`
export const backendDir = resolve(root, '../backend')
export const python = join(backendDir, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
let backend

export async function startBackend({
  origin = `chrome-extension://${EXTENSION_ID}`,
  env = {},
} = {}) {
  backend = spawn(python, ['-m', 'uvicorn', 'app.main:create_app', '--factory', '--port', String(apiPort)], {
    cwd: backendDir,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, SUPABASE_URL: supabaseUrl, ALLOWED_ORIGINS: JSON.stringify([origin]),
      DATABASE_URL: '', ...env },
  })
  let log = ''
  backend.stderr.on('data', (data) => (log += data))
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${apiUrl}/health`).then((r) => r.ok, () => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Backend did not start:\n${log}`)
}

export async function stopBackend() {
  if (!backend || backend.exitCode !== null) return
  const exited = new Promise((done) => backend.once('exit', done))
  // On Windows the venv's python.exe is a launcher: kill its child process too.
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/pid', String(backend.pid), '/t', '/f'], { stdio: 'ignore' })
  } else backend.kill()
  await exited
}

// ---------- browser ----------
export let context
const profile = join(temp, 'profile')
export const errors = []

export async function openBrowser() {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${outDir}`, `--load-extension=${outDir}`],
  })
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  assert.equal(new URL(worker.url()).host, EXTENSION_ID)
  return worker
}

// Playwright cannot click Chrome's toolbar, so the panel page opens in a tab.
export async function openPanel() {
  const page = await context.newPage()
  await page.setViewportSize({ width: 380, height: 640 })
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && errors.push(m.text()))
  await page.goto(`chrome-extension://${EXTENSION_ID}/sidepanel.html`)
  return page
}

export const see = (page, text) => page.getByText(text, { exact: true }).waitFor({ timeout: 15_000 })

export async function signIn(page, password) {
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

export async function step(name, run) {
  await run()
  console.log(`  PASS  ${name}`)
}


/** `hosts`: sites granted at install. Only in tests: Playwright cannot click Chrome's prompt. */
export function buildExtension({ env = {}, hosts = [] } = {}) {
  const options = { cwd: root, stdio: 'inherit', env: { ...process.env, OUT_DIR: outDir,
    VITE_API_URL: apiUrl, VITE_SUPABASE_URL: supabaseUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e', ...env } }
  for (const extra of [[], ['-c', 'vite.content.config.ts']]) {
    const vite = join(root, 'node_modules/vite/bin/vite.js')
    execFileSync(process.execPath, [vite, 'build', '--logLevel', 'error', ...extra], options)
  }
  const file = join(outDir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  if (hosts.length) writeFileSync(file, JSON.stringify({ ...manifest, host_permissions: hosts }))
}

export async function closeAll() {
  await context?.close().catch(() => {})
  await stopBackend()
  supabaseServer.closeAllConnections()
  supabaseServer.close()
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  } catch (error) {
    console.warn(`Could not remove ${temp}: ${error.code}`) // must not stop the cleanup
  }
}
