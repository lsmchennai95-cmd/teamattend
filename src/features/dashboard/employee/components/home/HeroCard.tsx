import { Fingerprint, LogOut } from 'lucide-react';
import { ProgressRing } from './ProgressRing';

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function formatHmDuration(totalSeconds: number): string {
  const mins = Math.max(0, Math.floor(totalSeconds / 60));
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function HeroCard({
  shiftTitle,
  shiftRange,
  clockedIn,
  clockedOut,
  workedSeconds,
  targetSeconds,
  checkInText,
  checkOutText,
  autoCheckoutText,
  blockedReason,
  busy,
  loading,
  error,
  onRetry,
  onCheckIn,
  onCheckOut,
}: {
  shiftTitle: string;
  shiftRange: string;
  clockedIn: boolean;
  clockedOut: boolean;
  workedSeconds: number;
  targetSeconds: number;
  checkInText: string;
  checkOutText: string;
  autoCheckoutText: string;
  blockedReason: string | null;
  busy: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCheckIn: () => void;
  onCheckOut: () => void;
}) {
  const rawProgress = targetSeconds > 0 ? Math.min(1, Math.max(0, workedSeconds / targetSeconds)) : 0;
  const pct = Math.round(rawProgress * 100);
  const workedWholeMinutes = Math.max(0, Math.floor(workedSeconds / 60));
  const remainingMinutes = Math.max(0, Math.ceil((targetSeconds - workedSeconds) / 60));
  const targetLabel = formatHmDuration(targetSeconds);
  const workedLabel = formatHmDuration(workedWholeMinutes * 60);

  const remHours = Math.floor(remainingMinutes / 60);
  const remMins = remainingMinutes % 60;
  const remainingText = clockedOut
    ? 'Completed'
    : remainingMinutes > 0
      ? `${remHours}h ${remMins}m`
      : 'Target met';

  const statusChipLabel = clockedOut
    ? `Checked out · ${checkOutText}`
    : clockedIn
      ? `Checked in · ${checkInText}`
      : 'Not Checked In';

  const srTimerText = clockedOut
    ? `Work duration ${Math.floor(workedWholeMinutes / 60)} hours ${workedWholeMinutes % 60} minutes, checked out`
    : remainingMinutes > 0
      ? `Work duration ${Math.floor(workedWholeMinutes / 60)} hours ${workedWholeMinutes % 60} minutes, ${remHours} hours ${remMins} minutes left today`
      : `Work duration ${Math.floor(workedWholeMinutes / 60)} hours ${workedWholeMinutes % 60} minutes, shift target met`;

  if (loading) {
    return (
      <section className="m-hero-card" aria-busy="true" aria-label="Loading daily check-in">
        <div className="m-hero-top">
          <div className="m-skel m-skel-dark-chip" />
          <div className="m-skel m-skel-dark-chip" style={{ width: 112 }} />
        </div>
        <div className="m-hero-pre-skel" />
      </section>
    );
  }

  return (
    <section className="m-hero-card" aria-label="Daily check-in">
      <svg
        className="m-hero-wave"
        viewBox="0 0 360 120"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M0,76 C65,44 135,108 210,72 C270,42 320,66 360,52 L360,120 L0,120 Z"
          fill="rgba(255, 255, 255, 0.08)"
        />
        <path
          d="M0,96 C90,72 180,116 270,84 C312,68 338,76 360,72 L360,120 L0,120 Z"
          fill="rgba(255, 255, 255, 0.05)"
        />
      </svg>

      <div className="m-hero-top">
        <div className="m-hero-shift-block">
          <strong className="m-hero-shift-title">{shiftTitle}</strong>
          <span className="m-hero-shift-range">{shiftRange}</span>
        </div>
        <span className={`m-hero-status-chip${clockedIn ? ' is-in' : ''}`}>
          <span className="m-hero-status-dot" aria-hidden="true" />
          <span>{statusChipLabel}</span>
        </span>
      </div>

      {error && (
        <div className="m-hero-err" role="alert">
          <span>Couldn&apos;t load today&apos;s record</span>
          <button type="button" className="m-hero-retry" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {!clockedIn ? (
        <div className="m-hero-pre">
          <button
            type="button"
            className="m-hero-checkin-circle"
            disabled={busy || blockedReason !== null}
            onClick={onCheckIn}
          >
            <Fingerprint size={28} strokeWidth={2} aria-hidden="true" />
            <span className="m-hero-checkin-lbl">
              {busy ? 'Checking in…' : blockedReason ? 'Day Off' : 'Check-in'}
            </span>
            <span className="m-hero-checkin-sub">
              {blockedReason ? 'Clock-in paused' : 'Start Your Day'}
            </span>
          </button>

          <div className="m-hero-pre-progress">
            <span className="m-hero-prog-kicker">Today&apos;s Progress</span>
            <strong className="m-hero-prog-pct">0%</strong>
            <div className="m-hero-prog-bar" aria-hidden="true">
              <span className="m-hero-prog-fill" style={{ width: '0%' }} />
            </div>
            <span className="m-hero-prog-hours">0h 0m / {targetLabel}</span>
            {blockedReason && <span className="m-hero-blocked-note">{blockedReason}</span>}
          </div>
        </div>
      ) : (
        <div className="m-hero-live">
          <div className="m-hero-live-grid">
            <ProgressRing progress={rawProgress}>
              <div className="m-hero-ring-content">
                <span className="m-hero-working-pill">
                  <span className="m-hero-working-dot" aria-hidden="true" />
                  <span>{clockedOut ? 'Done' : 'Working'}</span>
                </span>
                <strong className="m-hero-timer-hms" aria-hidden="true">
                  {formatHms(workedSeconds)}
                </strong>
                <span className="m-hero-ring-meta" aria-hidden="true">
                  {pct}% of {workedLabel} / {targetLabel}
                </span>
                <span className="sr-only" aria-live="polite" aria-atomic="true">
                  {srTimerText}
                </span>
              </div>
            </ProgressRing>

            <div className="m-hero-live-rows">
              <div className="m-hero-kv">
                <span className="m-hero-k">Check-in time</span>
                <strong className="m-hero-v">{checkInText}</strong>
              </div>
              <div className="m-hero-kv">
                <span className="m-hero-k">Auto check-out time</span>
                <strong className="m-hero-v">{autoCheckoutText}</strong>
              </div>
              <div className="m-hero-kv">
                <span className="m-hero-k">Remaining time</span>
                <strong className="m-hero-v">{remainingText}</strong>
              </div>
            </div>
          </div>

          {!clockedOut && (
            <button
              type="button"
              className="m-hero-checkout-btn"
              disabled={busy}
              onClick={onCheckOut}
            >
              <LogOut size={18} aria-hidden="true" />
              <span>{busy ? 'Checking out…' : 'Check-out'}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
