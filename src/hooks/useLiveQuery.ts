import { useCallback, useEffect, useRef, useState } from 'react';
import type { Unsubscribe } from '@/services/supabase/realtime';
import { toErrorMessage } from '@/utils/errors';

export type Subscribe<T> = (onData: (data: T) => void, onError: (error: Error) => void) => Unsubscribe;

export interface LiveQueryState<T> {
  data: T;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Binds a Supabase live query/Realtime subscription to component state with loading, error handling and retry.
 * Pass a memoised `subscribe` (useCallback) — or null to stay idle.
 */
export function useLiveQuery<T>(subscribe: Subscribe<T> | null, initial: T): LiveQueryState<T> {
  const initialRef = useRef(initial);
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const [state, setState] = useState<Omit<LiveQueryState<T>, 'retry'>>({
    data: initial,
    loading: subscribe !== null,
    error: null,
  });

  useEffect(() => {
    if (!subscribe) {
      setState({ data: initialRef.current, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      return subscribe(
        (data) => setState({ data, loading: false, error: null }),
        (error) => setState((s) => ({ ...s, loading: false, error: toErrorMessage(error) })),
      );
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error: toErrorMessage(error) }));
    }
  }, [subscribe, nonce]);

  return { ...state, retry };
}
