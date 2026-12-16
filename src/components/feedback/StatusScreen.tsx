import type { ReactNode } from 'react';
import { AppLogo } from '@/components/brand/AppLogo';

/** Full-page message used for setup, permission and not-found states. */
export function StatusScreen({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="setup-screen">
      <div className="brandmark">
        <AppLogo variant="mark" size={38} />
      </div>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}
