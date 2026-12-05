import { useEffect, useState } from 'react'

/** The tab the user is looking at. Kept up to date, because chrome.permissions.request must be
 *  called directly in the click handler: there is no time to look the tab up first. */
export function useActiveTab(): chrome.tabs.Tab | null {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null)

  useEffect(() => {
    const update = async () => setTab(await findTab())
    void update()
    const onUpdated = (_id: number, change: { url?: string; status?: string }) => {
      if (change.url || change.status === 'complete') void update()
    }
    chrome.tabs.onActivated.addListener(update)
    chrome.tabs.onUpdated.addListener(onUpdated)
    return () => {
      chrome.tabs.onActivated.removeListener(update)
      chrome.tabs.onUpdated.removeListener(onUpdated)
    }
  }, [])

  return tab
}

async function findTab(): Promise<chrome.tabs.Tab | null> {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
  const own = chrome.runtime.getURL('')
  if (active && !active.url?.startsWith(own)) return active
  // The panel page itself is open as a tab (as in our e2e test): use the last tab before it.
  const tabs = await chrome.tabs.query({ currentWindow: true })
  const others = tabs.filter((tab) => !tab.url?.startsWith(own))
  return others.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0] ?? null
}
