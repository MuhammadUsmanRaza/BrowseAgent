/** Permission pattern for a page's site, or null if the agent cannot work there. */
export function siteOf(url: string | undefined): { host: string; pattern: string } | null {
  try {
    const { protocol, hostname } = new URL(url ?? '')
    if (protocol !== 'http:' && protocol !== 'https:') return null
    return { host: hostname, pattern: `${protocol}//${hostname}/*` }
  } catch {
    return null
  }
}

/** Friendly explanation when Chrome does not let extensions work on a page. */
export function whyUnsupported(url: string | undefined): string | null {
  const site = siteOf(url)
  if (!site) return 'BrowseAgent works on normal web pages. Open a website first.'
  const isStore =
    site.host === 'chromewebstore.google.com' ||
    (site.host === 'chrome.google.com' && new URL(url!).pathname.startsWith('/webstore'))
  return isStore ? 'Chrome does not allow extensions to work on the Chrome Web Store.' : null
}

/**
 * The allowlist: exact hosts the user has granted Chrome access to. Chrome keeps the list and
 * enforces it; the backend gets a copy so the agent asks before leaving it.
 */
export function hostsFromOrigins(origins: string[]): string[] {
  const hosts = origins
    .map((origin) => /^(?:https?|\*):\/\/([^/*]+)\/\*?$/.exec(origin)?.[1]) // no wildcards
    .map((host) => host?.toLowerCase().replace(/^\[(.*)\]$/, '$1')) // [::1] -> ::1
    .filter((host): host is string => Boolean(host && /^[a-z0-9.:-]+$/.test(host)))
  return [...new Set(hosts)].sort()
}

export const allowedHosts = async (): Promise<string[]> =>
  hostsFromOrigins((await chrome.permissions.getAll()).origins ?? [])

export const hasAccess = async (url: string | undefined): Promise<boolean> => {
  const site = siteOf(url)
  return site !== null && chrome.permissions.contains({ origins: [site.pattern] })
}
