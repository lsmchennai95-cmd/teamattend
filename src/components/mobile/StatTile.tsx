import type { ReactNode } from 'react';

export function StatTile({
  label,
  value,
  sub,
  icon,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: ReactNode;
  tone?: 'green' | 'amber' | 'late' | 'red' | 'blue' | 'indigo' | 'neutral';
}) {
  return (
    <div className={`m-stat-tile ${tone ? `tone-${tone}` : ''}`.trim()}>
      <div className="m-stat-tile-head">
        {icon && (
          <span className="m-stat-tile-icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <span className="m-stat-tile-label">{label}</span>
      </div>
      <div className="m-stat-tile-value">{value}</div>
      {sub && <div className="m-stat-tile-sub">{sub}</div>}
    </div>
  );
}
