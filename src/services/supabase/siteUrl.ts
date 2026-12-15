import { getSiteUrl, isLocalHostname } from '@/lib/siteUrl';

export { getSiteUrl, isLocalHostname };

export const ALLOWED_AUTH_NEXT_PATHS = [
  '/auth/set-password',
  '/auth/reset-password',
  '/auth/login',
  '/login',
  '/employee/dashboard',
  '/admin/dashboard',
] as const;

/**
 * Resolves the canonical frontend origin for Supabase authentication redirects (`VITE_SITE_URL`
 * with same-origin fallback via `getSiteUrl()`).
 */
export function resolveFrontendSiteUrl(rawSiteUrl?: string): string {
  return getSiteUrl(rawSiteUrl);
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
