import { useEffect, useRef, useState } from 'react';
import type { Unsubscribe } from '@/lib/firebase';
import { toErrorMessage } from '@/utils/errors';

export type Subscribe<T> = (onData: (data: T) => void, onError: (error: Error) => void) => Unsubscribe;

export interface LiveQueryState<T> {
  data: T;
  loading: boolean;
  error: string | null;
}

/**
 * Binds a Firestore live subscription to component state with loading and error handling.
 * Pass a memoised `subscribe` (useCallback) — or null to stay idle.
 */
export function useLiveQuery<T>(subscribe: Subscribe<T> | null, initial: T): LiveQueryState<T> {
  const initialRef = useRef(initial);
  const [state, setState] = useState<LiveQueryState<T>>({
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
  }, [subscribe]);

  return state;
}
