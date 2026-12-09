import type { ReactNode } from 'react';

export type BadgeTone = 'green' | 'orange' | 'purple' | 'grey';

export function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
