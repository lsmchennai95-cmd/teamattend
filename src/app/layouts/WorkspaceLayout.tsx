import { Suspense, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { InlineLoading } from '@/components/feedback/LoadingScreen';
import { Sidebar } from '@/components/navigation/Sidebar';
import { Topbar } from '@/components/navigation/Topbar';
import type { NavSection } from '@/components/navigation/types';
import { useSession } from '@/features/auth/hooks/useSession';
import { isAdminRole, roleLabel } from '@/features/auth/roleHome';
import { signOut } from '@/features/auth/services/authService';
import { OfficeConfigProvider } from '@/features/settings/OfficeConfigProvider';
import { can } from '@/lib/permissions';
import { EXTRA_TITLES } from '../router/navigation';

/** Shared authenticated shell: dark sidebar, top bar and routed page content. */
export function WorkspaceLayout({ sections: allSections }: { sections: NavSection[] }) {
  const { profile, claims } = useSession();
  // Navigation hides what the claims do not allow (the rules enforce it regardless).
  const sections = allSections
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.cap || can(claims, i.cap)) }))
    .filter((s) => s.items.length);
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const title =
    sections.flatMap((s) => s.items).find((i) => i.path === pathname)?.label ??
    EXTRA_TITLES[pathname] ??
    (pathname.startsWith('/admin/employees/') ? 'Employee profile' : 'Dashboard');

  return (
    <OfficeConfigProvider>
      <div className="app-shell">
        <Sidebar
          sections={sections}
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          userName={profile?.name}
          userCaption={
            profile ? (isAdminRole(profile.role) ? roleLabel(profile.role) : profile.employmentType) : undefined
          }
          onSignOut={() => void signOut()}
        />
        <main className="main">
          <Topbar title={title} userName={profile?.name} onMenu={() => setMenuOpen(!menuOpen)} />
          <div className="page">
            <Suspense fallback={<InlineLoading label="Loading page…" />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </OfficeConfigProvider>
  );
}
