import { RefreshCw, X } from 'lucide-react';
import { useAppRefresh } from '@/hooks/useAppRefresh';

/**
 * Dismissible floating bar above mobile bottom nav shown whenever a new service worker is waiting.
 */
export function UpdateAvailableBanner() {
  const { showUpdateBanner, reloadDeferred, activateUpdate, dismissUpdate } = useAppRefresh();

  if (!showUpdateBanner) return null;

  return (
    <aside className="m-update-banner" role="region" aria-label="App update available">
      <RefreshCw
        size={15}
        className={`m-update-banner-ico${reloadDeferred ? ' is-spinning' : ''}`}
        aria-hidden="true"
      />
      <span className="m-update-banner-text">
        {reloadDeferred ? (
          'Update ready — finishing current action…'
        ) : (
          <>
            A new version is ready —{' '}
            <button type="button" className="m-update-banner-btn" onClick={() => void activateUpdate()}>
              Update
            </button>
          </>
        )}
      </span>
      <button
        type="button"
        className="m-update-banner-close"
        aria-label="Dismiss update notification"
        onClick={dismissUpdate}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </aside>
  );
}
