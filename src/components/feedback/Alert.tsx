import type { ReactNode } from 'react';

export function Alert({ tone, children }: { tone: 'success' | 'error'; children: ReactNode }) {
  return (
    <div className={tone === 'success' ? 'success-alert' : 'error-alert'} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}
