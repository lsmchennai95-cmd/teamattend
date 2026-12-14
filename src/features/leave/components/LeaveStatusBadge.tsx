import { Badge, type BadgeTone } from '@/components/ui/Badge';
import type { LeaveRecord } from '@/types';

const STATUS_BADGE: Record<LeaveRecord['status'], { tone: BadgeTone; label: string }> = {
  pending: { tone: 'orange', label: 'Pending' },
  approved: { tone: 'green', label: 'Approved' },
  rejected: { tone: 'danger', label: 'Rejected' },
  cancelled: { tone: 'grey', label: 'Cancelled' },
  recorded: { tone: 'green', label: 'Recorded' },
};

export function LeaveStatusBadge({ row }: { row: LeaveRecord }) {
  const cfg = STATUS_BADGE[row.status] ?? STATUS_BADGE.recorded;
  const note =
    row.status === 'cancelled'
      ? row.cancelReason
      : row.status === 'approved' || row.status === 'rejected'
        ? (row.reviewNote ?? undefined)
        : undefined;
  return (
    <span title={note}>
      <Badge tone={cfg.tone}>{cfg.label}</Badge>
    </span>
  );
}
