import { useEffect, useState } from 'react'
import { loadRun, onRunChange } from '../agent/state'
import { type Command, isActive, type RunState } from '../agent/types'

export const send = (command: Command) => chrome.runtime.sendMessage(command)

/** The current run, live. undefined = loading, null = none. */
export function useRun(): RunState | null | undefined {
  const [run, setRun] = useState<RunState | null | undefined>(undefined)

  useEffect(() => {
    void loadRun().then(setRun)
    return onRunChange(setRun)
  }, [])

  // While a run is working, nudge the worker in case Chrome shut it down. It ignores this
  // when it is already running.
  const working = run ? isActive(run.phase) : false
  useEffect(() => {
    if (!working) return
    void send({ type: 'wake' })
    const timer = setInterval(() => void send({ type: 'wake' }), 5000)
    return () => clearInterval(timer)
  }, [working])

  return run
}
