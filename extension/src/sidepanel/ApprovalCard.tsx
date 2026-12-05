import { useState } from 'react'
import { siteOf } from '../agent/sites'
import type { Next } from '../agent/types'
import { send } from './useRun'

export function ApprovalCard({ next }: { next: Next }) {
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const site = siteOf(next.opens ?? undefined)

  async function answer(approved: boolean) {
    // Opening another website also needs Chrome's permission for it. First await, see AgentPanel.
    if (approved && site) {
      const allowed = await chrome.permissions.request({ origins: [site.pattern] }).catch(() => false)
      if (!allowed) return setError(`Chrome has no permission for ${site.host}, so nothing was approved.`)
    }
    setSent(true)
    await send({ type: 'approve', actionId: next.action_id!, approved, note: note.trim() })
  }

  return (
    <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4" data-testid="approval">
      <p className="text-sm font-semibold">Allow this action?</p>
      <p className="mt-1 text-sm break-words">{next.reason}</p>
      {next.action?.name === 'type' && (
        <p className="mt-2 rounded bg-white px-2 py-1 text-sm whitespace-pre-wrap break-words">{next.action.text}</p>
      )}
      {next.opens && <p className="mt-2 text-xs break-all">{next.opens}</p>}
      <label className="mt-3 block text-xs">
        Note to the agent (optional)
        <input
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={sent} onClick={() => answer(true)} className="flex-1 rounded-lg bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60">
          Approve
        </button>
        <button type="button" disabled={sent} onClick={() => answer(false)} className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-60">
          Decline
        </button>
      </div>
    </div>
  )
}
