import { useCallback, useEffect, useState } from 'react';

export interface OnlineConnectionState {
  online: boolean;
  checking: boolean;
  checkNow: () => Promise<boolean>;
}

/**
 * Performs a lightweight same-origin network probe (HEAD with cache: 'no-store')
 * to confirm actual server reachability without touching auth tokens or app data.
 */
export async function probeConnectivity(timeoutMs = 4000): Promise<boolean> {
  if (typeof fetch !== 'function') {
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller?.abort(), timeoutMs)
      : undefined;
  try {
    const url = `/manifest.webmanifest?_=${Date.now()}`;
    const res = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
  }
}

export function useOnlineConnectionState(): OnlineConnectionState {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [checking, setChecking] = useState(false);

  const checkNow = useCallback(async (): Promise<boolean> => {
    setChecking(true);
    try {
      const reachable = await probeConnectivity();
      if (reachable) {
        setOnline(true);
      } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setOnline(false);
      }
      return reachable;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
    };
    const handleOffline = () => {
      setOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return { online, checking, checkNow };
}

export function useOnlineStatus(): boolean {
  return useOnlineConnectionState().online;
}
