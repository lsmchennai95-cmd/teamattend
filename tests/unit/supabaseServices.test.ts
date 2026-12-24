import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@supabase/supabase-js';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { addDays, weekdayOfKey } from '@/lib/time';
import { officeToday } from '@/utils/date';

const EMPTY_HOLIDAYS = new Map<string, string>();

function nextWorkingDay(): string {
  let d = officeToday();
  while (weekdayOfKey(d) === 0) d = addDays(d, 1);
  return d;
}

const { rpcMock, functionsInvokeMock, fromMock, authMock, channelMock, removeChannelMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  functionsInvokeMock: vi.fn(),
  fromMock: vi.fn(),
  authMock: {
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
  },
  channelMock: {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  },
  removeChannelMock: vi.fn(),
}));

vi.mock('@/services/supabase/client', () => ({
  supabaseReady: true,
  supabaseConfigError: null,
  SupabaseNotConfiguredError: class extends Error {},
  supabase: {
    auth: authMock,
    rpc: rpcMock,
    functions: { invoke: functionsInvokeMock },
    from: fromMock,
    channel: vi.fn(() => channelMock),
    removeChannel: removeChannelMock,
  },
  requireSupabase: () => ({
    auth: authMock,
    rpc: rpcMock,
    functions: { invoke: functionsInvokeMock },
    from: fromMock,
    channel: vi.fn(() => channelMock),
    removeChannel: removeChannelMock,
  }),
}));

