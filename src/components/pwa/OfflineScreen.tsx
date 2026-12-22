import { RefreshCw, WifiOff } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';

export interface OfflineScreenProps {
  checking?: boolean;
  overlay?: boolean;
  onRetry?: () => Promise<boolean> | void;
}

export function OfflineScreen({ checking = false, overlay = false, onRetry }: OfflineScreenProps) {
  const handleRetry = () => {
    if (onRetry) {
      void onRetry();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  return (
    <div
      className={`m-offline-screen${overlay ? ' is-overlay' : ''}`}
      role="alert"
      aria-live="polite"
      data-testid="offline-screen"
    >
      <div className="m-offline-card">
        <div className="m-offline-brand">
          <AppLogo variant="full" height={28} />
        </div>
        <div className="m-offline-icon" aria-hidden="true">
          <WifiOff size={26} />
        </div>
        <h1>You&apos;re currently offline</h1>
        <p>Please check your internet connection. TeamAttend will reconnect automatically.</p>
        <div className={`m-offline-status${checking ? ' is-checking' : ''}`} data-testid="offline-status">
          <span className="m-offline-dot" aria-hidden="true" />
          <span>{checking ? 'Checking connection…' : 'Disconnected'}</span>
        </div>
        <button
          type="button"
          className="m-pill-btn primary m-offline-retry"
          disabled={checking}
          onClick={handleRetry}
          data-testid="offline-retry-btn"
        >
          <RefreshCw size={15} className={checking ? 'ta-spin' : undefined} aria-hidden="true" />
          <span>{checking ? 'Checking…' : 'Retry'}</span>
        </button>
      </div>
    </div>
  );
}
