import type { ReactNode } from 'react';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  compact = true,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  description: string;
  actions?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`welcome-row ${compact ? 'compact' : ''}`}>
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions && <div className="welcome-right">{actions}</div>}
    </div>
  );
}
