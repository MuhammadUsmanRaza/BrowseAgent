// Drives a run from the service worker: observe -> ask the backend -> act -> repeat.
//
// Two facts about MV3 shape this file:
//  - Chrome may shut the worker down at any time, so all state is in storage (state.ts).
//  - Chrome kills a worker whose fetch takes over 30 s, and a model step can take longer. So we
//    give up waiting early and then poll GET /runs/{id}. The server is the source of truth.
import { ApiError, approveRun, cancelRun, createRun, getRun, sendStep } from '../lib/api'
import { loadSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import { PageError, perform, readPage } from './browser'
import { allowedHosts } from './sites'
import { loadRun, saveRun, updateRun } from './state'
import { type Action, isActive, type Next, type Observation, type RunState, type RunView } from './types'

const POLL_MS = 1500
const MAX_POLLS = 200 // about 5 minutes
const MAX_FAILURES = 4

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

class Stopped extends Error {}
class Paused extends Error {}

let driving = false

async function token(): Promise<string> {
  const session = (await supabase?.auth.getSession())?.data.session
  if (!session) throw new Paused('You are signed out. Sign in, then continue.')
  return session.access_token
}

/** Reads the state again, so that a Stop pressed a moment ago is always noticed. */
async function current(): Promise<RunState> {
  const run = await loadRun()
  if (!run || !isActive(run.phase)) throw new Stopped()
  return run
}

export async function start(task: string, tabId: number): Promise<void> {
  // After Stop, the old loop may still be waiting for its last reply.
  for (let i = 0; driving && i < 400; i++) await sleep(100)
  const old = await loadRun()
  if (driving || (old && (isActive(old.phase) || old.phase === 'approval'))) return
  await saveRun({
    task, tabId, runId: null, phase: 'starting', message: '', view: null, documentId: null, executing: null,
  }) // prettier-ignore
  await drive()
}

/** Reopens a run from the history (the panel loaded `view` with the user's login). */
export async function open(view: RunView, tabId: number): Promise<void> {
  for (let i = 0; driving && i < 400; i++) await sleep(100)
  const old = await loadRun()
  if (driving || (old && (isActive(old.phase) || old.phase === 'approval'))) return
  const { next } = view
  const phase = next.type === 'final' ? 'done' : next.type === 'approval_required' ? 'approval' : 'thinking'
  await saveRun({
    task: view.task, tabId, runId: view.run_id, phase, message: '', view,
    // No document is known: a click or typing approved now fails safely and the model looks again.
    documentId: null,
    // An action handed out before the run was closed may or may not have happened. Never repeat it.
    executing: next.type === 'action' ? next.action_id : null,
  }) // prettier-ignore
  if (phase === 'thinking') await drive()
}

export async function resume(): Promise<void> {
  const run = await loadRun()
  if (!run || driving) return
  if (run.phase !== 'paused') return
  await updateRun({ phase: run.runId ? 'thinking' : 'starting', message: '' })
  await drive()
}

export async function wake(): Promise<void> {
  const run = await loadRun()
  if (run && isActive(run.phase)) await drive()
}

export async function stop(): Promise<void> {
  const run = await loadRun()
  if (!run || run.phase === 'done') return
  await updateRun({ phase: 'stopped', message: 'You stopped this run.' })
  // The extension has stopped already. Tell the server, so a model call that is still running
  // is the last one. If this fails the run is simply left unfinished there.
  if (run.runId) {
    try {
      await cancelRun(await token(), run.runId)
    } catch (error) {
      console.warn('Could not stop the run on the server', error)
    }
  }
}

export async function approve(actionId: string, approved: boolean, note: string): Promise<void> {
  const run = await loadRun()
  const pending = run?.view?.next
  if (driving || run?.phase !== 'approval' || pending?.action_id !== actionId) return
  await updateRun({ phase: 'thinking', message: '' })
  await drive({ actionId, approved, note })
}

type Decision = { actionId: string; approved: boolean; note: string }

async function drive(decision: Decision | null = null): Promise<void> {
  if (driving) return
  driving = true
  // Any extension API call resets Chrome's 30-second idle timer. Only while a run is working.
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000)
  try {
    await loop(decision)
  } catch (error) {
    if (!(error instanceof Stopped)) {
      const known = error instanceof Paused || error instanceof ApiError || error instanceof PageError
      if (!known) console.error(error)
      const message = known ? error.message : 'Something went wrong in the extension.'
      await pauseUnlessStopped(message)
    }
  } finally {
    clearInterval(keepAlive)
    driving = false
  }
}

