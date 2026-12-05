// Everything that touches the user's tab. Runs in the service worker.
import { config } from '../lib/config'
import type { ContentApi } from '../content/index'
import { hasAccess, siteOf, whyUnsupported } from './sites'
import type { Action, Snapshot } from './types'

export class PageError extends Error {}

const LOAD_TIMEOUT_MS = 15_000
const SETTLE_MS = 400 // time for a click to start a navigation, and for scripts to draw

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function waitUntilLoaded(tabId: number): Promise<void> {
  const deadline = Date.now() + LOAD_TIMEOUT_MS
  await sleep(SETTLE_MS)
  while (Date.now() < deadline) {
    const tab = await getTab(tabId)
    if (tab.status === 'complete') break
    await sleep(100)
  }
  // After a timeout we continue with what has loaded so far.
  await sleep(SETTLE_MS / 2)
}

async function getTab(tabId: number): Promise<chrome.tabs.Tab> {
  return chrome.tabs.get(tabId).catch(() => {
    throw new PageError('The tab was closed.')
  })
}

export interface Seen {
  snapshot: Snapshot
  documentId: string
}

export async function readPage(tabId: number): Promise<Seen> {
  const tab = await getTab(tabId)
  const problem = whyUnsupported(tab.url)
  if (problem) throw new PageError(problem)
  if (!(await hasAccess(tab.url))) {
    throw new PageError(`The page is now on ${siteOf(tab.url)?.host}, which the user has not allowed.`)
  }
  try {
    const [injected] = await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
    const documentId = injected!.documentId
    // Same document for both calls: if the page navigates in between, this throws.
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      func: (max: number) =>
        (globalThis as { __browseAgent?: ContentApi }).__browseAgent!.takeSnapshot(max),
      args: [config.pageTextChars],
    })
    if (!result?.result) throw new Error('no snapshot')
    const snapshot = result.result as Snapshot
    // The tab may have moved after the check above; judge the page we really read.
    if (!(await hasAccess(snapshot.url))) throw new Error('not allowed')
    return { snapshot, documentId }
  } catch {
    throw new PageError('The page could not be read. It may have failed to load.')
  }
}

/** Performs one action and returns the new page. Throws PageError with a clear message. */
export async function perform(tabId: number, action: Action, documentId: string | null): Promise<Seen> {
  if (action.name === 'navigate') {
    if (whyUnsupported(action.url)) throw new PageError('This address cannot be opened.')
    if (!(await hasAccess(action.url))) {
      throw new PageError(`The user has not allowed ${siteOf(action.url)?.host}.`)
    }
    await getTab(tabId)
    await chrome.tabs.update(tabId, { url: action.url })
    await waitUntilLoaded(tabId)
  } else if (action.name !== 'read_page') {
    await performInPage(tabId, action, documentId)
    await waitUntilLoaded(tabId)
  }
  return readPage(tabId)
}

async function performInPage(tabId: number, action: Action, documentId: string | null): Promise<void> {
  const tab = await getTab(tabId)
  if (!(await hasAccess(tab.url))) throw new PageError('The user has not allowed this page.')
  if (!documentId) throw new PageError('The page has changed. Read it again first.')
  let results
  try {
    results = await chrome.scripting.executeScript({
      // Exactly the document the snapshot came from. If the page has navigated since, Chrome
      // refuses, so an approval can never hit a different page.
      target: { tabId, documentIds: [documentId] },
      func: (a: Action) => (globalThis as { __browseAgent?: ContentApi }).__browseAgent?.execute(a),
      args: [action],
    })
  } catch {
    throw new PageError('The page has changed since it was read. Nothing was done.')
  }
  const outcome = results[0]?.result
  // No result: the click itself replaced the page before the answer came back.
  if (outcome && !outcome.ok) throw new PageError(outcome.error ?? 'The action failed.')
}
