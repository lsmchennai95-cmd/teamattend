import type { Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';
import { formatDate, formatDateTime } from '@/utils/date';
import { LeaveStatusBadge } from './LeaveStatusBadge';

export type LeaveRow = WithId<LeaveRecord>;

/** Shared leave table columns for employee history and admin records. */
export const LEAVE_COLUMNS: Column<LeaveRow>[] = [
  { key: 'start', header: 'Start', render: (r) => formatDate(r.startDate), searchValue: (r) => r.startDate },
  { key: 'end', header: 'End', render: (r) => formatDate(r.endDate) },
  {
    key: 'type',
    header: 'Type',
    render: (r) => (r.leaveTypeName ? `${r.leaveTypeName} · ${r.leaveType}` : r.leaveType),
    searchValue: (r) => `${r.leaveTypeName ?? ''} ${r.leaveType}`,
  },
  { key: 'duration', header: 'Days', render: (r) => <Badge tone="purple">{r.duration}d</Badge> },
  {
    key: 'status',
    header: 'Status',
    render: (r) => <LeaveStatusBadge row={r} />,
    searchValue: (r) => r.status ?? 'recorded',
  },
  { key: 'reason', header: 'Reason', render: (r) => r.reason || '—', searchValue: (r) => r.reason ?? '' },
  { key: 'created', header: 'Submitted', render: (r) => formatDateTime(r.createdAt) },
];