/** Builds a fluent PostgREST query mock resolving with `{ data, error }`. */
function mockQuery(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    lte: vi.fn(() => chain),
    lt: vi.fn(() => chain),
    or: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    insert: vi.fn(() => Promise.resolve(result)),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

import { loadSessionDetails, login, requestAccess, resetPassword, updatePassword } from '@/services/supabase/auth.service';
import { createEmployee, setEmployeeStatus, updateEmployee } from '@/services/supabase/employees.service';
import { clockIn, clockInBlockedReason, clockOut, correctAttendance } from '@/services/supabase/attendance.service';
import {
  cancelLeaveRequest,
  closeMonth,
  reviewLeaveRequest,
  saveLeaveType,
  submitLeaveRequest,
} from '@/services/supabase/leave.service';
import { addPolicyVersion, assignPolicy, createPolicy, loadAllPolicies } from '@/services/supabase/leave-policy.service';
import { saveHoliday, saveOfficeSettings } from '@/services/supabase/office-settings.service';
import { fetchAuditLogs, updateUserRole } from '@/services/supabase/admin.service';

describe('Supabase domain services (Phases 4–6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpcMock.mockResolvedValue({ data: null, error: null });
    functionsInvokeMock.mockResolvedValue({ data: { ok: true }, error: null });
    authMock.signInWithPassword.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    authMock.signUp.mockResolvedValue({ data: { user: { id: 'u-new', email: 'new@team.test' } }, error: null });
    authMock.signOut.mockResolvedValue({ error: null });
    authMock.resetPasswordForEmail.mockResolvedValue({ error: null });
    authMock.updateUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
  });

  it('handles Supabase login, password reset, registration request + signOut, and RBAC session details', async () => {
    await login(' Alice@Team.Test ', 'secret123', true);
    expect(authMock.signInWithPassword).toHaveBeenCalledWith({
      email: 'alice@team.test',
      password: 'secret123',
    });

    await resetPassword(' ALICE@Team.Test ');
    expect(authMock.resetPasswordForEmail).toHaveBeenCalledWith('alice@team.test', expect.any(Object));

    await updatePassword('NewStrongPassword1!');
    expect(authMock.updateUser).toHaveBeenCalledWith({ password: 'NewStrongPassword1!' });

    fromMock.mockImplementation((table: string) => {
      if (table === 'registration_requests') return mockQuery({ data: null, error: null });
      if (table === 'profiles') {
        return mockQuery({
          data: { id: 'u1', email: 'admin@team.test', full_name: 'Admin User', created_at: '2026-12-01T00:00:00Z' },
          error: null,
        });
      }
      if (table === 'employees') {
        return mockQuery({
          data: {
            id: 'emp-1',
            profile_id: 'u1',
            employee_code: 'TA-0001',
            employment_type: 'Permanent',
            department: 'Engineering',
            joining_date: '2026-12-01',
            account_status: 'active',
            assigned_policy_id: 'permanent-default',
          },
          error: null,
        });
      }
      if (table === 'user_roles') {
        return mockQuery({ data: { role: 'admin', permissions: ['policies'] }, error: null });
      }
      return mockQuery({ data: null, error: null });
    });

    await requestAccess('New Hire', 'New@Team.Test', 'Password123!');
    expect(authMock.signOut).toHaveBeenCalledTimes(1);

    const session = await loadSessionDetails({ id: 'u1', email: 'admin@team.test' } as User);
    expect(session.isAdminClaim).toBe(true);
    expect(session.claims.isSuperAdmin).toBe(false);
    expect(session.claims.perms).toEqual(['policies']);
    expect(session.profile?.employeeRecordId).toBe('emp-1');
    expect(session.profile?.role).toBe('admin');
  });

  it('calls server-authoritative clock-in, clock-out, and admin attendance correction RPCs', async () => {
    expect(clockInBlockedReason('2026-12-13', DEFAULT_OFFICE_CONFIG, EMPTY_HOLIDAYS)).toMatch(/Weekly holiday/);
    expect(clockInBlockedReason('2026-12-10', DEFAULT_OFFICE_CONFIG, new Map([['2026-12-10', 'Founder Day']]))).toMatch(
      /Founder Day/,
    );
    expect(clockInBlockedReason('2026-12-10', DEFAULT_OFFICE_CONFIG, EMPTY_HOLIDAYS)).toBeNull();

    await clockIn();
    await clockOut();
    expect(rpcMock).toHaveBeenNthCalledWith(1, 'clock_in');
    expect(rpcMock).toHaveBeenNthCalledWith(2, 'clock_out');

    fromMock.mockImplementation(() => mockQuery({ data: { id: 'emp-1' }, error: null }));
    await correctAttendance(
      {
        employee: { uid: 'u1', employeeId: 'TA-0001' },
        attendanceDate: '2026-12-10',
        clockInAt: new Date('2026-12-10T04:30:00Z'),
        clockOutAt: new Date('2026-12-10T13:30:00Z'),
        reason: 'Forgot to clock out on Friday',
      },
      'admin-1',
    );
    expect(rpcMock).toHaveBeenCalledWith('correct_attendance', {
      p_employee_id: 'emp-1',
      p_attendance_date: '2026-12-10',
      p_clock_in: '2026-12-10T04:30:00.000Z',
      p_clock_out: '2026-12-10T13:30:00.000Z',
      p_reason: 'Forgot to clock out on Friday',
    });
  });

  it('enforces pending -> approved / rejected / cancelled leave workflow and leave type management', async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === 'leave_types') {
        return mockQuery({
          data: [{ id: 'lt-1', code: 'annual', name: 'Annual Leave', description: '', counts_toward_balance: true, allow_half_day: true, is_active: true }],
          error: null,
        });
      }
      return mockQuery({ data: { id: 'emp-1' }, error: null });
    });

    const targetDate = nextWorkingDay();

    rpcMock.mockResolvedValue({ data: { id: 'req-123' }, error: null });
    const reqId = await submitLeaveRequest(
      {
        employeeUid: 'u1',
        employeeRecordId: 'emp-1',
        actorUid: 'u1',
        byAdmin: false,
        input: {
          type: 'Full Day',
          startDate: targetDate,
          endDate: targetDate,
          reason: 'Personal appointment',
        },
      },
      { config: DEFAULT_OFFICE_CONFIG, holidays: EMPTY_HOLIDAYS, excludeHolidays: true },
    );
    expect(reqId).toBe('req-123');
    expect(rpcMock).toHaveBeenCalledWith('submit_leave_request', expect.objectContaining({
      p_leave_type_id: 'lt-1',
      p_duration_mode: 'full_day',
      p_start_date: targetDate,
      p_target_employee_id: null,
    }));

    await expect(reviewLeaveRequest('req-123', 'rejected', 'no')).rejects.toThrow(/at least 5/);
    await reviewLeaveRequest('req-123', 'approved', 'Approved by manager');
    expect(rpcMock).toHaveBeenCalledWith('review_leave_request', {
      p_request_id: 'req-123',
      p_decision: 'approved',
      p_note: 'Approved by manager',
    });

    await cancelLeaveRequest('req-123', 'Plans changed — working normal day', 'admin-1', '');
    expect(rpcMock).toHaveBeenCalledWith('cancel_leave_request', {
      p_request_id: 'req-123',
      p_reason: 'Plans changed — working normal day',
    });

    await saveLeaveType({
      code: 'sick',
      name: 'Sick Leave',
      description: 'Medical',
      countsTowardBalance: true,
      allowHalfDay: true,
      isActive: true,
    });
    expect(rpcMock).toHaveBeenCalledWith('save_leave_type', expect.objectContaining({ p_code: 'sick' }));

    rpcMock.mockResolvedValueOnce({ data: { closed: 4 }, error: null });
    const closed = await closeMonth('2026-12', 'admin-1', {
      config: DEFAULT_OFFICE_CONFIG,
      holidays: EMPTY_HOLIDAYS,
      today: '2027-01-05',
    });
    expect(closed.closed).toBe(4);
  });

  it('calls admin-provision Edge Function and admin RPCs for employees, roles, policies, settings, holidays, and audits', async () => {
    functionsInvokeMock.mockResolvedValueOnce({ data: { employee: { profile_id: 'u-emp' } }, error: null });
    const newUid = await createEmployee(
      {
        employeeId: '',
        name: 'Kiran Nair',
        email: 'kiran@team.test',
        employmentType: 'Trainee',
        joiningDate: '2026-12-01',
        assignedPolicyId: 'trainee-default',
        accountStatus: 'active',
        department: 'Design',
      },
      'super-1',
    );
    expect(newUid).toBe('u-emp');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-provision', {
      body: expect.objectContaining({ action: 'create_employee', email: 'kiran@team.test' }),
    });

    await updateUserRole('u-emp', 'admin', ['policies']);
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-provision', {
      body: { action: 'set_role', targetUserId: 'u-emp', role: 'admin', permissions: ['policies'] },
    });

    await updateEmployee(
      {
        uid: 'u-emp',
        employeeRecordId: 'emp-9',
        employeeId: 'TA-0009',
        name: 'Kiran Nair',
        email: 'kiran@team.test',
        role: 'employee',
        employmentType: 'Trainee',
        joiningDate: '2026-12-01',
        assignedPolicyId: 'trainee-default',
        accountStatus: 'active',
      },
      { name: 'Kiran Nair', employmentType: 'Permanent', joiningDate: '2026-12-01', department: 'Design' },
      'admin-1',
    );
    expect(rpcMock).toHaveBeenCalledWith('update_employee_profile', expect.objectContaining({
      p_employee_id: 'emp-9',
      p_employment_type: 'Permanent',
    }));

    await setEmployeeStatus(
      {
        uid: 'u-emp',
        employeeRecordId: 'emp-9',
        employeeId: 'TA-0009',
        name: 'Kiran Nair',
        email: 'kiran@team.test',
        role: 'employee',
        employmentType: 'Permanent',
        joiningDate: '2026-12-01',
        assignedPolicyId: 'trainee-default',
        accountStatus: 'active',
      },
      'inactive',
      'admin-1',
    );
    expect(rpcMock).toHaveBeenCalledWith('set_employee_account_status', {
      p_employee_id: 'emp-9',
      p_status: 'inactive',
    });

    rpcMock.mockResolvedValueOnce({ data: 'policy-1', error: null });
    const policyId = await createPolicy(
      {
        name: 'Engineering Leave Policy',
        employmentType: 'Permanent',
        version: {
          monthlyLeaveCredit: 2,
          allowedLateCount: 4,
          lateDeduction: 0.5,
          carryForwardEnabled: true,
          maximumCarryForward: null,
          excludeHolidaysFromLeave: true,
          effectiveFrom: '2027-01-01',
        },
      },
      { actorUid: 'super-1', lastClosedMonth: '2026-11', today: '2026-12-10' },
    );
    expect(policyId).toBe('policy-1');

    rpcMock.mockResolvedValueOnce({ data: 2, error: null });
    const vLabel = await addPolicyVersion(
      {
        id: 'policy-1',
        name: 'Engineering Leave Policy',
        employmentType: 'Permanent',
        status: 'active',
        versions: [],
      },
      {
        monthlyLeaveCredit: 2.5,
        allowedLateCount: 4,
        lateDeduction: 0.5,
        carryForwardEnabled: true,
        maximumCarryForward: 10,
        excludeHolidaysFromLeave: true,
        effectiveFrom: '2027-02-01',
      },
      { actorUid: 'super-1', lastClosedMonth: '2026-11', today: '2026-12-10' },
    );
    expect(vLabel).toBe('v2');

    fromMock.mockImplementation((table: string) => {
      if (table === 'leave_policies') {
        return mockQuery({
          data: [
            {
              id: 'trainee-default',
              name: 'Trainee',
              employment_type: 'Trainee',
              status: 'active',
              created_at: '2026-12-01T00:00:00Z',
              versions: [],
            },
          ],
          error: null,
        });
      }
      if (table === 'audit_logs') {
        return mockQuery({
          data: [
            {
              id: 'a1',
              action: 'leave.approve',
              actor_user_id: 'admin-1',
              target_employee_id: 'emp-1',
              before_data: null,
              after_data: { status: 'approved' },
              reason: 'OK',
              created_at: '2026-12-10T05:00:00Z',
              target: { profile_id: 'u1' },
            },
          ],
          error: null,
        });
      }
      return mockQuery({ data: { id: 'emp-9' }, error: null });
    });

    const loaded = await loadAllPolicies();
    expect(loaded[0]?.id).toBe('trainee-default');

    await assignPolicy('u-emp', [], { policyId: 'policy-1', effectiveFrom: '2027-01-01' }, 'admin-1');
    expect(rpcMock).toHaveBeenCalledWith('assign_employee_policy', {
      p_employee_id: 'emp-9',
      p_policy_id: 'policy-1',
      p_effective_from: '2027-01-01',
    });

    await saveOfficeSettings(DEFAULT_OFFICE_CONFIG, null, 'super-1');
    expect(rpcMock).toHaveBeenCalledWith('save_office_settings', expect.objectContaining({ p_half_day_max_hours: 4 }));

    await saveHoliday({ date: '2027-01-26', name: 'Republic Day', active: true }, 'admin-1');
    expect(rpcMock).toHaveBeenCalledWith('save_holiday', expect.objectContaining({ p_date: '2027-01-26', p_active: true }));

    const logs = await fetchAuditLogs({ action: 'leave.approve' });
    expect(logs[0]?.action).toBe('leave.approve');
    expect(logs[0]?.targetEmployeeUid).toBe('u1');
  });
});
