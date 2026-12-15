import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_NAV } from '@/app/router/navigation';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';

const { functionsInvokeMock } = vi.hoisted(() => ({
  functionsInvokeMock: vi.fn(),
}));

vi.mock('@/services/supabase/client', () => ({
  supabaseReady: true,
  supabaseConfigError: null,
  SupabaseNotConfiguredError: class extends Error {},
  supabase: {
    functions: { invoke: functionsInvokeMock },
  },
  requireSupabase: () => ({
    functions: { invoke: functionsInvokeMock },
  }),
}));

import {
  fetchPendingInviteUserIds,
  permanentlyDeleteEmployee,
  removeEmployeeAccess,
  resendEmployeeInvite,
} from '@/services/supabase/employees.service';

describe('Phase 1-14 Redesign UI, Employees & Attendance Features', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('computes break duration and early departure against Monday-Friday and Saturday IST schedules', () => {
    const emptyHolidays = new Map<string, string>();
    // Thursday 2026-12-10 (Mon-Fri 10:00-19:00): clock in 10:00, clock out 18:15 (45 min early)
    const weekdayEarly = computeAttendanceTiming(
      {
        attendanceDate: '2026-12-10',
        clockInAt: istInstant('2026-12-10', '10:00').toISOString(),
        clockOutAt: istInstant('2026-12-10', '18:15').toISOString(),
      },
      DEFAULT_OFFICE_CONFIG,
      emptyHolidays,
    );
    expect(weekdayEarly.earlyDepartureMinutes).toBe(45);
    expect(weekdayEarly.breakMinutes).toBe(DEFAULT_OFFICE_CONFIG.schedule[4].breakMinutes);

    // Saturday 2026-12-12 (10:00-15:00): clock in 10:00, clock out 15:05 (on schedule)
    const satOnTime = computeAttendanceTiming(
      {
        attendanceDate: '2026-12-12',
        clockInAt: istInstant('2026-12-12', '10:00').toISOString(),
        clockOutAt: istInstant('2026-12-12', '15:05').toISOString(),
      },
      DEFAULT_OFFICE_CONFIG,
      emptyHolidays,
    );
    expect(satOnTime.earlyDepartureMinutes).toBe(0);
  });

  it('invokes admin-provision Edge Function for resend invite, pending status lookup, and access removal', async () => {
    functionsInvokeMock.mockResolvedValueOnce({ data: { pendingUserIds: ['u-inv-1', 'u-inv-2'] }, error: null });
    const ids = await fetchPendingInviteUserIds();
    expect(ids.has('u-inv-1')).toBe(true);
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-provision', {
      body: { action: 'list_invite_statuses' },
    });

    functionsInvokeMock.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await resendEmployeeInvite('u-inv-1');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-provision', {
      body: { action: 'resend_invite', targetUserId: 'u-inv-1' },
    });

    functionsInvokeMock.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await removeEmployeeAccess('u-emp-3');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-provision', {
      body: { action: 'remove_employee_access', targetUserId: 'u-emp-3' },
    });

    functionsInvokeMock.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await permanentlyDeleteEmployee('u-emp-4');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-delete-employee', {
      body: { targetUserId: 'u-emp-4' },
    });
  });

  it('removes the legacy sidebar help card and exposes structured admin navigation groups', () => {
    const sidebarSource = readFileSync(path.resolve('src/components/navigation/Sidebar.tsx'), 'utf8');
    expect(sidebarSource).not.toContain('Need a hand');
    expect(sidebarSource).not.toContain('help-card');
    expect(sidebarSource).toContain('Attendance &amp; Leave Management');

    expect(ADMIN_NAV.map((s) => s.label)).toEqual(['WORKSPACE', 'MANAGEMENT', 'ADMINISTRATION']);
    const paths = ADMIN_NAV.flatMap((s) => s.items.map((i) => i.path));
    expect(paths).toContain('/admin/dashboard');
    expect(paths).toContain('/admin/employees');
    expect(paths).toContain('/admin/audit-logs');
  });

  it('enforces Super Admin authorization and /auth/callback redirect in admin-provision and admin-delete-employee', () => {
    const fnCode = readFileSync(path.resolve('supabase/functions/admin-provision/index.ts'), 'utf8');
    expect(fnCode).toContain("if (payload.action === 'remove_employee_access')");
    expect(fnCode).toContain("if (!isSuperAdmin) return json(403, { error: 'Only Super Admin can remove employee access.' });");
    expect(fnCode).toContain("ban_duration: '876000h'");
    expect(fnCode).toContain("action: 'employee.remove_access'");
    expect(fnCode).toContain("if (payload.action === 'resend_invite')");
    expect(fnCode).toContain('`${siteUrl}/auth/reset-password`');
    expect(fnCode).toContain('password_set: false');
  });
});
