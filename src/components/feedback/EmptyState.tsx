import { FileText } from 'lucide-react';

export function EmptyState({ title = 'No records yet', text }: { title?: string; text: string }) {
  return (
    <div className="empty">
      <div className="empty-symbol">
        <FileText size={20} />
      </div>
      <b>{title}</b>
      <span>{text}</span>
    </div>
  );
}
