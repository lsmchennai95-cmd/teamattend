import type { ReactNode } from 'react';

export type Tone = 'green' | 'orange' | 'late' | 'purple' | 'blue' | 'danger' | 'neutral';

export function StatCard({
  icon,
  label,
  value,
  note,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  note: string;
  tone: Tone;
}) {
  return (
    <div className="metric">
      <div className={`metric-icon ${tone}`} aria-hidden="true">
        {icon}
      </div>
      <div className="metric-body">
        <span className="metric-label">{label}</span>
        <div className="metric-value">{value}</div>
        <small className="metric-note">{note}</small>
      </div>
    </div>
  );
}
