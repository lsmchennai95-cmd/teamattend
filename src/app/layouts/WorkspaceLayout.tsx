import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/navigation/AppShell';
import type { NavSection } from '@/components/navigation/types';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { useSession } from '@/features/auth/hooks/useSession';
import { isAdminRole, roleLabel } from '@/features/auth/roleHome';
import { signOut } from '@/features/auth/services/authService';
import { OfficeConfigProvider } from '@/features/settings/OfficeConfigProvider';
import { can } from '@/lib/permissions';
import { EXTRA_TITLES } from '../router/navigation';

/** Shared authenticated shell: AppShell (Sidebar, TopBar, BottomTabs) + routed page content. */
export function WorkspaceLayout({ sections: allSections }: { sections: NavSection[] }) {
  const { profile, claims } = useSession();
  const sections = allSections
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.cap || can(claims, i.cap)) }))
    .filter((s) => s.items.length);
  const { pathname } = useLocation();
  const items = sections.flatMap((s) => s.items);
  const title =
    items.find((i) => i.path === pathname)?.label ??
    EXTRA_TITLES[pathname] ??
    (pathname.startsWith('/admin/employees/') ? 'Employee profile' : 'Dashboard');

  const isEmployeeArea = pathname.startsWith('/employee');
  const bottomTabs = isEmployeeArea
    ? items
        .filter((i) => ['/employee/dashboard', '/employee/attendance', '/employee/leave'].includes(i.path))
        .map((i) => ({
          ...i,
          shortLabel: i.path === '/employee/dashboard' ? 'Home' : i.label,
        }))
    : items
        .filter((i) => ['/admin/dashboard', '/admin/employees', '/admin/leave-records'].includes(i.path))
        .map((i) => ({
          ...i,
          shortLabel:
            i.path === '/admin/dashboard' ? 'Home' : i.path === '/admin/leave-records' ? 'Leave' : i.label,
        }));

  const isMobileHome = pathname === '/employee/dashboard';

  return (
    <OfficeConfigProvider>
      <AppShell
        sections={sections}
        title={title}
        userName={profile?.name}
        userCaption={
          profile ? (isAdminRole(profile.role) ? roleLabel(profile.role) : profile.employmentType) : undefined
        }
        onSignOut={() => void signOut()}
        bottomTabs={bottomTabs}
        isMobileHome={isMobileHome}
      >
        <Suspense fallback={<SkeletonRows rows={4} />}>
          <Outlet />
        </Suspense>
      </AppShell>
    </OfficeConfigProvider>
  );
}
