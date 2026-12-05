// The current run in chrome.storage.session: in memory, never on disk, invisible to web pages.
import type { RunState } from './types'

const KEY = 'run'

export async function loadRun(): Promise<RunState | null> {
  return ((await chrome.storage.session.get(KEY))[KEY] as RunState | undefined) ?? null
}

export async function saveRun(run: RunState | null): Promise<void> {
  if (run) await chrome.storage.session.set({ [KEY]: run })
  else await chrome.storage.session.remove(KEY)
}

// Read-change-write takes two calls. Run updates one after another, or a Stop could be
// overwritten by an update that read the state just before it.
let queue: Promise<unknown> = Promise.resolve()

export function updateRun(change: Partial<RunState>): Promise<void> {
  const task = queue.then(async () => {
    const run = await loadRun()
    if (!run) return
    // Once stopped, a run stays stopped, whatever the loop was still doing.
    if (run.phase === 'stopped') delete change.phase
    await saveRun({ ...run, ...change })
  })
  queue = task.catch(() => undefined)
  return task
}

export function onRunChange(listener: (run: RunState | null) => void): () => void {
  const handle = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'session' && KEY in changes) {
      listener((changes[KEY]!.newValue as RunState | undefined) ?? null)
    }
  }
  chrome.storage.onChanged.addListener(handle)
  return () => chrome.storage.onChanged.removeListener(handle)
}
