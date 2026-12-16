import { Clock3, LogOut } from 'lucide-react';
import { ProgressRing } from './ProgressRing';
import { StatsStrip } from './StatsStrip';

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function HeroCard({
  shiftText,
  clockedIn,
  clockedOut,
  isLate,
  workedSeconds,
  targetSeconds,
  checkInText,
  checkOutText,
  totalText,
  blockedReason,
  busy,
  loading,
  error,
  onRetry,
  onCheckIn,
  onCheckOut,
}: {
  shiftText: string;
  clockedIn: boolean;
  clockedOut: boolean;
  isLate: boolean;
  workedSeconds: number;
  targetSeconds: number;
  checkInText: string;
  checkOutText: string;
  totalText: string;
  blockedReason: string | null;
  busy: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCheckIn: () => void;
  onCheckOut: () => void;
}) {
  const progress = clockedIn && targetSeconds > 0 ? Math.min(1, workedSeconds / targetSeconds) : 0;
  const remainingMinutes = Math.max(0, Math.ceil((targetSeconds - workedSeconds) / 60));
  const workedWholeMinutes = Math.max(0, Math.floor(workedSeconds / 60));
  const workedHoursSr = Math.floor(workedWholeMinutes / 60);
  const workedMinsSr = workedWholeMinutes % 60;
  const remHoursSr = Math.floor(remainingMinutes / 60);
  const remMinsSr = remainingMinutes % 60;

  const statusText = !clockedIn ? 'Not checked in' : isLate ? 'Late' : 'On time';
  const statusToneClass = !clockedIn ? '' : isLate ? 'is-late' : 'is-ontime';

  const remainingPill = clockedOut
    ? 'Checked out'
    : remainingMinutes > 0
      ? `${remHoursSr}h ${remMinsSr}m left today`
      : 'Shift target met';

  const srTimerText = clockedOut
    ? `Work duration ${workedHoursSr} hours ${workedMinsSr} minutes, checked out`
    : remainingMinutes > 0
      ? `Work duration ${workedHoursSr} hours ${workedMinsSr} minutes, ${remHoursSr} hours ${remMinsSr} minutes left today`
      : `Work duration ${workedHoursSr} hours ${workedMinsSr} minutes, shift target met`;

  if (loading) {
    return (
      <section className="m-hero-card" aria-busy="true" aria-label="Loading daily check-in">
        <div className="m-hero-glow" aria-hidden="true" />
        <div className="m-hero-top">
          <div className="m-skel m-skel-dark-chip" />
          <div className="m-skel m-skel-dark-chip" style={{ width: 92 }} />
        </div>
        <div className="m-hero-ring-skel" />
        <div className="m-skel m-skel-dark-strip" />
      </section>
    );
  }

  return (
    <section className="m-hero-card" aria-label="Daily check-in">
      <div className="m-hero-glow" aria-hidden="true" />

      <div className="m-hero-top">
        <span className="m-hero-chip">
          <Clock3 size={14} aria-hidden="true" />
          <span>{shiftText}</span>
        </span>
        <span className={`m-hero-chip ${statusToneClass}`.trim()}>{statusText}</span>
      </div>

      {error && (
        <div className="m-hero-err" role="alert">
          <span>Couldn&apos;t load</span>
          <button type="button" className="m-hero-retry" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      <div className="m-hero-ring-stage">
        <ProgressRing progress={progress}>
          {!clockedIn ? (
            <button
              type="button"
              className="m-hero-checkin-btn"
              disabled={busy || blockedReason !== null}
              onClick={onCheckIn}
            >
              <Clock3 size={22} aria-hidden="true" />
              <span>{busy ? 'Checking in…' : blockedReason ? 'Holiday' : 'Check-in'}</span>
            </button>
          ) : (
            <div className="m-hero-timer-block">
              <span className="m-hero-timer-kicker">WORK DURATION</span>
              <strong className="m-hero-timer-val" aria-hidden="true">
                {formatHms(workedSeconds)}
              </strong>
              <span className="m-hero-rem-pill" aria-hidden="true">
                {remainingPill}
              </span>
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {srTimerText}
              </span>
            </div>
          )}
        </ProgressRing>

        {!clockedIn && (
          <p className="m-hero-helper">{blockedReason ?? 'Tap to start your day'}</p>
        )}
      </div>

      <StatsStrip checkIn={checkInText} checkOut={checkOutText} total={totalText} />

      {clockedIn && !clockedOut && (
        <button type="button" className="m-hero-checkout-btn" disabled={busy} onClick={onCheckOut}>
          <LogOut size={18} aria-hidden="true" />
          <span>{busy ? 'Checking out…' : 'Check-out'}</span>
        </button>
      )}
    </section>
  );
}
