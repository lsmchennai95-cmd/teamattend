import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export function MobilePageHeader({
  title,
  subtitle,
  backTo,
  backLabel = 'Back',
  leading,
  action,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  backTo?: string;
  backLabel?: string;
  leading?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="m-page-header">
      <div className="m-page-header-left">
        {backTo && (
          <Link to={backTo} className="m-icon-pill" aria-label={backLabel}>
            <ArrowLeft size={18} aria-hidden="true" />
          </Link>
        )}
        {leading}
        <div className="m-page-header-text">
          <h1 className="m-page-title">{title}</h1>
          {subtitle && <p className="m-page-sub">{subtitle}</p>}
        </div>
      </div>
      {action && <div className="m-page-header-action">{action}</div>}
    </header>
  );
}
