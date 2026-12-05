const SECRET_MESSAGE =
  'VITE_SUPABASE_PUBLISHABLE_KEY is a SECRET key. Use the publishable key (sb_publishable_...).'

/** Returns an error message if the value is a secret key, which must never ship. */
export function findConfigProblem(supabaseKey: string | undefined): string | null {
  if (!supabaseKey) return null // reported in the side panel instead
  if (supabaseKey.startsWith('sb_secret_')) return SECRET_MESSAGE
  // Legacy keys are JWTs: look inside for the service_role role.
  const payload = supabaseKey.split('.')[1]
  if (payload) {
    try {
      const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
      if (claims.role === 'service_role') return SECRET_MESSAGE
    } catch {
      return 'VITE_SUPABASE_PUBLISHABLE_KEY is not a valid key.'
    }
  }
  return null
}
