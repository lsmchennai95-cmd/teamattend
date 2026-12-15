import { NavLink } from 'react-router-dom';
import {
  CalendarCheck2,
  ClipboardList,
  Home,
  LayoutGrid,
  Leaf,
  MoreHorizontal,
  UserCircle2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { isAdminRole } from '@/features/auth/roleHome';
import type { Role } from '@/types';

interface TabDef {
  label: string;
  path: string;
  icon: LucideIcon;
  badge?: number;
}

export function BottomNav({
  role,
  pendingLeaveCount = 0,
}: {
  role: Role;
  pendingLeaveCount?: number;
}) {
  const tabs: TabDef[] = isAdminRole(role)
    ? [
        { label: 'Overview', path: '/admin/dashboard', icon: LayoutGrid },
        { label: 'People', path: '/admin/employees', icon: Users },
        { label: 'Attendance', path: '/admin/attendance', icon: CalendarCheck2 },
        {
          label: 'Leave',
          path: '/admin/leave-records',
          icon: ClipboardList,
          badge: pendingLeaveCount > 0 ? pendingLeaveCount : undefined,
        },
        { label: 'More', path: '/admin/more', icon: MoreHorizontal },
      ]
    : [
        { label: 'Home', path: '/employee/dashboard', icon: Home },
        { label: 'Attendance', path: '/employee/attendance', icon: CalendarCheck2 },
        { label: 'Leave', path: '/employee/leave', icon: Leaf },
        { label: 'Profile', path: '/employee/profile', icon: UserCircle2 },
      ];

  return (
    <nav className="m-bottom-nav" aria-label="Primary mobile navigation">
      {tabs.map(({ label, path, icon: Icon, badge }) => (
        <NavLink
          key={path}
          to={path}
          aria-label={badge ? `${label}, ${badge} pending` : label}
          className={({ isActive }) => `m-bottom-tab ${isActive ? 'is-active' : ''}`}
        >
          {({ isActive }) => (
            <>
              <span className="m-bottom-tab-icon" aria-hidden="true">
                <Icon size={20} strokeWidth={2} />
                {badge !== undefined && (
                  <span className="m-bottom-badge" aria-hidden="true">
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>
              {isActive && <span className="m-bottom-tab-label">{label}</span>}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
