import { useEffect, useState } from 'react';
import { AppLogo } from '@/components/brand/AppLogo';

interface PreloaderProps {
  label?: string;
  fadingOut?: boolean;
  onRetry?: () => void;
}

const SLOW_BOOT_MS = 12000;

/**
 * Full-screen branded preloader shown during initial boot, post-login session resolution,
 * and route-level lazy loading. Uses a 12s slow-network fallback with a Retry action.
 */
export function Preloader({
  label = 'Loading your workspace',
  fadingOut = false,
  onRetry,
}: PreloaderProps) {
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setTimedOut(true), SLOW_BOOT_MS);
    return () => window.clearTimeout(id);
  }, []);

  const handleRetry = () => {
    if (onRetry) {
      onRetry();
      return;
    }
    window.location.reload();
  };

  return (
    <div
      className={`ta-preloader${fadingOut ? ' is-fading' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span className="sr-only">Loading</span>
      <div className="ta-preloader-inner">
        {timedOut ? (
          <>
            <div className="ta-preloader-badge is-static">
              <AppLogo variant="mark" size={84} className="ta-preloader-mark" />
            </div>
            <p className="ta-preloader-title">TeamAttend</p>
            <p className="ta-preloader-sub">Taking longer than usual</p>
            <button type="button" className="ta-preloader-retry" onClick={handleRetry}>
              Retry
            </button>
          </>
        ) : (
          <>
            <div className="ta-preloader-badge">
              <span className="ta-preloader-ring" aria-hidden="true" />
              <AppLogo variant="mark" size={84} className="ta-preloader-mark" />
            </div>
            <p className="ta-preloader-title">TeamAttend</p>
            <p className="ta-preloader-sub">{label}</p>
          </>
        )}
      </div>
    </div>
  );
}
