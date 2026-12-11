import { describe, expect, it } from 'vitest';
import { deterministicUuid, transformFirebaseSnapshot } from '../../scripts/migration/transform.mjs';

describe('Firebase-to-Supabase ETL transformer', () => {
  it('produces deterministic UUIDs and preserves users, policies, attendance, leave, balances, and overlaps without loss', () => {
    const snapshot = {
      authUsers: [
        { uid: 'emp1', email: 'Arun@Example.com', displayName: 'Arun Trainee', disabled: false, customClaims: {} },
        { uid: 'adm1', email: 'Admin@Example.com', displayName: 'Ajay Admin', disabled: false, customClaims: { admin: true, role: 'admin', perms: ['policies'] } },
      ],
      users: [
        {
          uid: 'emp1',
          employeeId: 'TA-0001',
          name: 'Arun Trainee',
          email: 'arun@example.com',
          role: 'employee',
          employmentType: 'Trainee',
          joiningDate: '2026-11-01',
          assignedPolicyId: 'trainee-default',
          accountStatus: 'active',
        },
        {
          uid: 'adm1',
          employeeId: 'TA-ADMIN1',
          name: 'Ajay Admin',
          email: 'admin@example.com',
          role: 'admin',
          employmentType: 'Permanent',
          joiningDate: '2026-01-05',
          assignedPolicyId: '',
          accountStatus: 'active',
        },
      ],
      leavePolicies: [
        {
          id: 'trainee-default',
          name: 'Trainee Default',
          employmentType: 'Trainee',
          status: 'active',
          versions: [
            {
              id: 'v1',
              monthlyLeaveCredit: 1,
              allowedLateCount: 2,
              lateDeduction: 0.5,
              carryForwardEnabled: true,
              maximumCarryForward: null,
              excludeHolidaysFromLeave: true,
              effectiveFrom: '2026-12-01',
            },
          ],
        },
      ],
      holidays: [{ id: '2026-12-25', date: '2026-12-25', name: 'Christmas', active: true }],
      attendance: [
        {
          id: 'emp1_2026-12-10',
          employeeUid: 'emp1',
          attendanceDate: '2026-12-10',
          clockInAt: { __timestamp: '2026-12-10T04:30:00.000Z' },
          clockOutAt: { __timestamp: '2026-12-10T13:30:00.000Z' },
          workingMinutes: 480,
          isLate: false,
          lateMinutes: 0,
          status: 'Present',
        },
      ],
      leaveRecords: [
        {
          id: 'lv1',
          employeeUid: 'emp1',
          startDate: '2026-12-14',
          endDate: '2026-12-14',
          leaveType: 'Full Day',
          duration: 1,
          dates: ['2026-12-14'],
          status: 'recorded',
          reason: 'Personal',
        },
        {
          id: 'lv2',
          employeeUid: 'emp1',
          startDate: '2026-12-14',
          endDate: '2026-12-14',
          leaveType: 'Full Day',
          duration: 1,
          dates: ['2026-12-14'],
          status: 'recorded',
          reason: 'Legacy overlap',
        },
      ],
      leaveTransactions: [
        {
          id: 'tx1',
          employeeUid: 'emp1',
          month: '2026-12',
          type: 'accrual',
          amount: 1,
          policyId: 'trainee-default',
          version: 'v1',
        },
        {
          id: 'tx2',
          employeeUid: 'emp1',
          month: '2026-12',
          type: 'leave_used',
          amount: -1,
          refId: 'lv1',
        },
      ],
      monthlySummaries: [],
      auditLogs: [],
      registrationRequests: [],
      officeSettings: { timezone: 'Asia/Kolkata' },
    };

    const first = transformFirebaseSnapshot(snapshot);
    const second = transformFirebaseSnapshot(snapshot);

    expect(first.tables.profiles[0].id).toBe(second.tables.profiles[0].id);
    expect(first.tables.profiles[0].id).toBe(deterministicUuid('profile', 'emp1'));
    expect(first.report.counts.employees).toBe(2);
    expect(first.report.counts.leaveRequests).toBe(2);
    expect(first.report.counts.leaveRequestDays).toBe(1);
    expect(first.report.overlappingLeaveRecords).toEqual([
      { legacyRecordId: 'lv2', employeeUid: 'emp1', conflictDate: '2026-12-14' },
    ]);
    expect(first.tables.employeeLeaveBalances.find((b) => b.employee_id === deterministicUuid('employee', 'emp1'))).toEqual({
      employee_id: deterministicUuid('employee', 'emp1'),
      available_days: 0,
      used_days: 1,
    });
    expect(first.authInviteManifest.every((u) => u.onboardingAction === 'send_password_reset_or_invite')).toBe(true);
  });
});
