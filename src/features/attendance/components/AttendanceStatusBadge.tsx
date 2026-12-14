import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import type { AttendanceStatus } from '@/types';

const TONES: Partial<Record<AttendanceStatus, StatusTone>> = {
  Present: 'green',
  Late: 'orange',
  'Half Day': 'orange',
  'On Leave': 'purple',
  Holiday: 'blue',
  Absent: 'danger',
  Incomplete: 'danger',
  'In Progress': 'blue',
};

export function AttendanceStatusBadge({ status }: { status: AttendanceStatus }) {
  return <StatusBadge tone={TONES[status] ?? 'grey'}>{status}</StatusBadge>;
}
