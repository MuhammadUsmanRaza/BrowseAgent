// The user's limits, kept in chrome.storage.local (only extension pages can read it).
// Empty = use the server's defaults. The server also lowers them to its own maximum.

export interface UserSettings {
  maxSteps: number | null
  maxCostUsd: string | null // "0.50": dollars as text, exactly as the backend takes them
}

const KEY = 'settings'
export const EMPTY: UserSettings = { maxSteps: null, maxCostUsd: null }
export const STEP_RANGE = { min: 1, max: 50 }
export const COST_RANGE = { min: 0.01, max: 5 }

/** A problem with the form values, or null when they can be saved. */
export function checkSettings(steps: string, cost: string): string | null {
  if (steps.trim()) {
    const n = Number(steps)
    if (!Number.isInteger(n) || n < STEP_RANGE.min || n > STEP_RANGE.max) {
      return `Max steps must be a whole number from ${STEP_RANGE.min} to ${STEP_RANGE.max}.`
    }
  }
  if (cost.trim()) {
    const ok = /^\d+(\.\d{1,2})?$/.test(cost.trim())
    const n = Number(cost)
    if (!ok || n < COST_RANGE.min || n > COST_RANGE.max) {
      return `Max cost must be between $${COST_RANGE.min} and $${COST_RANGE.max}, in cents at most.`
    }
  }
  return null
}

export function parseSettings(steps: string, cost: string): UserSettings {
  return {
    maxSteps: steps.trim() ? Number(steps) : null,
    maxCostUsd: cost.trim() ? Number(cost).toFixed(2) : null,
  }
}

export async function loadSettings(): Promise<UserSettings> {
  const saved = (await chrome.storage.local.get(KEY))[KEY] as Partial<UserSettings> | undefined
  return { ...EMPTY, ...saved }
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  await chrome.storage.local.set({ [KEY]: settings })
}
