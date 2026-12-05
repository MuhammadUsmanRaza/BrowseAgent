import { useCallback, useEffect, useState } from 'react'
import { ApiError, getHealth } from '../lib/api'

export type BackendState =
  | { status: 'checking' }
  | { status: 'connected' }
  | { status: 'offline'; message: string }

const POLL_MS = 10_000

/** Calls GET /health now and every 10 seconds. */
export function useBackend() {
  const [state, setState] = useState<BackendState>({ status: 'checking' })

  const check = useCallback(async () => {
    try {
      await getHealth()
      setState({ status: 'connected' })
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Unexpected error.'
      setState({ status: 'offline', message })
    }
  }, [])

  useEffect(() => {
    void check()
    const timer = setInterval(check, POLL_MS)
    return () => clearInterval(timer)
  }, [check])

  const retry = () => {
    setState({ status: 'checking' })
    void check()
  }

  return { state, retry }
}
