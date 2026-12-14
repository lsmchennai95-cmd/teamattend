import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type TileTone = 'green' | 'orange' | 'purple' | 'blue' | 'danger' | 'neutral';

export function QuickTile({
  to,
  onClick,
  icon,
  title,
  subtitle,
  tone = 'blue',
}: {
  to?: string;
  onClick?: () => void;
  icon: ReactNode;
  title: string;
  subtitle: string;
  tone?: TileTone;
}) {
  const inner = (
    <>
      <span className={`quick-tile-icon ${tone}`} aria-hidden="true">
        {icon}
      </span>
      <span className="quick-tile-title">{title}</span>
      <span className="quick-tile-sub">{subtitle}</span>
    </>
  );

  if (to) {
    return (
      <Link to={to} className="quick-tile">
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" className="quick-tile" onClick={onClick}>
      {inner}
    </button>
  );
}
