import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_NAV } from '@/app/router/navigation';
import { can, claimsFromToken } from '@/lib/permissions';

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
});
