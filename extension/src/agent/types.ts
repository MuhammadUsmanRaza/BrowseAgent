// Shapes shared by the content script, the service worker and the side panel.
// The first half mirrors backend/app/agent/models.py.

export interface SnapshotElement {
  id: number
  role: string
  name: string
  type: string | null
  href: string | null
  submits_form: boolean
  autocomplete: string | null // e.g. "cc-number": tells the backend what a field is for
  search: boolean // inside the page's search area (role=search)
}

export interface Snapshot {
  url: string
  title: string
  text: string
  elements: SnapshotElement[]
}

export type Action =
  | { name: 'navigate'; url: string }
  | { name: 'click'; element_id: number }
  | { name: 'type'; element_id: number; text: string }
  | { name: 'scroll'; direction: 'up' | 'down' }
  | { name: 'read_page' }

export interface Observation {
  action_id: string
  ok: boolean
  error: string | null
  snapshot: Snapshot | null
}

export interface Table {
  columns: string[]
  rows: string[][]
}

export interface Next {
  type: 'observe' | 'action' | 'approval_required' | 'final' | 'retry'
  action_id: string | null
  action: Action | null
  reason: string | null
  target: string | null
  opens: string | null
  status: string | null
  summary: string | null
  table: Table | null
}

export interface RunEvent {
  type: 'observation' | 'decision' | 'result' | 'refused' | 'warning' | 'extracted' | 'approval' | 'final'
  step?: number
  ok?: boolean
  error?: string | null
  url?: string | null
  title?: string | null
  elements?: number
  thinking?: string
  text?: string
  action?: { name: string; input: Record<string, unknown> } | null
  target?: string | null
  reason?: string
  approved?: boolean
  note?: string | null
  status?: string
  summary?: string
  cost_usd?: string
  seconds?: number
  table?: Table // extracted
}

export interface RunView {
  run_id: string
  task: string
  status: string
  busy: boolean
  cost_usd: string
  steps_used: number
  max_steps: number
  max_cost_usd: string
  notes: string[]
  events: RunEvent[]
  next: Next
}

/** One line of GET /runs. */
export interface RunSummary {
  run_id: string
  task: string
  status: string
  cost_usd: string
  created_at: string
  updated_at: string
}

export type Phase = 'starting' | 'thinking' | 'acting' | 'approval' | 'paused' | 'stopped' | 'done'

/** The current run, kept in chrome.storage.session so it survives the worker being shut down. */
export interface RunState {
  task: string
  tabId: number
  runId: string | null
  phase: Phase
  message: string // why it is paused or stopped
  view: RunView | null
  documentId: string | null // the page document the latest snapshot came from
  executing: string | null // action_id, written BEFORE acting: never act twice on one id
}

export const isActive = (phase: Phase) => ['starting', 'thinking', 'acting'].includes(phase)

// Side panel -> service worker
export type Command =
  | { type: 'start'; task: string; tabId: number }
  | { type: 'approve'; actionId: string; approved: boolean; note: string }
  | { type: 'stop' }
  | { type: 'resume' } // continue a paused run
  | { type: 'wake' } // Chrome may have shut the worker down in the middle of a run
  | { type: 'clear' }
  | { type: 'open'; view: RunView; tabId: number } // reopen a run from the history
