// Service worker: receives commands from the side panel and drives the run (agent/driver.ts).
import { approve, open, resume, start, stop, wake } from './agent/driver'
import { loadRun, saveRun } from './agent/state'
import { type Command, isActive } from './agent/types'

// By default content scripts can read storage.local, and our login session
// lives there. Restrict it to the extension's own pages.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(console.error)

// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)

async function handle(command: Command): Promise<void> {
  switch (command.type) {
    case 'start':
      return start(command.task, command.tabId)
    case 'approve':
      return approve(command.actionId, command.approved, command.note)
    case 'stop':
      return stop()
    case 'resume':
      return resume()
    case 'wake':
      return wake()
    case 'open':
      return open(command.view, command.tabId)
    case 'clear': {
      const run = await loadRun()
      if (run && !isActive(run.phase)) await saveRun(null)
    }
  }
}

chrome.runtime.onMessage.addListener((command: Command, sender, sendResponse) => {
  // Only our own pages may give commands. A content script has the web page's URL here, so a
  // page that took over our content script could still not approve anything.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return
  handle(command).catch(console.error)
  sendResponse(true) // answer now: a run takes far longer than one message may
})
