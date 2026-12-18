import type { ReactNode } from 'react';
import { InstallPromptBanner } from '@/components/pwa/InstallPromptBanner';
import { UpdateAvailableBanner } from '@/components/pwa/UpdateAvailableBanner';
import { useAppRefresh, usePostUpdateNotice } from '@/hooks/useAppRefresh';

export function MobileShell({
  bottomNav,
  children,
}: {
  bottomNav: ReactNode;
  children: ReactNode;
}) {
  usePostUpdateNotice();
  const { liveAnnouncement } = useAppRefresh();

  return (
    <div className="m-shell">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
      <main className="m-main">
        <InstallPromptBanner />
        {children}
      </main>
      <UpdateAvailableBanner />
      {bottomNav}
    </div>
  );
}
