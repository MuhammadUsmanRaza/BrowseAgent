import { useState } from 'react'
import { config, isConfigured } from '../lib/config'
import { Account } from './Account'
import { AgentPanel } from './AgentPanel'
import { HistoryPanel } from './HistoryPanel'
import { SettingsPanel } from './SettingsPanel'
import { LoginForm } from './LoginForm'
import { type BackendState, useBackend } from './useBackend'
import { useSession } from './useSession'

const badges = {
  checking: { label: 'Checking…', dot: 'bg-slate-400' },
  connected: { label: 'Connected', dot: 'bg-emerald-600' },
  offline: { label: 'Offline', dot: 'bg-red-600' },
}

function StatusBadge({ status }: { status: BackendState['status'] }) {
  const { label, dot } = badges[status]
  return (
    <span role="status" className="flex items-center gap-2 text-xs font-medium text-slate-700">
      <span className={`size-2 rounded-full ${dot}`} aria-hidden="true" />
      {label}
    </span>
  )
}

const VIEWS = { task: 'Task', history: 'History', settings: 'Settings' } as const
type View = keyof typeof VIEWS

export function App() {
  const { state, retry } = useBackend()
  const session = useSession()
  const [view, setView] = useState<View>('task')
  const online = state.status === 'connected'

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
        <span className="font-semibold">BrowseAgent</span>
        <StatusBadge status={state.status} />
      </header>

      {state.status === 'offline' && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <p>{state.message}</p>
          <p className="mt-1 break-all text-xs">{config.apiUrl}</p>
          <button type="button" onClick={retry} className="mt-2 font-medium underline">
            Try again
          </button>
        </div>
      )}

      <main className="p-4">
        {!isConfigured && (
          <p className="text-sm">
            Setup needed: copy <code>extension/.env.example</code> to <code>extension/.env</code>,
            add your Supabase values, then run <code>npm run build</code> and reload the extension.
          </p>
        )}
        {isConfigured && session === undefined && <p className="text-sm">Loading…</p>}
        {isConfigured && session === null && <LoginForm />}
        {session && (
          <div className="space-y-6">
            <nav className="flex gap-1 rounded-lg bg-slate-200 p-1" aria-label="Sections">
              {(Object.keys(VIEWS) as View[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-current={view === key ? 'page' : undefined}
                  onClick={() => setView(key)}
                  className={`flex-1 rounded-md px-2 py-1 text-sm font-medium ${view === key ? 'bg-white shadow-sm' : 'text-slate-700 hover:bg-slate-100'}`}
                >
                  {VIEWS[key]}
                </button>
              ))}
            </nav>
            {view === 'task' && <AgentPanel online={online} />}
            {view === 'history' && <HistoryPanel onOpened={() => setView('task')} />}
            {view === 'settings' && <SettingsPanel />}
            <Account session={session} online={online} />
          </div>
        )}
      </main>
    </div>
  )
}
