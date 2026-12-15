import type { ReactNode } from 'react';
import { InstallPromptBanner } from '@/components/pwa/InstallPromptBanner';

export function MobileShell({
  bottomNav,
  children,
}: {
  bottomNav: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="m-shell">
      <main className="m-main">
        <InstallPromptBanner />
        {children}
      </main>
      {bottomNav}
    </div>
  );
}
