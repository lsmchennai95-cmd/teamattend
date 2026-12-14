import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSupabaseTestTarget, type SupabaseTestTarget } from './supabaseTargetGuard';

const target: SupabaseTestTarget = resolveSupabaseTestTarget(process.env);
const hasCredentials = Boolean(target.url && target.anonKey && target.serviceKey && target.testPassword);

async function signInAs(email: string): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(target.url, target.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password: target.testPassword });
  if (error || !data.user) {
    throw new Error(`Failed signing in ${target.mode} fixture ${email}: ${error?.message ?? 'missing user'}`);
  }
  return { client, userId: data.user.id };
}

describe.skipIf(!hasCredentials)(`Supabase ${target.mode} PostgreSQL RLS, RPC & Realtime Integration`, () => {
  let adminService: SupabaseClient;
  let superAdmin: { client: SupabaseClient; userId: string };
  let admin: { client: SupabaseClient; userId: string };
  let trainee: { client: SupabaseClient; userId: string };
  let permanent: { client: SupabaseClient; userId: string };
  let inactive: { client: SupabaseClient; userId: string };
  let traineeEmpId = '';
  let permEmpId = '';
  let inactiveEmpId = '';
  let annualLeaveTypeId = '';
  let initialClosedMonth = '';

  const cleanupTestData = async () => {
    const testEmpIds = [traineeEmpId, permEmpId, inactiveEmpId].filter(Boolean);
    const testProfileIds = [superAdmin?.userId, admin?.userId, trainee?.userId, permanent?.userId, inactive?.userId].filter(
      Boolean,
    );

    if (testEmpIds.length) {
      await adminService.from('leave_request_days').delete().in('employee_id', testEmpIds);
      await adminService.from('leave_transactions').delete().in('employee_id', testEmpIds);
      await adminService.from('leave_requests').delete().in('employee_id', testEmpIds);
      await adminService.from('attendance').delete().in('employee_id', testEmpIds);
      await adminService.from('monthly_summaries').delete().in('employee_id', testEmpIds);
      await adminService.from('employee_leave_balances').upsert(
        testEmpIds.map((id) => ({ employee_id: id, available_days: 0, used_days: 0 })),
        { onConflict: 'employee_id' },
      );
      await adminService.from('audit_logs').delete().in('target_employee_id', testEmpIds);
    }

    if (testProfileIds.length) {
      await adminService.from('audit_logs').delete().in('actor_user_id', testProfileIds);
      await adminService.from('registration_requests').delete().in('user_id', testProfileIds);
    }

    await adminService
      .from('office_settings')
      .update({ last_closed_month: initialClosedMonth })
      .eq('id', 'active');
  };

  beforeAll(async () => {
    adminService = createClient(target.url, target.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Preflight check: verify all 5 migrations have been applied before running tests
    const { data: settings, error: settingsErr } = await adminService
      .from('office_settings')
      .select('id, last_closed_month')
      .eq('id', 'active')
      .maybeSingle();
    if (settingsErr || !settings) {
      throw new Error(
        `Preflight blocked: migrations 0001-0005 must be applied on ${target.mode} target before running integration tests.`,
      );
    }
    initialClosedMonth = settings.last_closed_month ?? '';

    const { data: policies, error: polErr } = await adminService
      .from('leave_policies')
      .select('slug')
      .in('slug', ['trainee-default', 'permanent-default']);
    if (polErr || (policies ?? []).length < 2) {
      throw new Error('Preflight blocked: default leave policies from migration 0004 are missing.');
    }

    [superAdmin, admin, trainee, permanent, inactive] = await Promise.all([
      signInAs(target.emails.superAdmin),
      signInAs(target.emails.admin),
      signInAs(target.emails.trainee),
      signInAs(target.emails.permanent),
      signInAs(target.emails.inactive),
    ]);

    const { data: emps, error: empErr } = await adminService
      .from('employees')
      .select('id, profile_id')
      .in('profile_id', [trainee.userId, permanent.userId, inactive.userId]);
    if (empErr) throw new Error(`Preflight employee lookup failed: ${empErr.message}`);

    traineeEmpId = emps?.find((e) => e.profile_id === trainee.userId)?.id ?? '';
    permEmpId = emps?.find((e) => e.profile_id === permanent.userId)?.id ?? '';
    inactiveEmpId = emps?.find((e) => e.profile_id === inactive.userId)?.id ?? '';
    if (!traineeEmpId || !permEmpId || !inactiveEmpId) {
      throw new Error('Preflight blocked: dedicated staging/local test employee rows are not provisioned.');
    }

    const { data: lt } = await adminService.from('leave_types').select('id').eq('code', 'annual').single();
    annualLeaveTypeId = lt?.id ?? '';
    if (!annualLeaveTypeId) throw new Error('Preflight blocked: annual leave type from migration 0004 is missing.');

    await cleanupTestData();
  });

  afterAll(async () => {
    if (adminService) await cleanupTestData();
    await Promise.allSettled([
      superAdmin?.client.auth.signOut(),
      admin?.client.auth.signOut(),
      trainee?.client.auth.signOut(),
      permanent?.client.auth.signOut(),
      inactive?.client.auth.signOut(),
    ]);
  });

  it('verifies seeded Asia/Kolkata Mon–Fri 10–19, Sat 10–15, Sun off settings and default policies', async () => {
    const { data: settings, error } = await trainee.client.from('office_settings').select('*').eq('id', 'active').single();
    expect(error).toBeNull();
    expect(settings.timezone).toBe('Asia/Kolkata');
    expect(settings.schedule['0'].working).toBe(false);
    expect(settings.schedule['1']).toMatchObject({ working: true, start: '10:00', end: '19:00', breakMinutes: 60 });
    expect(settings.schedule['6']).toMatchObject({ working: true, start: '10:00', end: '15:00', breakMinutes: 0 });
  });

  it('enforces RLS isolation, role boundaries, immutable profiles, and RPC grant restrictions', async () => {
    // 1. Employee sees only own employee record
    const { data: traineeEmployees } = await trainee.client.from('employees').select('id');
    expect(traineeEmployees?.map((e) => e.id)).toEqual([traineeEmpId]);

    // 2. Admin can access team records; plain Admin cannot view audit_logs or edit office_settings
    const { data: adminEmployees } = await admin.client.from('employees').select('id');
    expect((adminEmployees ?? []).length).toBeGreaterThanOrEqual(2);
    const { data: adminLogs } = await admin.client.from('audit_logs').select('id').limit(5);
    expect(adminLogs).toEqual([]);

    const { error: adminSettingsErr } = await admin.client.rpc('save_office_settings', {
      p_schedule: {},
      p_half_day_max_hours: 4,
      p_break_deduct_after_hours: 5,
      p_employees_can_record_own_leave: true,
      p_prorate_first_month: false,
    });
    expect(adminSettingsErr?.message).toMatch(/Super Admin/i);

    // 3. Super Admin can read audit_logs but cannot tamper with rows
    const { error: superLogsErr } = await superAdmin.client.from('audit_logs').select('id').limit(5);
    expect(superLogsErr).toBeNull();
    const { error: auditInsertErr } = await superAdmin.client.from('audit_logs').insert({ action: 'tamper.test' });
    expect(auditInsertErr).not.toBeNull();
    const { data: auditUpdate } = await superAdmin.client.from('audit_logs').update({ reason: 'tampered' }).select('id');
    expect(auditUpdate ?? []).toEqual([]);
    const { data: auditDelete } = await superAdmin.client.from('audit_logs').delete().select('id');
    expect(auditDelete ?? []).toEqual([]);

    // 4. Employee cannot directly write attendance or modify office settings
    const { error: directAttInsert } = await trainee.client.from('attendance').insert({
      employee_id: traineeEmpId,
      attendance_date: '2026-12-11',
      clock_in_at: new Date().toISOString(),
    });
    expect(directAttInsert).not.toBeNull();

    const { error: empSettingsErr } = await trainee.client.rpc('save_office_settings', {
      p_schedule: {},
      p_half_day_max_hours: 4,
      p_break_deduct_after_hours: 5,
      p_employees_can_record_own_leave: true,
      p_prorate_first_month: false,
    });
    expect(empSettingsErr?.message).toMatch(/Super Admin/i);

    // 5. Inactive employee cannot clock in
    const { error: inactiveClockErr } = await inactive.client.rpc('clock_in');
    expect(inactiveClockErr).not.toBeNull();

    // 6. Employees cannot alter immutable profile columns or spoof registration email
    const { error: emailTamperErr } = await trainee.client
      .from('profiles')
      .update({ email: 'spoofed@teamattend.test' })
      .eq('id', trainee.userId);
    expect(emailTamperErr).not.toBeNull();

    const { error: uidTamperErr } = await trainee.client
      .from('profiles')
      .update({ legacy_firebase_uid: 'spoof-uid' })
      .eq('id', trainee.userId);
    expect(uidTamperErr).not.toBeNull();

    const { error: regSpoofErr } = await trainee.client.from('registration_requests').insert({
      user_id: trainee.userId,
      full_name: 'Trainee Spoof',
      email: 'someone-else@teamattend.test',
      status: 'pending',
    });
    expect(regSpoofErr).not.toBeNull();

    // 7. Anon and authenticated clients cannot call internal helpers
    const anonClient = createClient(target.url, target.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error: anonHolidayErr } = await anonClient.rpc('is_holiday_date', { p_date: '2026-12-25' });
    expect(anonHolidayErr).not.toBeNull();
    const { error: empRecomputeErr } = await trainee.client.rpc('recompute_employee_balance', {
      p_employee_id: traineeEmpId,
    });
    expect(empRecomputeErr).not.toBeNull();
    const { error: empSeqErr } = await trainee.client.rpc('next_employee_code');
    expect(empSeqErr).not.toBeNull();
  });

  it('verifies attendance RPCs, duplicate clock-in guard, admin correction, leave approval/rejection, and month close', async () => {
    // Attendance metrics parity
    const { data: monMetrics } = await trainee.client.rpc('compute_attendance_metrics', {
      p_clock_in: '2026-12-07T04:50:00Z',
      p_clock_out: '2026-12-07T13:30:00Z',
      p_date: '2026-12-07',
    });
    expect(monMetrics?.[0]).toMatchObject({ is_late: true, late_minutes: 20, working_minutes: 460, status: 'Late' });

    const { data: satMetrics } = await trainee.client.rpc('compute_attendance_metrics', {
      p_clock_in: '2026-12-12T04:30:00Z',
      p_clock_out: '2026-12-12T09:30:00Z',
      p_date: '2026-12-12',
    });
    expect(satMetrics?.[0]).toMatchObject({ is_late: false, late_minutes: 0, working_minutes: 300, status: 'Present' });

    // Server clock-in & duplicate prevention (when today is a working day)
    const clockInRes = await trainee.client.rpc('clock_in');
    if (!clockInRes.error) {
      expect(clockInRes.data.employee_id).toBe(traineeEmpId);
      const dupRes = await trainee.client.rpc('clock_in');
      expect(dupRes.error?.message).toMatch(/already clocked in/i);
      const clockOutRes = await trainee.client.rpc('clock_out');
      expect(clockOutRes.error).toBeNull();
    }

    // Admin attendance correction + audit log
    const { error: corrErr } = await admin.client.rpc('correct_attendance', {
      p_employee_id: permEmpId,
      p_attendance_date: '2026-12-08',
      p_clock_in: '2026-12-08T04:30:00Z',
      p_clock_out: '2026-12-08T13:30:00Z',
      p_reason: 'Staging integration attendance correction check',
    });
    expect(corrErr).toBeNull();

    // Leave submit -> pending; employee blocked from approving; overlap blocked
    const { data: pendingReq, error: submitErr } = await trainee.client.rpc('submit_leave_request', {
      p_leave_type_id: annualLeaveTypeId,
      p_start_date: '2026-12-16',
      p_end_date: '2026-12-16',
      p_duration_mode: 'full_day',
      p_reason: 'Staging integration personal leave',
    });
    expect(submitErr).toBeNull();
    expect(pendingReq.status).toBe('pending');

    const { error: selfApproveErr } = await trainee.client.rpc('review_leave_request', {
      p_request_id: pendingReq.id,
      p_decision: 'approved',
      p_note: 'Self approving test',
    });
    expect(selfApproveErr?.message).toMatch(/Only administrators/i);

    const { error: overlapErr } = await trainee.client.rpc('submit_leave_request', {
      p_leave_type_id: annualLeaveTypeId,
      p_start_date: '2026-12-16',
      p_end_date: '2026-12-16',
      p_duration_mode: 'full_day',
      p_reason: 'Duplicate overlap test',
    });
    expect(overlapErr?.message).toMatch(/already recorded or pending/i);

    // Admin approves -> balance -1; Admin cancels -> reversal +1
    const { data: approvedReq, error: approveErr } = await admin.client.rpc('review_leave_request', {
      p_request_id: pendingReq.id,
      p_decision: 'approved',
      p_note: 'Approved for staging test',
    });
    expect(approveErr).toBeNull();
    expect(approvedReq.status).toBe('approved');

    const { data: balAfterApprove } = await trainee.client
      .from('employee_leave_balances')
      .select('available_days, used_days')
      .eq('employee_id', traineeEmpId)
      .single();
    expect(Number(balAfterApprove?.available_days)).toBe(-1);
    expect(Number(balAfterApprove?.used_days)).toBe(1);

    const { data: cancelledReq, error: cancelErr } = await admin.client.rpc('cancel_leave_request', {
      p_request_id: pendingReq.id,
      p_reason: 'Staging cleanup cancellation verification',
    });
    expect(cancelErr).toBeNull();
    expect(cancelledReq.status).toBe('cancelled');

    const { data: balAfterCancel } = await trainee.client
      .from('employee_leave_balances')
      .select('available_days, used_days')
      .eq('employee_id', traineeEmpId)
      .single();
    expect(Number(balAfterCancel?.available_days)).toBe(0);
    expect(Number(balAfterCancel?.used_days)).toBe(0);

    // Rejection releases dates
    const { data: req2 } = await permanent.client.rpc('submit_leave_request', {
      p_leave_type_id: annualLeaveTypeId,
      p_start_date: '2026-12-17',
      p_end_date: '2026-12-17',
      p_duration_mode: 'full_day',
      p_reason: 'Staging rejection test',
    });
    const { data: rejectedReq, error: rejErr } = await admin.client.rpc('review_leave_request', {
      p_request_id: req2.id,
      p_decision: 'rejected',
      p_note: 'Coverage required for release',
    });
    expect(rejErr).toBeNull();
    expect(rejectedReq.status).toBe('rejected');

    const { data: permDays } = await permanent.client
      .from('leave_request_days')
      .select('id')
      .eq('leave_request_id', req2.id);
    expect(permDays).toEqual([]);

    // Month close (2026-11) & adjustment + audit trail verification
    const { data: closed, error: closeErr } = await admin.client.rpc('close_month', { p_month_key: '2026-11' });
    expect(closeErr).toBeNull();
    expect(closed.closed).toBeGreaterThanOrEqual(2);

    const { error: adjErr } = await admin.client.rpc('add_leave_adjustment', {
      p_employee_id: permEmpId,
      p_month_key: '2026-11',
      p_amount: 0.5,
      p_reason: 'Staging balance adjustment check',
    });
    expect(adjErr).toBeNull();

    const { data: logs } = await superAdmin.client
      .from('audit_logs')
      .select('action')
      .in('action', ['attendance.correct', 'leave.approve', 'leave.reject', 'leave.cancel', 'month.close', 'balance.adjust']);
    const actions = new Set((logs ?? []).map((l) => l.action));
    expect(actions.has('attendance.correct')).toBe(true);
    expect(actions.has('leave.approve')).toBe(true);
    expect(actions.has('leave.reject')).toBe(true);
    expect(actions.has('leave.cancel')).toBe(true);
    expect(actions.has('month.close')).toBe(true);
    expect(actions.has('balance.adjust')).toBe(true);
  });

  it('delivers Postgres Realtime events over an authenticated subscription and unsubscribes cleanly', async () => {
    const channelName = `staging-realtime-${Date.now()}`;
    let subscriptionReady = false;
    const eventReceived = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for Realtime leave_requests INSERT event.'));
      }, 10000);

      const channel = trainee.client
        .channel(channelName)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'leave_requests', filter: `employee_id=eq.${traineeEmpId}` },
          () => {
            clearTimeout(timer);
            resolve();
          },
        )
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED' && !subscriptionReady) {
            subscriptionReady = true;
            const { error } = await trainee.client.rpc('submit_leave_request', {
              p_leave_type_id: annualLeaveTypeId,
              p_start_date: '2026-12-18',
              p_end_date: '2026-12-18',
              p_duration_mode: 'full_day',
              p_reason: 'Staging realtime delivery check',
            });
            if (error) {
              clearTimeout(timer);
              reject(new Error(error.message));
            }
          }
        });

      expect(channel).toBeDefined();
    });

    await eventReceived;
    await trainee.client.removeAllChannels();
  });

  describe.skipIf(!target.edgeDeployed)('admin-provision Edge Function checks (enabled when deployed)', () => {
    it('denies non-admin callers and allows Super Admin role check round-trip', async () => {
      const { error: empInvokeErr } = await trainee.client.functions.invoke('admin-provision', {
        body: { action: 'set_role', targetUserId: permanent.userId, role: 'admin', permissions: [] },
      });
      expect(empInvokeErr).not.toBeNull();

      const { data: setRes, error: setErr } = await superAdmin.client.functions.invoke('admin-provision', {
        body: { action: 'set_role', targetUserId: permanent.userId, role: 'admin', permissions: [] },
      });
      expect(setErr).toBeNull();
      expect(setRes).toMatchObject({ ok: true });

      const { data: restored, error: restoreErr } = await superAdmin.client.functions.invoke('admin-provision', {
        body: { action: 'set_role', targetUserId: permanent.userId, role: 'employee', permissions: [] },
      });
      expect(restoreErr).toBeNull();
      expect(restored).toMatchObject({ ok: true });
    });
  });
});
