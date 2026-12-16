import { supabaseAnonKey, supabaseReady, supabaseUrl } from './client';

/**
 * Estimates clock skew (serverMs - localMs) by probing the Supabase REST endpoint Date header.
 * Falls back cleanly to 0 if unavailable or blocked by network state.
 */
export async function fetchServerTimeOffsetMs(): Promise<number> {
  if (!supabaseReady || typeof fetch === 'undefined') return 0;
  try {
    const before = Date.now();
    const res = await fetch(`${supabaseUrl}/rest/v1/`, {
      method: 'HEAD',
      headers: { apikey: supabaseAnonKey },
      cache: 'no-store',
    });
    const after = Date.now();
    const dateHeader = res.headers.get('date');
    if (!dateHeader) return 0;
    const serverMs = Date.parse(dateHeader);
    if (!Number.isFinite(serverMs)) return 0;
    const midpoint = Math.round((before + after) / 2);
    return serverMs - midpoint;
  } catch {
    return 0;
  }
}
