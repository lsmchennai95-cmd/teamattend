import {
  CalendarCheck,
  CalendarDays,
  CalendarHeart,
  FileClock,
  FileText,
  Fingerprint,
  LayoutDashboard,
  Leaf,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import type { NavSection } from '@/components/navigation/types';

export const EMPLOYEE_NAV: NavSection[] = [
  {
    label: 'WORKSPACE',
    items: [
      { label: 'Dashboard', path: '/employee/dashboard', icon: LayoutDashboard },
      { label: 'Attendance', path: '/employee/attendance', icon: Fingerprint },
      { label: 'Leave', path: '/employee/leave', icon: Leaf },
      { label: 'My Summary', path: '/employee/summary', icon: FileText },
      { label: 'Calendar', path: '/employee/calendar', icon: CalendarDays },
    ],
  },
];

export const ADMIN_NAV: NavSection[] = [
  {
    label: 'WORKSPACE',
    items: [
      { label: 'Dashboard', path: '/admin/dashboard', icon: LayoutDashboard },
      { label: 'Employees', path: '/admin/employees', icon: Users },
      { label: 'Attendance', path: '/admin/attendance', icon: Fingerprint },
      { label: 'Leave records', path: '/admin/leave-records', icon: Leaf },
      { label: 'Salary list', path: '/admin/salaries', icon: Wallet },
      { label: 'Reports', path: '/admin/reports', icon: FileText },
    ],
  },
  {
    label: 'MANAGEMENT',
    items: [
      { label: 'Leave Policy', path: '/admin/leave-policies', icon: ShieldCheck },
      { label: 'Holiday Management', path: '/admin/holidays', icon: CalendarHeart },
      { label: 'Month Close', path: '/admin/month-close', icon: CalendarCheck, cap: 'closeMonth' },
    ],
  },
  {
    label: 'ADMINISTRATION',
    items: [
      { label: 'Office Settings', path: '/admin/office-settings', icon: Settings2 },
      { label: 'Roles & Access', path: '/admin/roles', icon: ShieldCheck, cap: 'manageAdmins' },
      { label: 'Audit Logs', path: '/admin/audit-logs', icon: FileClock, cap: 'viewAuditLogs' },
    ],
  },
];

/** Breadcrumb titles for routes that are not in the sidebar. */
export const EXTRA_TITLES: Record<string, string> = {
  '/employee/dashboard/today-leave': "Today's leave",
  '/employee/leave/credits': 'Leave Credits',
  '/employee/leave-history': 'Leave History',
  '/employee/profile': 'Profile',
  '/employee/salary': 'Salary',
  '/employee/experience': 'Experience Calculation',
  '/admin/salaries': 'Salary list',
  '/admin/settings/leave-policy': 'Leave policy settings',
  '/admin/settings/leave-policy/history': 'Leave policy history',
  '/admin/more': 'More',
};
