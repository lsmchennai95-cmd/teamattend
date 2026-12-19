import { Check, RefreshCw } from 'lucide-react';
import { useAppRefresh } from '@/hooks/useAppRefresh';

export interface AppUpdateCardState {
  appVersion: string;
  buildTimeLabel: string;
  updateAvailable: boolean;
  dismissed: boolean;
  isChecking: boolean;
  isUpdating: boolean;
  updateProgress: number;
  checkedUpToDateAt: number | null;
  onCheckForUpdates: () => void | Promise<unknown>;
  onActivateUpdate: () => void | Promise<unknown>;
  onDismissUpdate: () => void;
}

export function AppUpdateCardView({
  appVersion,
  buildTimeLabel,
  updateAvailable,
  dismissed,
  isChecking,
  isUpdating,
  updateProgress,
  checkedUpToDateAt,
  onCheckForUpdates,
  onActivateUpdate,
  onDismissUpdate,
}: AppUpdateCardState) {
  // State 3: UPDATING
  if (isUpdating) {
    const pct = Math.min(100, Math.max(10, Math.round(updateProgress || 25)));
    return (
      <section
        className="ta-update-card is-updating"
        aria-label="Updating application"
        aria-busy="true"
        data-testid="app-update-card"
        data-update-state="updating"
      >
        <div className="ta-update-card-head">
          <span className="ta-update-tile is-updating" aria-hidden="true">
            <RefreshCw size={20} className="is-spinning" />
          </span>
          <div className="ta-update-card-copy">
            <strong className="ta-update-card-title">Updating…</strong>
            <span className="ta-update-card-sub">Downloading the latest files</span>
          </div>
        </div>

        <div
          className="ta-update-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-label="Download progress"
        >
          <span className="ta-update-progress-fill" style={{ width: `${pct}%` }} />
        </div>

        <p className="ta-update-card-desc">Please keep the app open. It will restart by itself.</p>

        <button
          type="button"
          className="ta-update-btn is-disabled-grey"
          disabled
          aria-disabled="true"
          data-testid="app-update-updating-btn"
        >
          <RefreshCw size={16} className="is-spinning" aria-hidden="true" />
          <span>Updating…</span>
        </button>
      </section>
    );
  }

  // State 2: UPDATE AVAILABLE
  if (updateAvailable && !dismissed) {
    return (
      <section
        className="ta-update-card is-available"
        aria-label="App update available"
        data-testid="app-update-card"
        data-update-state="available"
      >
        <div className="ta-update-card-head">
          <span className="ta-update-tile is-available" aria-hidden="true">
            <RefreshCw size={20} />
          </span>
          <div className="ta-update-card-copy">
            <strong className="ta-update-card-title">Update available</strong>
            <span className="ta-update-card-sub">New version ready</span>
          </div>
        </div>

        <p className="ta-update-card-desc">
          Tap Update now to get the latest changes. The app restarts in a few seconds and your data stays safe.
        </p>

        <button
          type="button"
          className="ta-update-btn is-primary-gradient"
          onClick={() => void onActivateUpdate()}
          aria-label="Update now to latest version"
          data-testid="app-update-now-btn"
        >
          <RefreshCw size={16} aria-hidden="true" />
          <span>Update now</span>
        </button>

        <button
          type="button"
          className="ta-update-later-link"
          onClick={onDismissUpdate}
          data-testid="app-update-later-btn"
        >
          Later
        </button>
      </section>
    );
  }

  // State 1: UP TO DATE
  return (
    <section
      className="ta-update-card is-uptodate"
      aria-label="App update"
      data-testid="app-update-card"
      data-update-state="up-to-date"
    >
      <div className="ta-update-card-head">
        <span className="ta-update-tile is-green" aria-hidden="true">
          <RefreshCw size={20} className={isChecking ? 'is-spinning' : undefined} />
        </span>
        <div className="ta-update-card-copy">
          <strong className="ta-update-card-title">Check for updates</strong>
          <span className="ta-update-card-sub" data-testid="app-update-version-sub">
            v{appVersion} · {buildTimeLabel}
          </span>
        </div>
      </div>

      <div className="ta-update-status-ok" role="status" data-testid="app-update-ok-line">
        <Check size={15} strokeWidth={2.5} aria-hidden="true" />
        <span>
          {checkedUpToDateAt !== null
            ? 'You have the latest version. Checked just now.'
            : 'You have the latest version'}
        </span>
      </div>

      <button
        type="button"
        className="ta-update-btn is-soft-purple"
        disabled={isChecking}
        aria-disabled={isChecking ? 'true' : undefined}
        aria-label="Check for updates"
        onClick={() => void onCheckForUpdates()}
        data-testid="app-check-updates-btn"
      >
        <RefreshCw size={16} className={isChecking ? 'is-spinning' : undefined} aria-hidden="true" />
        <span>{isChecking ? 'Checking…' : 'Check for updates'}</span>
      </button>
    </section>
  );
}

/** Connected App Update card reading from the shared PWA SW update store. */
export function AppUpdateCard() {
  const {
    appVersion,
    buildTimeLabel,
    updateAvailable,
    dismissed,
    isChecking,
    isUpdating,
    updateProgress,
    checkedUpToDateAt,
    checkForUpdates,
    activateUpdate,
    dismissUpdate,
  } = useAppRefresh();

  return (
    <AppUpdateCardView
      appVersion={appVersion}
      buildTimeLabel={buildTimeLabel}
      updateAvailable={updateAvailable}
      dismissed={dismissed}
      isChecking={isChecking}
      isUpdating={isUpdating}
      updateProgress={updateProgress}
      checkedUpToDateAt={checkedUpToDateAt}
      onCheckForUpdates={checkForUpdates}
      onActivateUpdate={activateUpdate}
      onDismissUpdate={dismissUpdate}
    />
  );
}
