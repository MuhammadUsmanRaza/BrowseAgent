import { beforeEach, expect, it, vi } from 'vitest'
import { loadRun, saveRun, updateRun } from './state'
import type { RunState } from './types'

const run: RunState = {
  task: 't', tabId: 1, runId: 'r', phase: 'thinking', message: '', view: null, documentId: null, executing: null,
} // prettier-ignore

beforeEach(async () => {
  let store: Record<string, unknown> = {}
  const pause = () => new Promise((done) => setTimeout(done, 1)) // real storage is slow too
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: async () => (await pause(), structuredClone(store)),
        set: async (value: object) => (await pause(), void (store = { ...store, ...value })),
        remove: async () => void (store = {}),
      },
    },
  })
  await saveRun(run)
})

it('keeps a stopped run stopped, whatever the loop still writes', async () => {
  await updateRun({ phase: 'stopped' })
  await updateRun({ phase: 'thinking', documentId: 'd' })
  expect(await loadRun()).toMatchObject({ phase: 'stopped', documentId: 'd' })
})

it('does not lose a Stop that arrives while another update is being written', async () => {
  await Promise.all([updateRun({ executing: 'a' }), updateRun({ phase: 'stopped' }), updateRun({ phase: 'acting' })])
  expect(await loadRun()).toMatchObject({ phase: 'stopped', executing: 'a' })
})

it('ignores updates after the run was cleared', async () => {
  await saveRun(null)
  await updateRun({ phase: 'thinking' })
  expect(await loadRun()).toBeNull()
})
