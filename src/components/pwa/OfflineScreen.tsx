import { RefreshCw, WifiOff } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';

export function OfflineScreen() {
  return (
    <div className="m-offline-screen" role="alert">
      <div className="m-offline-card">
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
          <AppLogo variant="full" height={28} />
        </div>
        <div className="m-offline-icon" aria-hidden="true">
          <WifiOff size={24} />
        </div>
        <h1>You’re offline</h1>
        <p>TeamAttend needs an internet connection to sync attendance and leave records.</p>
        <button type="button" className="m-pill-btn primary" onClick={() => window.location.reload()}>
          <RefreshCw size={15} aria-hidden="true" />
          <span>Try again</span>
        </button>
      </div>
    </div>
  );
}
