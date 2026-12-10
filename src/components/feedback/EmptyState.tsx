import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';

export function EmptyState({
  title = 'No records yet',
  text,
  action,
}: {
  title?: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-symbol" aria-hidden="true">
        <FileText size={20} />
      </div>
      <b>{title}</b>
      <span>{text}</span>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
