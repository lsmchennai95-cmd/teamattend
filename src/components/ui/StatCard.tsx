import type { ReactNode } from 'react';

export type Tone = 'green' | 'orange' | 'purple' | 'blue';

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
      <div className={`metric-icon ${tone}`}>{icon}</div>
      <div className="metric-body">
        <span>{label}</span>
        <div className="metric-value">{value}</div>
        <small>{note}</small>
      </div>
      <div className="metric-spark" aria-hidden="true">
        ↗
      </div>
    </div>
  );
}
