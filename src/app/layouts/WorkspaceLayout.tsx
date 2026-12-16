import { Suspense, useMemo } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/navigation/AppShell';
import type { NavSection } from '@/components/navigation/types';
import { BottomNav, MobileShell } from '@/components/mobile';
import { RouteErrorBoundary } from '@/components/feedback/RouteErrorBoundary';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { useSession } from '@/features/auth/hooks/useSession';
import { isAdminRole, roleLabel } from '@/features/auth/roleHome';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { subscribeAllLeave } from '@/services/supabase/leave.service';
import { signOut } from '@/services/supabase/auth.service';
import { OfficeConfigProvider } from '@/features/settings/OfficeConfigProvider';
import { can } from '@/lib/permissions';
import { EXTRA_TITLES } from '../router/navigation';

/** Shared authenticated shell: desktop keeps AppShell, mobile (< 768px) uses MobileShell + BottomNav. */
export function WorkspaceLayout({ sections: allSections }: { sections: NavSection[] }) {
  const { profile, claims } = useSession();
  const isMobile = useIsMobile();
  const isAdmin = profile ? isAdminRole(profile.role) : claims.isAdmin;
  const adminLeave = useLiveQuery(isMobile && isAdmin ? subscribeAllLeave : null, []);
  const pendingLeaveCount = useMemo(
    () => adminLeave.data.filter((l) => l.status === 'pending').length,
    [adminLeave.data],
  );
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
      {isMobile ? (
        <MobileShell
          bottomNav={
            <BottomNav
              role={profile?.role ?? (isAdmin ? 'admin' : 'employee')}
              pendingLeaveCount={pendingLeaveCount}
            />
          }
        >
          <RouteErrorBoundary>
            <Suspense fallback={<SkeletonRows rows={4} />}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </MobileShell>
      ) : (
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
          <RouteErrorBoundary>
            <Suspense fallback={<SkeletonRows rows={4} />}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </AppShell>
      )}
    </OfficeConfigProvider>
  );
}
