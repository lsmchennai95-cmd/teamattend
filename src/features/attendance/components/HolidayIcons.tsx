import { Landmark, TreePalm } from 'lucide-react';
import type { HolidayKind } from '../utils/mobileCalendarMap';

/** Compact oil lamp (diya) SVG icon for festival / optional holidays. */
export function DiyaIcon({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 3c1.6 2 2.2 3.3 2.2 4.6a2.2 2.2 0 1 1-4.4 0C9.8 6.3 10.4 5 12 3Z" />
      <path d="M4 13h16c0 4.4-3.6 7-8 7s-8-2.6-8-7Z" />
      <path d="M8 20h8" />
    </svg>
  );
}

export function HolidayCategoryIcon({
  kind,
  size = 12,
  className,
}: {
  kind: HolidayKind;
  size?: number;
  className?: string;
}) {
  if (kind === 'company') {
    return <TreePalm size={size} strokeWidth={2.2} className={className} aria-hidden="true" />;
  }
  if (kind === 'optional') {
    return <DiyaIcon size={size} className={className} />;
  }
  return <Landmark size={size} strokeWidth={2.2} className={className} aria-hidden="true" />;
}
