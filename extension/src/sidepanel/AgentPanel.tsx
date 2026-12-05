import { type FormEvent, useState } from 'react'
import { siteOf, whyUnsupported } from '../agent/sites'
import { isActive, type RunState } from '../agent/types'
import { config } from '../lib/config'
import { ApprovalCard } from './ApprovalCard'
import { ResultTable } from './ResultTable'
import { StepList } from './StepList'
import { useActiveTab } from './useActiveTab'
import { send, useRun } from './useRun'

const primary =
  'rounded-lg bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60'
const secondary =
  'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-100'

export function AgentPanel({ online }: { online: boolean }) {
  const run = useRun()
  if (run === undefined) return null
  return run ? <CurrentRun run={run} /> : <NewTask online={online} />
}

function NewTask({ online }: { online: boolean }) {
  const tab = useActiveTab()
  const [task, setTask] = useState('')
  const [error, setError] = useState('')
  const site = siteOf(tab?.url)
  const unsupported = tab ? whyUnsupported(tab.url) : null

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!site || tab?.id === undefined) return
    setError('')
    // Must be the first await: Chrome only shows its prompt directly after a click.
    const allowed = await chrome.permissions.request({ origins: [site.pattern] }).catch(() => false)
    if (!allowed) return setError(`BrowseAgent needs your permission to work on ${site.host}.`)
    await send({ type: 'start', task: task.trim(), tabId: tab.id })
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm font-medium">
        What should I do?
        <textarea
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20"
          rows={4}
          maxLength={4000}
          required
          placeholder="Find the price of the Pro plan"
          value={task}
          onChange={(e) => setTask(e.target.value)}
        />
      </label>
      {unsupported ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">{unsupported}</p>
      ) : (
        site && <p className="text-xs text-slate-600">Starts on {site.host}, in the current tab.</p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}
      <button type="submit" className={`w-full ${primary}`} disabled={!online || !site || !!unsupported || !task.trim()}>
        Start
      </button>
      <p className="text-xs text-slate-600">
        Your task and the text of the pages it works on are sent to the BrowseAgent server and to
        Anthropic's Claude AI. Field contents and passwords are not.{' '}
        <a className="underline" href={`${config.apiUrl}/privacy`} target="_blank" rel="noreferrer">
          Privacy policy
        </a>
      </p>
    </form>
  )
}

const phaseText: Record<RunState['phase'], string> = {
  starting: 'Starting…',
  thinking: 'Thinking…',
  acting: 'Working on the page…',
  approval: 'Waiting for your approval',
  paused: 'Paused',
  stopped: 'Stopped',
  done: 'Finished',
}

function CurrentRun({ run }: { run: RunState }) {
  const next = run.view?.next
  const final = next?.type === 'final' ? next : null

  return (
    <section className="space-y-4">
      <div>
        <p className="text-xs text-slate-500">Task</p>
        <p className="text-sm font-medium break-words">{run.task}</p>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm" data-testid="phase" role="status">
          {phaseText[run.phase]}
        </p>
        {run.phase !== 'done' && run.phase !== 'stopped' && (
          <button type="button" className="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800" onClick={() => send({ type: 'stop' })}>
            Stop
          </button>
        )}
      </div>

      {run.message && (
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
          {run.message}
        </p>
      )}
      {run.phase === 'paused' && (
        <button type="button" className={`w-full ${primary}`} onClick={() => send({ type: 'resume' })}>
          Continue
        </button>
      )}

      {run.phase === 'approval' && next && <ApprovalCard key={next.action_id} next={next} />}

      {run.phase === 'done' && final && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 p-4" data-testid="result">
          <p className="text-xs text-teal-900">{final.status === 'finished' ? 'Result' : 'Ended early'}</p>
          <p className="mt-1 text-sm whitespace-pre-wrap break-words">{final.summary}</p>
          {final.table && <ResultTable table={final.table} task={run.task} />}
        </div>
      )}

      {run.view && <StepList events={run.view.events} />}
      {run.view && (
        <p className="text-xs text-slate-500">
          {run.view.steps_used} of {run.view.max_steps} steps · ${Number(run.view.cost_usd).toFixed(4)} of $
          {Number(run.view.max_cost_usd).toFixed(2)}
        </p>
      )}
      {!isActive(run.phase) && run.phase !== 'approval' && (
        <button type="button" className={`w-full ${secondary}`} onClick={() => send({ type: 'clear' })}>
          New task
        </button>
      )}
    </section>
  )
}
