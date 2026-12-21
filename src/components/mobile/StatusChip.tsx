import type { ReactNode } from 'react';

export type ChipTone =
  | 'green'
  | 'amber'
  | 'late'
  | 'red'
  | 'blue'
  | 'indigo'
  | 'pink'
  | 'grey'
  | 'orange';

const VARIANT_MAP: Record<string, ChipTone> = {
  present: 'green',
  approved: 'green',
  applied: 'green',
  active: 'green',
  'on time': 'green',
  late: 'late',
  pending: 'amber',
  'half day': 'amber',
  incomplete: 'amber',
  absent: 'red',
  rejected: 'red',
  inactive: 'red',
  'on leave': 'blue',
  'in progress': 'blue',
  admin: 'indigo',
  administrator: 'indigo',
  super_admin: 'pink',
  'super admin': 'pink',
  'super administrator': 'pink',
  employee: 'grey',
  cancelled: 'grey',
};

export function StatusChip({
  label,
  tone,
  icon,
}: {
  label: string;
  tone?: ChipTone;
  icon?: ReactNode;
}) {
  const resolvedTone = tone ?? VARIANT_MAP[label.trim().toLowerCase()] ?? 'grey';
  return (
    <span className={`m-chip tone-${resolvedTone}`}>
      {icon ? (
        <span className="m-chip-icon" aria-hidden="true">
          {icon}
        </span>
      ) : (
        <span className="m-chip-dot" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}
