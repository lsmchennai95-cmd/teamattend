import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

interface ListRowProps {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  to?: string;
  showChevron?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function ListRow({
  leading,
  title,
  subtitle,
  trailing,
  onClick,
  to,
  showChevron = false,
  ariaLabel,
  className = '',
}: ListRowProps) {
  const content = (
    <>
      {leading && <div className="m-list-row-lead">{leading}</div>}
      <div className="m-list-row-body">
        <div className="m-list-row-title">{title}</div>
        {subtitle && <div className="m-list-row-sub">{subtitle}</div>}
      </div>
      {(trailing || showChevron) && (
        <div className="m-list-row-trail">
          {trailing}
          {showChevron && <ChevronRight size={18} className="m-list-row-chevron" aria-hidden="true" />}
        </div>
      )}
    </>
  );

  if (to) {
    return (
      <Link to={to} className={`m-list-row is-interactive ${className}`.trim()} aria-label={ariaLabel}>
        {content}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={`m-list-row is-interactive ${className}`.trim()} aria-label={ariaLabel}>
        {content}
      </button>
    );
  }

  return <div className={`m-list-row ${className}`.trim()}>{content}</div>;
}
