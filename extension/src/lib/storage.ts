/** Lets supabase-js keep its session in chrome.storage instead of window.localStorage,
 *  so the service worker can read the same session later. */
export const chromeStorage = {
  async getItem(key: string): Promise<string | null> {
    const value = (await chrome.storage.local.get(key))[key]
    return typeof value === 'string' ? value : null
  },
  async setItem(key: string, value: string): Promise<void> {
    await chrome.storage.local.set({ [key]: value })
  },
  async removeItem(key: string): Promise<void> {
    await chrome.storage.local.remove(key)
  },
}
