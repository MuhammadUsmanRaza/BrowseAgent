// Login, connection and session checks. Run with: npm run e2e
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { auth, buildExtension, closeAll, context, errors, openBrowser, openPanel, PASSWORD, see, shots,
  signIn, startBackend, step, stopBackend } from './harness.mjs'

let page
let worker
try {
  buildExtension()
  await startBackend()
  worker = await openBrowser()
  console.log(`Browser: Chromium ${context.browser()?.version() ?? ''}`)

  await step('extension loads unpacked with its fixed ID', async () => {
    page = await openPanel()
  })
  await step('toolbar click is set to open the side panel', async () => {
    const behavior = await worker.evaluate(() => chrome.sidePanel.getPanelBehavior())
    assert.equal(behavior.openPanelOnActionClick, true)
  })
  await step('only the needed permissions, no access to any website', async () => {
    const granted = await worker.evaluate(() => chrome.permissions.getAll())
    assert.deepEqual([granted.permissions.sort(), granted.origins], [['scripting', 'sidePanel', 'storage', 'tabs'], []])
  })
  await step('panel shows Connected after /health', async () => {
    await see(page, 'Connected')
    await page.screenshot({ path: join(shots, '1-login.png') })
  })
  await step('wrong password shows an error', async () => {
    await signIn(page, 'wrong')
    await see(page, 'Invalid login credentials')
  })
  await step('login works and the backend verifies the JWT', async () => {
    await signIn(page, PASSWORD)
    await see(page, '✓ Account verified by the backend')
    await page.screenshot({ path: join(shots, '2-signed-in.png') })
  })
  await step('session is in chrome.storage.local, not localStorage', async () => {
    const stored = await worker.evaluate(() => chrome.storage.local.get(null))
    assert.match(JSON.stringify(stored), /refresh_token/)
    assert.equal(await page.evaluate(() => localStorage.length), 0)
  })
  await step('session survives a full browser restart', async () => {
    await context.close()
    worker = await openBrowser()
    page = await openPanel()
    await see(page, '✓ Account verified by the backend')
  })
  await step('backend down shows Offline, then recovers', async () => {
    await stopBackend()
    await see(page, 'Offline')
    await page.screenshot({ path: join(shots, '3-offline.png') })
    await page.getByRole('button', { name: 'Try again' }).click()
    await see(page, 'Offline') // still down
    await startBackend() // the panel polls, so it reconnects without a click
    await see(page, '✓ Account verified by the backend')
  })
  await step('sign out clears the session, also after reload', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.getByLabel('Email').waitFor()
    const stored = await worker.evaluate(() => chrome.storage.local.get(null))
    assert.doesNotMatch(JSON.stringify(stored), /refresh_token/)
    await page.reload()
    await page.getByLabel('Email').waitFor()
  })
  await step('expired session is refreshed when the panel opens', async () => {
    auth.tokenLifetime = 3
    await signIn(page, PASSWORD)
    await page.getByRole('button', { name: 'Sign out' }).waitFor()
    await page.close()
    await new Promise((r) => setTimeout(r, 4000))
    auth.tokenLifetime = 3600
    const before = auth.refreshes
    page = await openPanel()
    await see(page, '✓ Account verified by the backend')
    assert.ok(auth.refreshes > before, 'expected a token refresh')
  })
  await step('backend that does not allow our origin is blocked by CORS', async () => {
    await stopBackend()
    await startBackend({ origin: 'https://someone-else.example' })
    await page.reload()
    await see(page, 'Offline')
  })
  await step('no page errors or CSP violations', async () => assert.deepEqual(errors, []))
  console.log('All e2e checks passed.')
} catch (error) {
  process.exitCode = 1
  console.error('  FAIL ', error)
  await page?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {})
} finally {
  await closeAll()
}
