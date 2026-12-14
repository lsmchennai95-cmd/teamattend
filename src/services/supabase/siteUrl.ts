const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export const ALLOWED_AUTH_NEXT_PATHS = [
  '/auth/set-password',
  '/auth/reset-password',
  '/login',
  '/employee/dashboard',
  '/admin/dashboard',
] as const;

export function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(lower) || lower.endsWith('.local');
}

/**
 * Resolves the canonical frontend origin for Supabase authentication redirects (`VITE_SITE_URL`).
 *
 * Security invariants:
 * - Production builds (`isProd === true`) NEVER fall back to `localhost` or `window.location.origin`.
 * - Missing, non-HTTPS, or local URLs in production fail explicitly with an actionable error.
 */
export function resolveFrontendSiteUrl(
  rawSiteUrl = (import.meta.env.VITE_SITE_URL ?? '') as string,
  isProd = Boolean(import.meta.env.PROD),
): string {
  const trimmed = rawSiteUrl.trim().replace(/\/+$/, '');

  if (!trimmed) {
    if (isProd) {
      throw new Error('Production site URL (VITE_SITE_URL) is not configured. Contact your administrator.');
    }
    return 'http://localhost:3000';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Configured VITE_SITE_URL is not a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Configured VITE_SITE_URL must use http or https.');
  }

  if (isProd) {
    if (parsed.protocol !== 'https:' || isLocalHostname(parsed.hostname)) {
      throw new Error('Production VITE_SITE_URL must be a public HTTPS URL and must never point to localhost.');
    }
  }

  return parsed.origin;
}

/**
 * Validates the `next` callback query parameter against a fixed allowlist of internal TeamAttend routes.
 * Rejects protocol-relative (`//`), external URLs, and unknown paths.
 */
export function safeAuthNextPath(rawNext: string | null | undefined, fallback = '/login'): string {
  if (!rawNext) return fallback;
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;
  return (ALLOWED_AUTH_NEXT_PATHS as readonly string[]).includes(trimmed) ? trimmed : fallback;
}
