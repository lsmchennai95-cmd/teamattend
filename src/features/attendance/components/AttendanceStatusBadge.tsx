import { Badge, type BadgeTone } from '@/components/ui/Badge';
import type { AttendanceStatus } from '@/types';

const TONES: Partial<Record<AttendanceStatus, BadgeTone>> = {
  Present: 'green',
  Late: 'orange',
  'On Leave': 'purple',
};

export function AttendanceStatusBadge({ status }: { status: AttendanceStatus }) {
  return <Badge tone={TONES[status] ?? 'grey'}>{status}</Badge>;
}
