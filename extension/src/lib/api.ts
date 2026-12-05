import type { Next, Observation, RunSummary, RunView } from '../agent/types'
import { config } from './config'
import type { UserSettings } from './settings'

export class ApiError extends Error {
  /** HTTP status, or 0 when the server could not be reached in time. */
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface Options {
  token?: string
  body?: unknown // present = POST
  timeoutMs?: number
}

async function call<T>(path: string, { token, body, timeoutMs = 8000 }: Options = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(config.apiUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the backend.')
  }
  const reply = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = typeof reply?.detail === 'string' ? reply.detail : 'Request failed'
    throw new ApiError(response.status, `${detail} (${response.status})`)
  }
  if (reply === null) throw new ApiError(response.status, 'The backend sent an unreadable reply.')
  return reply as T
}

export interface Me {
  id: string
  email: string | null
}

export async function getHealth(): Promise<void> {
  const body = await call<{ status?: string }>('/health')
  // Guards against some other app answering on the same port.
  if (body.status !== 'ok') throw new ApiError(200, 'This server is not the BrowseAgent backend.')
}

export const getMe = (token: string) => call<Me>('/me', { token })

// ---------- runs ----------

export const createRun = (token: string, task: string, allowedHosts: string[], limits: UserSettings) =>
  call<{ run_id: string }>('/runs', {
    token,
    body: { task, allowed_hosts: allowedHosts, max_steps: limits.maxSteps, max_cost_usd: limits.maxCostUsd },
    timeoutMs: 20_000,
  })

export const listRuns = (token: string, limit = 50) => call<RunSummary[]>(`/runs?limit=${limit}`, { token })

/** Stop on the server too: no model call is made for this run afterwards. */
export const cancelRun = (token: string, runId: string) =>
  call<Next>(`/runs/${runId}/cancel`, { token, body: {} })

export const getRun = (token: string, runId: string) => call<RunView>(`/runs/${runId}`, { token })

export const sendStep = (token: string, runId: string, observation: Observation) =>
  call<Next>(`/runs/${runId}/step`, { token, body: { observation }, timeoutMs: config.stepTimeoutMs })

export const approveRun = (
  token: string,
  runId: string,
  actionId: string,
  approved: boolean,
  note: string,
) =>
  call<Next>(`/runs/${runId}/approval`, {
    token,
    body: { action_id: actionId, approved, note: note || null },
    timeoutMs: config.stepTimeoutMs,
  })
