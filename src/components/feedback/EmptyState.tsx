import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';

export function EmptyState({
  title = 'No records yet',
  text,
  action,
  icon,
  compact = false,
}: {
  title?: string;
  text: string;
  action?: ReactNode;
  icon?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty empty-compact' : 'empty'}>
      <div className="empty-symbol" aria-hidden="true">
        {icon ?? <FileText size={20} />}
      </div>
      <div className="empty-copy">
        <b>{title}</b>
        <span>{text}</span>
      </div>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
