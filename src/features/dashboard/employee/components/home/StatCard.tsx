import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

function MiniAttendanceRing({ percent }: { percent: number }) {
  const size = 34;
  const stroke = 3.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const offset = circumference * (1 - clamped / 100);

  return (
    <span className="m-stat-mini-ring" aria-hidden="true">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#E5E0FA"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#5B3FD6"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="m-stat-mini-pct">{Math.round(clamped)}%</span>
    </span>
  );
}

export function StatCard({
  to,
  label,
  tone = 'default',
  icon,
  ringPercent,
  value,
  total,
  unit,
  subtext,
  pill,
  cornerArt,
  loading,
  error,
  onRetry,
}: {
  to: string;
  label: string;
  tone?: 'default' | 'lavender' | 'peach' | 'late';
  icon: ReactNode;
  ringPercent?: number;
  value: string;
  total?: string;
  unit?: string;
  subtext?: string;
  pill?: { label: string; tone?: 'neutral' | 'green' | 'amber' | 'red' };
  cornerArt?: ReactNode;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  if (error) {
    return (
      <div className={`m-hstat-card tone-${tone} is-error`} role="region" aria-label={label}>
        <div className="m-hstat-head">
          <span className="m-hstat-title">{label}</span>
          <span className="m-hstat-ico" aria-hidden="true">
            {icon}
          </span>
        </div>
        <span className="m-hstat-err-txt">Couldn&apos;t load</span>
        {onRetry && (
          <button type="button" className="m-inline-retry" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`m-hstat-card tone-${tone}`} aria-busy="true" aria-label={`Loading ${label}`}>
        <div className="m-hstat-head">
          <span className="m-hstat-title">{label}</span>
          <span className="m-hstat-ico" aria-hidden="true">
            {icon}
          </span>
        </div>
        <div className="m-skel" style={{ width: '70%', height: 22, marginTop: 6 }} />
        <div className="m-skel" style={{ width: '90%', height: 18, marginTop: 6, borderRadius: 9999 }} />
      </div>
    );
  }

  return (
    <Link to={to} className={`m-hstat-card tone-${tone}`}>
      <div className="m-hstat-head">
        <span className="m-hstat-title">{label}</span>
        {ringPercent !== undefined ? (
          <MiniAttendanceRing percent={ringPercent} />
        ) : (
          <span className="m-hstat-ico" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>

      {total !== undefined ? (
        <span className="m-hstat-metric">
          <strong className="m-hstat-val">{value}</strong>
          <span className="m-hstat-total">{` /${total}`}</span>
          {unit && <span className="m-hstat-unit">{` ${unit}`}</span>}
        </span>
      ) : (
        <strong className="m-hstat-val">{value}</strong>
      )}

      {pill ? (
        <span className={`m-hstat-pill tone-${pill.tone ?? 'neutral'}`}>{pill.label}</span>
      ) : (
        <span className="m-hstat-sub">{subtext ?? ''}</span>
      )}
      {cornerArt}
    </Link>
  );
}
