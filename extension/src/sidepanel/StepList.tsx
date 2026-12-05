import type { RunEvent } from '../agent/types'

/** Every step, live: what the agent saw, what it decided, what happened. */
export function StepList({ events }: { events: RunEvent[] }) {
  return (
    <ol className="space-y-2" data-testid="steps">
      {events
        .filter((event) => event.type !== 'final')
        .map((event, index) => (
          <li key={index} className={`rounded-lg border px-3 py-2 text-sm ${TONE[event.type] ?? TONE.default}`}>
            <p className="text-xs font-medium text-slate-500">{heading(event)}</p>
            <p className="break-words">{describeEvent(event)}</p>
            {event.type === 'extracted' && event.table && (
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer">Rows</summary>
                <table className="mt-1 text-left">
                  <thead>
                    <tr>{event.table.columns.map((c, i) => <th key={i} className="pr-2 font-medium">{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {event.table.rows.map((row, i) => (
                      <tr key={i}>{row.map((cell, j) => <td key={j} className="pr-2">{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            {event.thinking && (
              <details className="mt-1 text-xs text-slate-600">
                <summary className="cursor-pointer">Reasoning</summary>
                <p className="mt-1 whitespace-pre-wrap break-words">{event.thinking}</p>
              </details>
            )}
          </li>
        ))}
    </ol>
  )
}

// Safety events stand out, so the user sees what was blocked or looked suspicious.
const TONE: Record<string, string> = {
  warning: 'border-amber-400 bg-amber-50',
  refused: 'border-red-300 bg-red-50',
  default: 'border-slate-200 bg-white',
}

function heading(event: RunEvent): string {
  switch (event.type) {
    case 'observation':
      return 'Saw'
    case 'decision':
      return `Step ${event.step} · decided`
    case 'approval':
      return 'You'
    case 'refused':
      return 'Blocked by a safety rule'
    case 'warning':
      return 'Warning'
    case 'extracted':
      return 'Extracted'
    default:
      return 'Result'
  }
}

// React escapes all of this text, so page content can never become HTML here.
function describeEvent(event: RunEvent): string {
  switch (event.type) {
    case 'observation': {
      const page = event.url ? `${event.title || event.url} (${event.elements} elements)` : ''
      return event.ok ? page : `Failed: ${event.error}${page ? `. Now on: ${page}` : ''}`
    }
    case 'decision':
      return describeAction(event) || event.text || 'No action'
    case 'approval':
      return `${event.approved ? 'Approved' : 'Declined'}${event.note ? `: ${event.note}` : ''}`
    case 'refused':
      return event.reason ?? ''
    case 'warning':
      return event.text ?? ''
    case 'extracted':
      return `${event.table?.rows.length ?? 0} rows from ${event.url}`
    default:
      return event.text ?? ''
  }
}

function describeAction(event: RunEvent): string {
  if (!event.action) return ''
  const { name, input } = event.action
  const target = event.target ? `"${event.target}"` : `element [${String(input.element_id)}]`
  switch (name) {
    case 'navigate':
      return `Open ${String(input.url)}`
    case 'click':
      return `Click ${target}`
    case 'type':
      return `Type "${String(input.text)}" into ${target}`
    case 'scroll':
      return `Scroll ${String(input.direction)}`
    case 'read_page':
      return 'Read the page'
    case 'extract':
      return `Extract: ${String(input.schema_description)}`
    case 'save_note':
      return `Note: ${String(input.text)}`
    case 'finish':
      return 'Finish'
    default:
      return name
  }
}
