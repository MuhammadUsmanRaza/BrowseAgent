import { useCallback, useEffect, useState } from 'react'
import { siteOf } from '../agent/sites'
import { isActive, type RunSummary } from '../agent/types'
import { ApiError, getRun, listRuns } from '../lib/api'
import { supabase } from '../lib/supabase'
import { useActiveTab } from './useActiveTab'
import { send, useRun } from './useRun'

const STATUS: Record<string, string> = {
  active: 'Unfinished',
  finished: 'Finished',
  stopped: 'Stopped',
  max_steps: 'Step limit reached',
  max_cost: 'Cost limit reached',
}

async function accessToken(): Promise<string> {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token
  if (!token) throw new ApiError(401, 'You are signed out.')
  return token
}

/** The user's runs from the backend. Opening one shows it; an unfinished one continues. */
export function HistoryPanel({ onOpened }: { onOpened: () => void }) {
  const run = useRun()
  const tab = useActiveTab()
  const [runs, setRuns] = useState<RunSummary[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      setRuns(await listRuns(await accessToken()))
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : 'Could not load the history.')
    }
  }, [])
  useEffect(() => void load(), [load])

  const busy = run ? isActive(run.phase) || run.phase === 'approval' : false
  const site = siteOf(tab?.url)

  async function open(summary: RunSummary) {
    setError('')
    try {
      const view = await getRun(await accessToken(), summary.run_id)
      await send({ type: 'open', view, tabId: tab?.id ?? -1 })
      onOpened()
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : 'Could not open the run.')
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">History</h2>
        <button type="button" className="text-xs font-medium underline" onClick={load}>Refresh</button>
      </div>
      {busy && <p className="text-xs text-slate-600">Finish or stop the current run to open another one.</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {runs?.length === 0 && <p className="text-sm text-slate-600">No runs yet.</p>}
      <ul className="space-y-2" data-testid="history">
        {runs?.map((item) => {
          const unfinished = item.status === 'active'
          // An unfinished run continues in the current tab, so it must be a normal web page.
          const blocked = busy || (unfinished && !site)
          return (
            <li key={item.run_id} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
              <p className="break-words font-medium">{item.task}</p>
              <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-600">
                <span>
                  {STATUS[item.status] ?? 'Ended early'} · {new Date(item.created_at).toLocaleString()} · $
                  {Number(item.cost_usd).toFixed(4)}
                </span>
                <button
                  type="button"
                  disabled={blocked}
                  title={blocked && unfinished && !site ? 'Open a normal web page first.' : undefined}
                  onClick={() => open(item)}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-50"
                >
                  {unfinished ? 'Continue' : 'Open'}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