async function pauseUnlessStopped(message: string): Promise<void> {
  const run = await loadRun()
  if (run && isActive(run.phase)) await updateRun({ phase: 'paused', message })
}

async function loop(firstDecision: Decision | null): Promise<void> {
  let decision = firstDecision
  let lastObservation: Observation | null = null
  let failures = 0

  let run = await current()
  if (!run.runId) {
    const created = await createRun(await token(), run.task, await allowedHosts(), await loadSettings())
    await current()
    await updateRun({ runId: created.run_id, phase: 'thinking' })
  }
  let next = await refresh()

  while (true) {
    run = await current()
    const runId = run.runId!
    let request: (accessToken: string) => Promise<Next>

    if (next.type === 'final') {
      await updateRun({ phase: 'done' })
      return
    } else if (next.type === 'approval_required') {
      if (!decision || decision.actionId !== next.action_id) {
        await updateRun({ phase: 'approval' })
        return
      }
      const { actionId, approved, note } = decision
      request = (t) => approveRun(t, runId, actionId, approved, note)
    } else if (next.type === 'retry') {
      // The server has our last request but could not finish it; its content is not needed.
      request = (t) =>
        sendStep(t, runId, { action_id: 'retry', ok: false, error: 'retry', snapshot: null })
    } else {
      // If the last request never arrived, send the same observation again: do not act twice.
      if (lastObservation?.action_id !== next.action_id) {
        lastObservation = await observe(run, next)
      }
      const observation = lastObservation
      request = (t) => sendStep(t, runId, observation)
    }

    await current()
    await updateRun({ phase: 'thinking' })
    try {
      await request(await token())
      failures = 0
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      // 0: no reply in time. 409: the server is busy or elsewhere. 503: temporary.
      if (![0, 409, 503].includes(error.status)) throw error
      if (error.status === 503 && ++failures >= MAX_FAILURES) throw error
      if (error.status === 503) await sleep(POLL_MS * 2 ** failures)
      if (error.status === 0 && ++failures >= MAX_FAILURES * 2) throw error
    }
    const before = next
    next = await refresh()
    if (next.action_id !== before.action_id || next.type !== before.type) failures = 0
  }
}

/** Waits until the server is not working on the run any more, then shows the new state. */
async function refresh(): Promise<Next> {
  for (let i = 0; i < MAX_POLLS; i++) {
    const run = await current()
    try {
      const view = await getRun(await token(), run.runId!)
      await current()
      await updateRun({ view })
      if (!view.busy) return view.next
    } catch (error) {
      if (!(error instanceof ApiError) || ![0, 503].includes(error.status) || i >= 5) throw error
    }
    await sleep(POLL_MS)
  }
  throw new Paused('The backend is taking too long. Continue to try again.')
}

async function observe(run: RunState, next: Next): Promise<Observation> {
  const id = next.action_id!
  const done = (seen: Awaited<ReturnType<typeof readPage>> | null, error: string | null) => ({
    action_id: id,
    ok: error === null,
    error,
    snapshot: seen?.snapshot ?? null,
  })

  if (next.type === 'observe') {
    // A page we cannot read pauses the run, so the user can open another one and continue.
    const seen = await readPage(run.tabId)
    await updateRun({ documentId: seen.documentId })
    return done(seen, null)
  }

  if (run.executing === id) {
    // The worker was shut down while acting. Doing it again could buy or send twice.
    const seen = await readPage(run.tabId).catch(() => null)
    await updateRun({ documentId: seen?.documentId ?? null })
    return done(seen, 'Interrupted: the action may or may not have happened. Check the page.')
  }

  await updateRun({ phase: 'acting', executing: id })
  await current() // last chance for Stop before something happens on the page
  let error: string | null = null
  let seen = null
  try {
    seen = await perform(run.tabId, next.action as Action, run.documentId)
  } catch (problem) {
    if (!(problem instanceof PageError)) throw problem
    error = problem.message
    seen = await readPage(run.tabId).catch(() => null) // show the model where it is now
  }
  await updateRun({ documentId: seen?.documentId ?? null })
  return done(seen, error)
}
