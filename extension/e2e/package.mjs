// Checks `npm run package`: both zips are right, and the unpacked one loads in real Chromium.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright'

const root = resolve(import.meta.dirname, '..')
const EXTENSION_ID = 'lhllpaggfeofebnnomdcajbcffbaajdg'
const GOOD = {
  VITE_API_URL: 'https://browseagent-api.example.test',
  VITE_SUPABASE_URL: 'https://abcdefghijkl.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_packagecheck',
}
const pack = (env) => spawnSync(process.execPath, ['scripts/package.mjs'], {
  cwd: root, encoding: 'utf8', env: { ...process.env, ...env },
})
const step = async (name, run) => {
  await run()
  console.log(`  PASS  ${name}`)
}
const temp = mkdtempSync(join(tmpdir(), 'browseagent-package-'))
let context

try {
  await step('refuses a release that would not work or would leak a secret', async () => {
    const cases = [
      [{ VITE_API_URL: 'http://127.0.0.1:8000' }, /must be the deployed backend/],
      [{ VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' }, /publishable key|SECRET/],
      [{ VITE_SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co' }, /example values|Supabase project URL/],
    ]
    for (const [change, message] of cases) {
      const result = pack({ ...GOOD, ...change })
      assert.notEqual(result.status, 0, JSON.stringify(change))
      assert.match(result.stderr + result.stdout, message)
    }
  })

  let unpacked, store
  await step('builds two zips with the manifest at the root', async () => {
    const result = pack(GOOD)
    assert.equal(result.status, 0, result.stderr + result.stdout)
    const version = JSON.parse(readFileSync(join(root, 'public/manifest.json'), 'utf8')).version
    unpacked = unzipSync(readFileSync(join(root, `release/browseagent-${version}.zip`)))
    store = unzipSync(readFileSync(join(root, `release/browseagent-${version}-webstore.zip`)))
    for (const files of [unpacked, store]) {
      for (const name of ['manifest.json', 'background.js', 'content.js', 'sidepanel.html', 'icons/128.png']) {
        assert.ok(files[name], name)
      }
      assert.ok(!Object.keys(files).some((name) => name.endsWith('.map')))
    }
    const a = JSON.parse(Buffer.from(unpacked['manifest.json']).toString())
    const b = JSON.parse(Buffer.from(store['manifest.json']).toString())
    assert.ok(a.key, 'unpacked keeps the key: fixed ID')
    assert.equal(b.key, undefined, 'the Web Store assigns its own ID')
    const { key, ...rest } = a
    assert.deepEqual(b, rest)
    assert.deepEqual(Object.keys(unpacked).sort(), Object.keys(store).sort())
  })

  await step('the unpacked zip loads in Chromium with the fixed ID and talks to the release API', async () => {
    const dir = join(temp, 'ext')
    for (const [name, data] of Object.entries(unpacked)) {
      if (name.endsWith('/')) continue
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), data)
    }
    context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel: 'chromium',
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    })
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    assert.equal(new URL(worker.url()).host, EXTENSION_ID)
    const errors = []
    const asked = []
    const panel = await context.newPage()
    panel.on('pageerror', (error) => errors.push(error.message))
    panel.on('request', (request) => asked.push(request.url()))
    await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel.html`)
    await panel.getByLabel('Email').waitFor({ timeout: 15_000 })
    await panel.waitForTimeout(500)
    assert.ok(asked.some((url) => url.startsWith(`${GOOD.VITE_API_URL}/health`)), asked.join('\n'))
    assert.deepEqual(errors, [])
  })
  console.log('Package checks passed.')
} catch (error) {
  process.exitCode = 1
  console.error('  FAIL ', error)
} finally {
  await context?.close().catch(() => {})
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
