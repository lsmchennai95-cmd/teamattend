import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

export function SummaryCard({
  to,
  label,
  icon,
  tileBg,
  tileColor,
  value,
  unit,
  meter,
  footer,
  loading,
  error,
  onRetry,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  tileBg: string;
  tileColor: string;
  value: string;
  unit: string;
  meter: ReactNode;
  footer: ReactNode;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  if (error) {
    return (
      <div className="m-sum-card m-sum-card-error" role="region" aria-label={label}>
        <div className="m-sum-head">
          <span className="m-sum-tile" style={{ background: tileBg, color: tileColor }} aria-hidden="true">
            {icon}
          </span>
          <span className="m-sum-label">{label}</span>
        </div>
        <div className="m-sum-err-body">
          <span>Couldn&apos;t load</span>
          {onRetry && (
            <button type="button" className="m-inline-retry" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="m-sum-card" aria-busy="true" aria-label={`Loading ${label}`}>
        <div className="m-sum-head">
          <span className="m-sum-tile" style={{ background: tileBg, color: tileColor }} aria-hidden="true">
            {icon}
          </span>
          <span className="m-sum-label">{label}</span>
        </div>
        <div className="m-skel m-skel-val" />
        <div className="m-skel m-skel-bar" />
        <div className="m-skel m-skel-pill" />
      </div>
    );
  }

  return (
    <Link to={to} className="m-sum-card m-sum-card-link">
      <div className="m-sum-head">
        <span className="m-sum-tile" style={{ background: tileBg, color: tileColor }} aria-hidden="true">
          {icon}
        </span>
        <span className="m-sum-label">{label}</span>
        <ChevronRight size={16} className="m-sum-chevron" aria-hidden="true" />
      </div>

      <div className="m-sum-val-row">
        <strong className="m-sum-val">{value}</strong>
        <span className="m-sum-unit">{unit}</span>
      </div>

      <div className="m-sum-meter-row">{meter}</div>

      <div className="m-sum-footer">{footer}</div>
    </Link>
  );
}
