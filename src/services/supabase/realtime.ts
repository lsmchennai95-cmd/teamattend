import { requireSupabase, supabase } from './client';

export type Unsubscribe = () => void;
export type WithId<T> = T & { id: string };

export interface ServiceError extends Error {
  code?: string;
  details?: string;
  hint?: string;
}

export function toServiceError(error: unknown, fallback = 'Operation failed.'): ServiceError {
  if (error instanceof Error) return error as ServiceError;
  if (error && typeof error === 'object' && 'message' in error) {
    const raw = error as { message: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const err = new Error(String(raw.message)) as ServiceError;
    if (typeof raw.code === 'string' && raw.code) err.code = raw.code;
    if (typeof raw.details === 'string' && raw.details) err.details = raw.details;
    if (typeof raw.hint === 'string' && raw.hint) err.hint = raw.hint;
    return err;
  }
  return new Error(fallback);
}

export function logSupabaseReadError(target: string, error: unknown): void {
  if (!import.meta.env.DEV) return;
  const err = toServiceError(error);
  console.error(`[supabase][read-failed] ${target}: ${err.message}`);
}

let channelSeq = 0;
const tableRefreshListeners = new Set<(tables: ReadonlySet<string>) => void>();

/**
 * Triggers immediate refetch on all active `subscribeTable` listeners watching any of `tables`.
 * Ensures UI lists, balances, and notifications update immediately after RPC mutations without
 * waiting for Realtime websocket latency.
 */
export function notifyTablesChanged(tables: string[]): void {
  const set = new Set(tables);
  for (const listener of tableRefreshListeners) {
    listener(set);
  }
}

/**
 * Fetches initial data and subscribes to Supabase Realtime postgres_changes on `tables`,
 * re-fetching whenever any row in those tables changes.
 */
export function subscribeTable<T>(
  label: string,
  tables: string[],
  fetchFn: () => Promise<T>,
  onData: (data: T) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  let active = true;
  let running = false;
  let queued = false;

  const runFetch = async () => {
    if (!active) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      const data = await fetchFn();
      if (active) onData(data);
    } catch (err) {
      logSupabaseReadError(label, err);
      if (active) onError(toServiceError(err, `Failed to load ${label}`));
    } finally {
      running = false;
      if (queued && active) {
        queued = false;
        void runFetch();
      }
    }
  };

  void runFetch();

  const client = requireSupabase();
  channelSeq += 1;
  const channel = client.channel(`ta-${label.replace(/[^a-zA-Z0-9_-]+/g, '_')}-${channelSeq}`);
  for (const table of tables) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
      void runFetch();
    });
  }
  channel.subscribe();

  const onManualInvalidation = (changed: ReadonlySet<string>) => {
    if (tables.some((t) => changed.has(t))) {
      void runFetch();
    }
  };
  tableRefreshListeners.add(onManualInvalidation);

  return () => {
    active = false;
    tableRefreshListeners.delete(onManualInvalidation);
    if (supabase) void supabase.removeChannel(channel);
  };
}
