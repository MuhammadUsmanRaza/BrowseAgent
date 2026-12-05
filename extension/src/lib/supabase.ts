import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config, isConfigured } from './config'
import { chromeStorage } from './storage'

// null when .env is missing: the UI then shows setup help instead of crashing.
export const supabase: SupabaseClient | null = isConfigured
  ? createClient(config.supabaseUrl, config.supabaseKey, {
      auth: {
        storage: chromeStorage,
        persistSession: true,
        // The service worker has no window; it refreshes when it needs a token.
        autoRefreshToken: typeof window !== 'undefined',
        detectSessionInUrl: false, // we never log in through URL redirects
        // Side panel and service worker share one session. Without a lock both could use the
        // same refresh token, which may only be used once.
        lock: (name, _timeout, fn) => navigator.locks.request(name, fn),
      },
    })
  : null
