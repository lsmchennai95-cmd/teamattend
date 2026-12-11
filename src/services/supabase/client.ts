import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Supabase browser client.
 * Reads ONLY public anon configuration (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`).
 * Never place `SUPABASE_SERVICE_ROLE_KEY` in frontend env variables.
 */
const env = import.meta.env;

const REQUIRED_ENV = {
  url: 'VITE_SUPABASE_URL',
  anonKey: 'VITE_SUPABASE_ANON_KEY',
} as const;

export const supabaseUrl = (env.VITE_SUPABASE_URL ?? '').trim();
export const supabaseAnonKey = (env.VITE_SUPABASE_ANON_KEY ?? '').trim();

export const missingSupabaseEnv: readonly string[] = Object.entries(REQUIRED_ENV)
  .filter(([key]) => !(key === 'url' ? supabaseUrl : supabaseAnonKey))
  .map(([, name]) => name);

export const supabaseReady = missingSupabaseEnv.length === 0;

export const supabaseConfigError = supabaseReady
  ? null
  : `Supabase is not configured. Set ${missingSupabaseEnv.join(', ')} in .env.local and restart the dev server.`;

export class SupabaseNotConfiguredError extends Error {
  constructor() {
    super(supabaseConfigError ?? 'Supabase is not configured.');
    this.name = 'SupabaseNotConfiguredError';
  }
}

export const supabase: SupabaseClient | null = supabaseReady
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

/** Returns the configured browser Supabase client or throws a configuration error. */
export function requireSupabase(): SupabaseClient {
  if (!supabase) throw new SupabaseNotConfiguredError();
  return supabase;
}
