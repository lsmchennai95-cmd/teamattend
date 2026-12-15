const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(lower) || lower.endsWith('.local');
}

/**
 * Returns the canonical frontend site URL without trailing slashes.
 * Uses `VITE_SITE_URL` when set, otherwise falls back to `window.location.origin`
 * in both development and production so auth redirects never fail when unset.
 */
export function getSiteUrl(rawSiteUrl = (import.meta.env.VITE_SITE_URL ?? '') as string): string {
  const trimmed = rawSiteUrl.trim().replace(/\/+$/, '');
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env value and fall back to runtime origin.
    }
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }

  return '';
}
