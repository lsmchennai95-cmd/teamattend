import { requireSupabase, supabase } from './client';

export type Unsubscribe = () => void;
export type WithId<T> = T & { id: string };

export function toServiceError(error: unknown, fallback = 'Operation failed.'): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return new Error(String((error as { message: unknown }).message));
  }
  return new Error(fallback);
}

export function logSupabaseReadError(target: string, error: unknown): void {
  if (!import.meta.env.DEV) return;
  const err = toServiceError(error);
  console.error(`[supabase][read-failed] ${target}: ${err.message}`);
}

let channelSeq = 0;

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

  return () => {
    active = false;
    if (supabase) void supabase.removeChannel(channel);
  };
}
