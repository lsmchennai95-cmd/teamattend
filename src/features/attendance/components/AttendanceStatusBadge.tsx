import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import type { AttendanceStatus } from '@/types';

const TONES: Partial<Record<AttendanceStatus, StatusTone>> = {
  Present: 'green',
  Late: 'late',
  'Half Day': 'orange',
  'On Leave': 'purple',
  Holiday: 'blue',
  Absent: 'danger',
  Incomplete: 'danger',
  'In Progress': 'blue',
  'Needs review': 'orange',
};

export function AttendanceStatusBadge({ status }: { status: AttendanceStatus }) {
  return <StatusBadge tone={TONES[status] ?? 'grey'}>{status}</StatusBadge>;
}
