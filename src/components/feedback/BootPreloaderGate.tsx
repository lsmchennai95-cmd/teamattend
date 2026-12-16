import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession } from '@/features/auth/hooks/useSession';
import { Preloader } from './Preloader';

const MIN_VISIBLE_MS = 400;
const FADE_OUT_MS = 250;

/**
 * Keeps the branded preloader visible for at least 400ms on initial boot so
 * transitions from the static HTML preloader never flash, then fades out over 250ms.
 */
export function BootPreloaderGate({ children }: { children: ReactNode }) {
  const { loading } = useSession();
  const mountedAtRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() : Date.now(),
  );
  const [minElapsed, setMinElapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const elapsed =
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
      mountedAtRef.current;
    const remaining = Math.max(0, MIN_VISIBLE_MS - elapsed);
    const id = window.setTimeout(() => setMinElapsed(true), remaining);
    return () => window.clearTimeout(id);
  }, []);

  const shouldFade = minElapsed && !loading && !dismissed;

  useEffect(() => {
    if (!shouldFade) return;
    const id = window.setTimeout(() => setDismissed(true), FADE_OUT_MS);
    return () => window.clearTimeout(id);
  }, [shouldFade]);

  return (
    <>
      {children}
      {!dismissed && <Preloader fadingOut={shouldFade} />}
    </>
  );
}
