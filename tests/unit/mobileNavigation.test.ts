import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_NAV } from '@/app/router/navigation';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { can, claimsFromToken } from '@/lib/permissions';
import { istInstant } from '@/lib/time';

describe('Mobile-first role-based navigation and guards', () => {
  it('enforces capability gates for Roles & access and Audit logs', () => {
    const employee = claimsFromToken({ admin: false, role: 'employee' });
    const admin = claimsFromToken({ admin: true, role: 'admin', perms: [] });
    const superAdmin = claimsFromToken({ admin: true, role: 'super_admin', perms: [] });

    expect(can(employee, 'manageEmployees')).toBe(false);
    expect(can(employee, 'manageAdmins')).toBe(false);
    expect(can(employee, 'viewAuditLogs')).toBe(false);

    expect(can(admin, 'manageEmployees')).toBe(true);
    expect(can(admin, 'manageAdmins')).toBe(false);
    expect(can(admin, 'viewAuditLogs')).toBe(false);

    expect(can(superAdmin, 'manageAdmins')).toBe(true);
    expect(can(superAdmin, 'viewAuditLogs')).toBe(true);

    const adminNavItems = ADMIN_NAV.flatMap((s) => s.items);
    const rolesItem = adminNavItems.find((i) => i.path === '/admin/roles');
    const auditItem = adminNavItems.find((i) => i.path === '/admin/audit-logs');
    expect(rolesItem?.cap).toBe('manageAdmins');
    expect(auditItem?.cap).toBe('viewAuditLogs');
  });

  it('guards /roles, /audit, /admin/roles, and /admin/audit-logs in AppRouter', () => {
    const routerCode = readFileSync(path.resolve('src/app/router/AppRouter.tsx'), 'utf8');
    expect(routerCode).toContain('path="/employee" element={<RequireRole area="employee" />}');
    expect(routerCode).toContain('path="/admin" element={<RequireRole area="admin" />}');
    expect(routerCode).toContain('path="profile"');
    expect(routerCode).toContain('path="more"');
    expect(routerCode).toContain('path="roles"');
    expect(routerCode).toContain('path="/roles"');
    expect(routerCode).toContain('path="/audit"');
    expect(routerCode).toContain('cap="manageAdmins"');
    expect(routerCode).toContain('cap="viewAuditLogs"');
  });

  it('configures 4 employee tabs and 5 admin tabs with pending badge in BottomNav', () => {
    const navCode = readFileSync(path.resolve('src/components/mobile/BottomNav.tsx'), 'utf8');
    expect(navCode).toContain("label: 'Home', path: '/employee/dashboard'");
    expect(navCode).toContain("label: 'Attendance', path: '/employee/attendance'");
    expect(navCode).toContain("label: 'Leave', path: '/employee/leave'");
    expect(navCode).toContain("label: 'Profile', path: '/employee/profile'");

    expect(navCode).toContain("label: 'Overview', path: '/admin/dashboard'");
    expect(navCode).toContain("label: 'People', path: '/admin/employees'");
    expect(navCode).toContain("label: 'Attendance', path: '/admin/attendance'");
    expect(navCode).toContain("label: 'Leave'");
    expect(navCode).toContain("path: '/admin/leave-records'");
    expect(navCode).toContain("label: 'More', path: '/admin/more'");
    expect(navCode).toContain('<NavLink');
    expect(navCode).toContain('m-bottom-badge');
  });

  it('prevents self-role modification and last super admin demotion in RolesAccessPage', () => {
    const rolesCode = readFileSync(path.resolve('src/features/employees/pages/RolesAccessPage.tsx'), 'utf8');
    expect(rolesCode).toContain('You cannot change your own role.');
    expect(rolesCode).toContain('Cannot remove the last active Super Admin.');
    expect(rolesCode).toContain('Locked');
  });

  it('builds mobile attendance month map with priority holiday > leave > attendance and hides future dots', () => {
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-10',
      joiningDate: '2026-12-01',
      attendanceRows: [
        {
          id: 'att-1',
          employeeUid: 'u1',
          attendanceDate: '2026-12-01',
          clockInAt: istInstant('2026-12-01', '10:05').toISOString(),
          clockOutAt: istInstant('2026-12-01', '19:00').toISOString(),
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 480,
        },
        {
          id: 'att-2',
          employeeUid: 'u1',
          attendanceDate: '2026-12-02',
          clockInAt: istInstant('2026-12-02', '10:30').toISOString(),
          clockOutAt: istInstant('2026-12-02', '19:00').toISOString(),
          status: 'Late',
          isLate: true,
          lateMinutes: 30,
          workingMinutes: 450,
        },
        {
          id: 'att-3',
          employeeUid: 'u1',
          attendanceDate: '2026-12-03',
          clockInAt: istInstant('2026-12-03', '10:00').toISOString(),
          clockOutAt: null,
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 0,
        },
      ],
      leaveRows: [
        {
          id: 'lv-1',
          employeeUid: 'u1',
          startDate: '2026-12-03',
          endDate: '2026-12-03',
          leaveType: 'Full Day',
          duration: 1,
          reason: 'Personal',
          status: 'approved',
          dates: ['2026-12-03'],
        },
        {
          id: 'lv-2',
          employeeUid: 'u1',
          startDate: '2026-12-04',
          endDate: '2026-12-04',
          leaveType: 'Full Day',
          duration: 1,
          reason: 'Pending',
          status: 'pending',
          dates: ['2026-12-04'],
        },
      ],
      holidayRows: [
        { id: '2026-12-03', date: '2026-12-03', name: 'State Day', type: 'government', active: true },
        { id: '2026-12-25', date: '2026-12-25', name: 'Company Break', type: 'company', active: true },
      ],
      holidaysMap: new Map([
        ['2026-12-03', 'State Day'],
        ['2026-12-25', 'Company Break'],
      ]),
      config: DEFAULT_OFFICE_CONFIG,
    });

    // 2026-12-01 is Tuesday -> 1 leading Monday blank cell
    expect(model.leadingEmptyCells).toBe(1);
    expect(model.byDate.get('2026-12-01')?.dotKind).toBe('present');
    expect(model.byDate.get('2026-12-02')?.dotKind).toBe('late');
    // 2026-12-03 has holiday + leave + attendance -> holiday wins
    expect(model.byDate.get('2026-12-03')?.kind).toBe('holiday');
    expect(model.byDate.get('2026-12-03')?.dotKind).toBe('gov_holiday');
    expect(model.byDate.get('2026-12-03')?.tint).toBe('pink');
    // 2026-12-04 has pending leave
    expect(model.byDate.get('2026-12-04')?.dotKind).toBe('pending_leave');
    // 2026-12-25 is future -> no dot, keeps company holiday tint
    expect(model.byDate.get('2026-12-25')?.isFuture).toBe(true);
    expect(model.byDate.get('2026-12-25')?.dotKind).toBeNull();
    expect(model.byDate.get('2026-12-25')?.tint).toBe('teal');

    const homeSource = readFileSync(path.resolve('src/features/dashboard/employee/EmployeeHomeMobile.tsx'), 'utf8');
    expect(homeSource).not.toContain('Registered location');
    expect(homeSource).not.toContain('Working from home');
    expect(homeSource).not.toContain('DayStrip');
    expect(homeSource).toContain('HomeHeader');
    expect(homeSource).toContain('GreetingBlock');
    expect(homeSource).toContain('StatCard');
    expect(homeSource).toContain('HeroCard');
    expect(homeSource).toContain('WeekStrip');
  });
});
