import { AlertTriangle, Calendar, CheckCircle2, Circle, Clock3, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';

export type StatusTone = 'green' | 'orange' | 'late' | 'purple' | 'blue' | 'danger' | 'grey';

const ICONS: Record<StatusTone, ReactNode> = {
  green: <CheckCircle2 size={13} aria-hidden="true" />,
  orange: <AlertTriangle size={13} aria-hidden="true" />,
  late: <Clock3 size={13} aria-hidden="true" />,
  purple: <Calendar size={13} aria-hidden="true" />,
  blue: <Info size={13} aria-hidden="true" />,
  danger: <XCircle size={13} aria-hidden="true" />,
  grey: <Clock3 size={13} aria-hidden="true" />,
};

export function StatusBadge({
  tone,
  icon,
  children,
}: {
  tone: StatusTone;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={`badge ${tone}`}>
      {icon ?? ICONS[tone] ?? <Circle size={12} aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}
