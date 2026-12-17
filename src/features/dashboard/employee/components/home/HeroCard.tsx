import type { ReactNode } from 'react';
import { Check, CheckCircle2, Fingerprint, LogOut } from 'lucide-react';
import { ProgressRing } from './ProgressRing';

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function formatTotalHours(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes));
  return `${Math.floor(safe / 60)}h ${String(safe % 60).padStart(2, '0')}m`;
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
  totalMinutes,
  blockedReason,
  decorations,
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
  totalMinutes: number;
  blockedReason: string | null;
  decorations?: ReactNode;
  busy: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCheckIn: () => void;
  onCheckOut: () => void;
}) {
  const rawProgress = clockedOut
    ? 1
    : targetSeconds > 0
      ? Math.min(1, Math.max(0, workedSeconds / targetSeconds))
      : 0;
  const pct = Math.min(100, Math.round(rawProgress * 100));
  const workedWholeMinutes = Math.max(0, Math.floor(workedSeconds / 60));
  const remainingMinutes = Math.max(0, Math.ceil((targetSeconds - workedSeconds) / 60));
  const targetLabel = `${Math.floor(Math.max(0, targetSeconds) / 3600)}h ${Math.floor((Math.max(0, targetSeconds) % 3600) / 60)}m`;
  const completedTotalText = formatTotalHours(totalMinutes);

  const remHours = Math.floor(remainingMinutes / 60);
  const remMins = remainingMinutes % 60;
  const remainingText = `${remHours}h ${String(remMins).padStart(2, '0')}m`;

  const statusChipLabel = clockedOut
    ? `Checked out · ${checkOutText}`
    : clockedIn
      ? `Checked in · ${checkInText}`
      : 'Not Checked In';

  const statusToneClass = clockedOut ? ' is-out' : clockedIn ? ' is-in' : '';

  const srTimerText = clockedOut
    ? `Day complete. Total hours ${Math.floor(Math.max(0, totalMinutes) / 60)} hours ${Math.max(0, totalMinutes) % 60} minutes`
    : remainingMinutes > 0
      ? `Work duration ${Math.floor(workedWholeMinutes / 60)} hours ${workedWholeMinutes % 60} minutes, ${remHours} hours ${remMins} minutes remaining`
      : `Work duration ${Math.floor(workedWholeMinutes / 60)} hours ${workedWholeMinutes % 60} minutes, 0h 00m remaining`;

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
      {decorations}

      <div className="m-hero-top">
        <div className="m-hero-shift-block">
          <strong className="m-hero-shift-title">{shiftTitle}</strong>
          <span className="m-hero-shift-range">{shiftRange}</span>
        </div>
        <span className={`m-hero-status-chip${statusToneClass}`}>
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
              {clockedOut ? (
                <div className="m-hero-ring-content">
                  <span className="m-hero-complete-kicker">
                    <Check size={14} strokeWidth={2.6} aria-hidden="true" />
                    <span>Day complete</span>
                  </span>
                  <strong className="m-hero-complete-total">{completedTotalText}</strong>
                  <span className="m-hero-ring-meta">Total hours</span>
                </div>
              ) : (
                <div className="m-hero-ring-content">
                  <span className="m-hero-working-pill">
                    <span className="m-hero-working-dot" aria-hidden="true" />
                    <span>Working</span>
                  </span>
                  <strong className="m-hero-timer-hms" aria-hidden="true">
                    {formatHms(workedSeconds)}
                  </strong>
                  <span className="m-hero-ring-meta" aria-hidden="true">
                    {pct}% done
                  </span>
                  <span className="sr-only" aria-live="polite" aria-atomic="true">
                    {srTimerText}
                  </span>
                </div>
              )}
            </ProgressRing>

            <div className="m-hero-live-rows">
              <div className="m-hero-kv">
                <span className="m-hero-k">Check-in</span>
                <strong className="m-hero-v">{checkInText}</strong>
              </div>
              <div className="m-hero-kv">
                <span className="m-hero-k">Check-out</span>
                <strong className="m-hero-v">
                  {clockedOut ? (
                    checkOutText
                  ) : (
                    <>
                      <span aria-hidden="true">—:—</span>
                      <span className="sr-only">not recorded yet</span>
                    </>
                  )}
                </strong>
              </div>
              <div className="m-hero-kv">
                <span className="m-hero-k">{clockedOut ? 'Total' : 'Remaining'}</span>
                <strong className="m-hero-v">{clockedOut ? completedTotalText : remainingText}</strong>
              </div>
            </div>
          </div>

          {!clockedOut ? (
            <button
              type="button"
              className="m-hero-checkout-btn"
              onClick={onCheckOut}
            >
              <LogOut size={18} aria-hidden="true" />
              <span>Check-out</span>
            </button>
          ) : (
            <div className="m-hero-checkedout-bar" role="status">
              <CheckCircle2 size={18} aria-hidden="true" />
              <span>Checked out for today</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
