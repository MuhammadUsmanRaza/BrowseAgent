// Public build-time settings (see .env.example). Nothing here is secret.
const env = import.meta.env

export const config = {
  apiUrl: String(env.VITE_API_URL ?? 'http://127.0.0.1:8000').replace(/\/+$/, ''),
  supabaseUrl: String(env.VITE_SUPABASE_URL ?? ''),
  supabaseKey: String(env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ''),
  // Page text per snapshot. About 4 characters are one token. The backend accepts up to 20000.
  pageTextChars: Math.min(Number(env.VITE_PAGE_TEXT_CHARS ?? 8000) || 8000, 19_000),
  // Must stay under 30 s: Chrome shuts the service worker down if a fetch takes longer.
  stepTimeoutMs: Math.min(Number(env.VITE_STEP_TIMEOUT_MS ?? 25_000) || 25_000, 25_000),
}

export const isConfigured = Boolean(config.supabaseUrl && config.supabaseKey)
