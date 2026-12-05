import { type FormEvent, useEffect, useState } from 'react'
import { hostsFromOrigins, siteOf } from '../agent/sites'
import { checkSettings, COST_RANGE, loadSettings, parseSettings, saveSettings, STEP_RANGE } from '../lib/settings'

const input = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm'
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-100'

export function SettingsPanel() {
  return (
    <div className="space-y-6">
      <Allowlist />
      <Limits />
    </div>
  )
}

/** The allowlist is Chrome's list of sites the extension may access. Chrome enforces it. */
function Allowlist() {
  const [origins, setOrigins] = useState<string[]>([])
  const [newSite, setNewSite] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    const refresh = async () => setOrigins((await chrome.permissions.getAll()).origins ?? [])
    void refresh()
    chrome.permissions.onAdded.addListener(refresh)
    chrome.permissions.onRemoved.addListener(refresh)
    return () => {
      chrome.permissions.onAdded.removeListener(refresh)
      chrome.permissions.onRemoved.removeListener(refresh)
    }
  }, [])

  async function add(event: FormEvent) {
    event.preventDefault()
    const text = newSite.trim()
    const site = siteOf(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
    if (!site || !text) return setMessage('Enter a website, for example shop.example.com')
    // The first await: Chrome shows its prompt only directly after a click.
    const granted = await chrome.permissions.request({ origins: [site.pattern] }).catch(() => false)
    setMessage(granted ? `Added ${site.host}.` : `${site.host} was not added.`)
    if (granted) setNewSite('')
  }

  async function remove(host: string) {
    const matching = origins.filter((origin) => hostsFromOrigins([origin])[0] === host)
    const removed = await chrome.permissions.remove({ origins: matching }).catch(() => false)
    setMessage(removed ? `Removed ${host}.` : `${host} was allowed when the extension was installed and cannot be removed here.`)
  }

  const hosts = hostsFromOrigins(origins)
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">Allowed websites</h2>
        <p className="text-xs text-slate-600">
          The agent works freely only on these sites. Anything else needs your approval first.
        </p>
      </div>
      <ul className="space-y-1" data-testid="allowlist">
        {hosts.length === 0 && <li className="text-sm text-slate-600">No websites yet.</li>}
        {hosts.map((host) => (
          <li key={host} className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm">
            <span className="break-all">{host}</span>
            <button type="button" className="text-xs font-medium text-red-800 underline" onClick={() => remove(host)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex gap-2">
        <label className="sr-only" htmlFor="new-site">Website to allow</label>
        <input id="new-site" className={input.replace('mt-1 ', '')} placeholder="shop.example.com" value={newSite} onChange={(e) => setNewSite(e.target.value)} />
        <button type="submit" className={button}>Add</button>
      </form>
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    </section>
  )
}

function Limits() {
  const [steps, setSteps] = useState('')
  const [cost, setCost] = useState('')
  const [message, setMessage] = useState('')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    void loadSettings().then((saved) => {
      setSteps(saved.maxSteps?.toString() ?? '')
      setCost(saved.maxCostUsd ?? '')
      setLoaded(true)
    })
  }, [])

  // Shown only once loaded, so the saved values never overwrite what the user is typing.
  if (!loaded) return null

  async function save(event: FormEvent) {
    event.preventDefault()
    const problem = checkSettings(steps, cost)
    if (problem) return setMessage(problem)
    await saveSettings(parseSettings(steps, cost))
    setMessage('Saved. New runs use these limits.')
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">Limits per run</h2>
        <p className="text-xs text-slate-600">Empty means the server's default. The server may lower them.</p>
      </div>
      <label className="block text-sm">
        Max steps ({STEP_RANGE.min}–{STEP_RANGE.max})
        <input className={input} inputMode="numeric" value={steps} onChange={(e) => setSteps(e.target.value)} placeholder="15" />
      </label>
      <label className="block text-sm">
        Max cost in US dollars ({COST_RANGE.min}–{COST_RANGE.max})
        <input className={input} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.50" />
      </label>
      <button type="submit" className={button}>Save limits</button>
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    </form>
  )
}
