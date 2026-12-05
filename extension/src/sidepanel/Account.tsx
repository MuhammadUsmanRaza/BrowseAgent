import type { Session } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import { ApiError, getMe } from '../lib/api'
import { supabase } from '../lib/supabase'

type Check = { status: 'checking' } | { status: 'verified' } | { status: 'failed'; message: string }

/** Shown when signed in. Sends the token to GET /me so we know the backend accepts it. */
export function Account({ session, online }: { session: Session; online: boolean }) {
  const [check, setCheck] = useState<Check>({ status: 'checking' })
  const token = session.access_token

  useEffect(() => {
    if (!online) return
    let stale = false // ignore the reply if the token changed or the panel closed
    setCheck({ status: 'checking' })
    getMe(token)
      .then(() => !stale && setCheck({ status: 'verified' }))
      .catch((error: unknown) => {
        const message = error instanceof ApiError ? error.message : 'Unexpected error.'
        if (!stale) setCheck({ status: 'failed', message })
      })
    return () => {
      stale = true
    }
  }, [token, online])

  // scope 'local': sign out here only, not on the user's other devices.
  const signOut = () => void supabase?.auth.signOut({ scope: 'local' })

  return (
    <section className="space-y-3 border-t border-slate-200 pt-4">
      <div>
        <p className="text-xs text-slate-500">Signed in as</p>
        <p className="truncate font-medium">{session.user.email}</p>
        <div className="mt-1 text-sm" data-testid="account-check">
          {!online && <p className="text-slate-500">Waiting for the backend…</p>}
          {online && check.status === 'checking' && <p className="text-slate-500">Verifying…</p>}
          {online && check.status === 'verified' && (
            <p className="text-teal-800">✓ Account verified by the backend</p>
          )}
          {online && check.status === 'failed' && (
            <p role="alert" className="text-red-800">
              {check.message}
            </p>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={signOut}
        className="text-sm font-medium text-slate-700 underline hover:text-slate-950"
      >
        Sign out
      </button>
    </section>
  )
}
