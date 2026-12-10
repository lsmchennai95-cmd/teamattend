import type { ReactNode } from 'react';
import { StatusBadge, type StatusTone } from './StatusBadge';

export type BadgeTone = StatusTone;

export function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <StatusBadge tone={tone}>{children}</StatusBadge>;
}
