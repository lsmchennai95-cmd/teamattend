import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

interface LeaveBalanceResult {
  employeeId: string;
  isTraineePolicy: boolean;
  earned: number;
  used: number;
  lopUsed: number;
  available: number;
}

interface PlanPreviewResult {
  requestedDays: number;
  additionalSundayDays: number;
  totalDays: number;
  availableBefore: number;
  paidDays: number;
  requestedPaidDays: number;
  derivedPaidDays: number;
  lopDays: number;
  requestedLopDays: number;
  derivedLopDays: number;
  balanceAfter: number;
  hasSandwich: boolean;
  days: Array<{ date: string; paidPortion: number; lopPortion: number; isLop: boolean }>;
  sundays: Array<{
    date: string;
    paidPortion: number;
    lopPortion: number;
    isLop: boolean;
    alreadyCharged: boolean;
    reasonCode: string;
  }>;
}

async function execAsUser(db: PGlite, uid: string, fn: () => Promise<void>) {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uid]);
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid })]);
  try {
    await fn();
  } finally {
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    await db.query("SELECT set_config('request.jwt.claims', '{}', false)");
  }
}

describe('PostgreSQL (PGlite) 202612210005 requested-first sandwich allocation & cancel', () => {
  let db: PGlite;
  const adminProfileId = '00000000-0000-4000-8000-000000000001';
  const traineeProfileId = '00000000-0000-4000-8000-000000000002';
  const permProfileId = '00000000-0000-4000-8000-000000000003';
  const traineeEmpId = '10000000-0000-4000-8000-000000000002';
  const permEmpId = '10000000-0000-4000-8000-000000000003';
  let casualLeaveTypeId = '';

  beforeAll(async () => {
    db = new PGlite();

    // Minimal Supabase auth & role stubs so all real migrations execute natively
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT
      );
      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS UUID
      LANGUAGE sql
      STABLE
      AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
      $$;
      CREATE OR REPLACE FUNCTION auth.jwt()
      RETURNS JSONB
      LANGUAGE sql
      STABLE
      AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::JSONB, '{}'::JSONB);
      $$;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          CREATE ROLE anon NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
          CREATE PUBLICATION supabase_realtime;
        END IF;
      END $$;
    `);

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{12}_.*\.sql$/.test(f))
      .sort();

    for (const file of files) {
      const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8').replace(
        /CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi,
        '-- pgcrypto omitted in PGlite (gen_random_uuid() is built-in in PG17)',
      );
      await db.exec(sql);
      if (file.startsWith('202612210004_')) {
        // Align 0002 columns/constraints with 202612210004's live schema state before applying 202612210005.
        await db.exec(`
          ALTER TABLE public.leave_request_days DROP CONSTRAINT IF EXISTS chk_leave_request_days_portion_sum;
          ALTER TABLE public.leave_request_days
            ALTER COLUMN paid_portion DROP NOT NULL,
            ALTER COLUMN paid_portion DROP DEFAULT,
            ALTER COLUMN lop_portion DROP NOT NULL,
            ALTER COLUMN lop_portion DROP DEFAULT;
          ALTER TABLE public.derived_leave_days ALTER COLUMN migration_tag DROP NOT NULL;
          DROP FUNCTION IF EXISTS public._plan_leave_and_sandwich(UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN, UUID);
        `);
      }
    }

    // Deterministic IST date in PGlite: Mon 2026-12-21
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.ist_today()
      RETURNS DATE
      LANGUAGE sql
      STABLE
      AS $$
        SELECT DATE '2026-12-21';
      $$;

      UPDATE public.leave_policy_engine_state
      SET sandwich_cutover_at = TIMESTAMPTZ '2026-12-01 00:00:00+05:30'
      WHERE id = 'active';
    `);

    // Seed users, profiles, roles & employees
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${adminProfileId}', 'admin@test.local'),
        ('${traineeProfileId}', 'trainee@test.local'),
        ('${permProfileId}', 'perm@test.local');

      INSERT INTO public.profiles (id, email, full_name) VALUES
        ('${adminProfileId}', 'admin@test.local', 'Admin User'),
        ('${traineeProfileId}', 'trainee@test.local', 'Trainee User'),
        ('${permProfileId}', 'perm@test.local', 'Permanent User');

      INSERT INTO public.user_roles (user_id, role) VALUES
        ('${adminProfileId}', 'admin'),
        ('${traineeProfileId}', 'employee'),
        ('${permProfileId}', 'employee');

      INSERT INTO public.employees (id, profile_id, employee_code, employment_type, joining_date, account_status)
      VALUES
        ('${traineeEmpId}', '${traineeProfileId}', 'TA-T01', 'Trainee', DATE '2026-11-15', 'active'),
        ('${permEmpId}', '${permProfileId}', 'TA-P01', 'Permanent', DATE '2026-12-01', 'active');
    `);

    const ltRes = await db.query<{ id: string }>(
      "SELECT id FROM public.leave_types WHERE code = 'casual' LIMIT 1",
    );
    casualLeaveTypeId = ltRes.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  async function resetScenarioState(opts: { traineeJoinedDate?: string; permBalance?: number }) {
    const joined = opts.traineeJoinedDate ?? '2026-11-15'; // as of 2026-12-21 -> 1.0 completed month (earned = 1.0)
    const permBal = opts.permBalance ?? 1.0;

    await db.exec(`
      DELETE FROM public.leave_request_days;
      DELETE FROM public.derived_leave_days;
      DELETE FROM public.leave_transactions;
      DELETE FROM public.leave_requests;
      DELETE FROM public.audit_logs;
      DELETE FROM public.notifications;
      UPDATE public.employees SET joining_date = DATE '${joined}' WHERE id = '${traineeEmpId}';
      DELETE FROM public.employee_leave_balances WHERE employee_id IN ('${traineeEmpId}', '${permEmpId}');
    `);

    if (permBal > 0) {
      await db.query(
        `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
         VALUES ($1, '2026-11', 'adjustment', $2, 'Test opening balance', 'test_perm_init_' || gen_random_uuid()::TEXT)`,
        [permEmpId, permBal],
      );
      await db.query('SELECT public.recompute_employee_balance($1)', [permEmpId]);
    }

    // Set closed month to 2026-12 BEFORE testing? No — for Permanent, open month 2026-12 accrues 1.0 on top of closed balance,
    // so keep last_closed_month = '2026-12' for permanent exact balance tests while allowing Dec requests only when last_closed_month = '2026-11'.
    // Wait: permanent-default has monthly_leave_credit = 1.0, so with last_closed_month = '2026-11' and joining_date = '2026-12-01',
    // open accrual in Dec is already 1.0; additional top-up uses (permBal - 1.0).
    await db.exec(`
      UPDATE public.office_settings SET last_closed_month = '2026-11' WHERE id = 'active';
      UPDATE public.employees SET joining_date = DATE '2026-12-01' WHERE id = '${permEmpId}';
    `);

    // Re-adjust permanent so total available = permBal accurately:
    const curPerm = await getBalance(permProfileId);
    const delta = Math.round((permBal - curPerm.available) * 100) / 100;
    if (delta !== 0) {
      await db.query(
        `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
         VALUES ($1, '2026-11', 'adjustment', $2, 'Exact target balance', 'test_perm_adj_' || gen_random_uuid()::TEXT)`,
        [permEmpId, delta],
      );
      await db.query('SELECT public.recompute_employee_balance($1)', [permEmpId]);
    }
  }

  async function previewAs(
    profileId: string,
    params: { startDate: string; endDate?: string; mode: 'full_day' | 'half_day' | 'multiple_days'; session?: 'am' | 'pm' | null },
  ): Promise<PlanPreviewResult> {
    let out!: PlanPreviewResult;
    await execAsUser(db, profileId, async () => {
      const res = await db.query<{ preview: PlanPreviewResult }>(
        'SELECT public.preview_leave_policy($1, $2::DATE, $3::DATE, $4::public.leave_duration_mode, $5::public.leave_session, NULL, true) AS preview',
        [casualLeaveTypeId, params.startDate, params.endDate ?? params.startDate, params.mode, params.session ?? null],
      );
      out = res.rows[0].preview;
    });
    return out;
  }

  async function submitAs(
    profileId: string,
    params: { startDate: string; endDate?: string; mode: 'full_day' | 'half_day' | 'multiple_days'; session?: 'am' | 'pm' | null; reason?: string },
  ): Promise<string> {
    let id = '';
    await execAsUser(db, profileId, async () => {
      const res = await db.query<{ id: string }>(
        'SELECT id FROM public.submit_leave_request($1, $2::DATE, $3::DATE, $4::public.leave_duration_mode, $5::public.leave_session, $6, NULL, true)',
        [
          casualLeaveTypeId,
          params.startDate,
          params.endDate ?? params.startDate,
          params.mode,
          params.session ?? null,
          params.reason ?? 'Test leave',
        ],
      );
      id = res.rows[0].id;
    });
    return id;
  }

  async function cancelAs(profileId: string, requestId: string, reason = 'Plan changed') {
    await execAsUser(db, profileId, async () => {
      await db.query('SELECT public.cancel_leave_request($1, $2)', [requestId, reason]);
    });
  }

  async function getBalance(profileId: string): Promise<LeaveBalanceResult> {
    let out!: LeaveBalanceResult;
    await execAsUser(db, profileId, async () => {
      const res = await db.query<{ bal: LeaveBalanceResult }>(
        'SELECT public.get_employee_leave_balance(NULL) AS bal',
      );
      out = res.rows[0].bal;
    });
    return out;
  }

  for (const persona of [
    { label: 'Trainee', profileId: traineeProfileId, empId: traineeEmpId, isTrainee: true },
    { label: 'Permanent', profileId: permProfileId, empId: permEmpId, isTrainee: false },
  ]) {
    it(`[${persona.label}] Monday full with 1.0 left -> Mon paid, Sun LOP; cancel refunds once`, async () => {
      await resetScenarioState({ traineeJoinedDate: '2026-11-15', permBalance: 1.0 });

      const pre = await previewAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(pre).toMatchObject({
        requestedDays: 1,
        additionalSundayDays: 1,
        totalDays: 2,
        availableBefore: 1,
        paidDays: 1,
        requestedPaidDays: 1,
        derivedPaidDays: 0,
        lopDays: 1,
        requestedLopDays: 0,
        derivedLopDays: 1,
        balanceAfter: 0,
      });
      expect(pre.days[0]).toMatchObject({ date: '2026-12-28', paidPortion: 1, lopPortion: 0, isLop: false });
      expect(pre.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 0, lopPortion: 1, isLop: true });

      const reqId = await submitAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      const balAfter = await getBalance(persona.profileId);
      expect(balAfter).toMatchObject({ isTraineePolicy: persona.isTrainee, used: 1, lopUsed: 1, available: 0 });

      const reqDays = await db.query<{ leave_date: string; is_lop: boolean }>(
        'SELECT leave_date::TEXT, is_lop FROM public.leave_request_days WHERE leave_request_id = $1',
        [reqId],
      );
      expect(reqDays.rows).toEqual([{ leave_date: '2026-12-28', is_lop: false }]);

      const derRows = await db.query<{ charge_date: string; paid_portion: string; lop_portion: string; is_lop: boolean; status: string }>(
        'SELECT charge_date::TEXT, paid_portion::TEXT, lop_portion::TEXT, is_lop, status FROM public.derived_leave_days WHERE employee_id = $1',
        [persona.empId],
      );
      expect(derRows.rows[0]).toMatchObject({
        charge_date: '2026-12-27',
        is_lop: true,
        status: 'active',
      });
      expect(Number(derRows.rows[0].paid_portion)).toBe(0);
      expect(Number(derRows.rows[0].lop_portion)).toBe(1);

      await cancelAs(persona.profileId, reqId);
      const balCancelled = await getBalance(persona.profileId);
      expect(balCancelled).toMatchObject({ used: 0, lopUsed: 0, available: 1 });

      const revCount = await db.query<{ cnt: string }>(
        "SELECT count(*)::TEXT AS cnt FROM public.leave_transactions WHERE employee_id = $1 AND tx_type = 'reversal'",
        [persona.empId],
      );
      expect(Number(revCount.rows[0].cnt)).toBe(1);

      // Re-cancel must fail cleanly (no double refund)
      await expect(cancelAs(persona.profileId, reqId)).rejects.toThrow(/Only applied leave requests can be cancelled/);
      const balFinal = await getBalance(persona.profileId);
      expect(balFinal).toMatchObject({ used: 0, lopUsed: 0, available: 1 });
    });

    it(`[${persona.label}] Saturday full with 1.0 left -> Sat paid, Sun LOP; cancel refunds once`, async () => {
      await resetScenarioState({ traineeJoinedDate: '2026-11-15', permBalance: 1.0 });

      const pre = await previewAs(persona.profileId, { startDate: '2026-12-26', mode: 'full_day' });
      expect(pre).toMatchObject({
        requestedPaidDays: 1,
        derivedPaidDays: 0,
        requestedLopDays: 0,
        derivedLopDays: 1,
        paidDays: 1,
        lopDays: 1,
        balanceAfter: 0,
      });

      const reqId = await submitAs(persona.profileId, { startDate: '2026-12-26', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 1, lopUsed: 1, available: 0 });

      await cancelAs(persona.profileId, reqId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 1 });
    });

    it(`[${persona.label}] Monday AM half-day with 1.0 left -> Mon AM 0.5 paid, Sun 0.5 paid + 0.5 LOP; Mon PM skips Sun`, async () => {
      await resetScenarioState({ traineeJoinedDate: '2026-11-15', permBalance: 1.0 });

      const preAm = await previewAs(persona.profileId, {
        startDate: '2026-12-28',
        mode: 'half_day',
        session: 'am',
      });
      expect(preAm).toMatchObject({
        requestedDays: 0.5,
        additionalSundayDays: 1,
        totalDays: 1.5,
        paidDays: 1,
        requestedPaidDays: 0.5,
        derivedPaidDays: 0.5,
        lopDays: 0.5,
        requestedLopDays: 0,
        derivedLopDays: 0.5,
        balanceAfter: 0,
      });

      const amReqId = await submitAs(persona.profileId, {
        startDate: '2026-12-28',
        mode: 'half_day',
        session: 'am',
      });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 1, lopUsed: 0.5, available: 0 });

      await cancelAs(persona.profileId, amReqId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 1 });

      // Monday PM half-day -> unchanged: does not trigger Sunday sandwich
      const pmReqId = await submitAs(persona.profileId, {
        startDate: '2026-12-28',
        mode: 'half_day',
        session: 'pm',
      });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0.5, lopUsed: 0, available: 0.5 });

      await cancelAs(persona.profileId, pmReqId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 1 });
    });

    it(`[${persona.label}] Zero balance -> all LOP (Mon + Sun = 2 LOP) and cancel restores cleanly`, async () => {
      await resetScenarioState({ traineeJoinedDate: '2026-12-05', permBalance: 0 });

      const preZero = await previewAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(preZero).toMatchObject({
        paidDays: 0,
        lopDays: 2,
        requestedLopDays: 1,
        derivedLopDays: 1,
        balanceAfter: 0,
      });

      const reqId = await submitAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 2, available: 0 });

      await cancelAs(persona.profileId, reqId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 0 });
    });

    it(`[${persona.label}] Enough balance (2.0) -> all paid; Sat + Mon separate requests charge Sun once & cancel cleanly`, async () => {
      await resetScenarioState({ traineeJoinedDate: '2026-10-15', permBalance: 2.0 });

      // Case 1: single Mon full with 2.0 balance -> both Mon (paid) and Sun (paid)
      const monReqId = await submitAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2, lopUsed: 0, available: 0 });
      await cancelAs(persona.profileId, monReqId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 2 });

      // Case 2: Sat 26 + Mon 28 as two requests -> Sat (1 paid) + Sun (1 paid) on Sat apply,
      // Mon sees Sun alreadyCharged and becomes 1 LOP (total active derived = 1 row)
      const satId = await submitAs(persona.profileId, { startDate: '2026-12-26', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2, lopUsed: 0, available: 0 });

      const monPre = await previewAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(monPre).toMatchObject({
        requestedDays: 1,
        additionalSundayDays: 0,
        totalDays: 1,
        paidDays: 0,
        lopDays: 1,
      });
      expect(monPre.sundays[0]).toMatchObject({ date: '2026-12-27', alreadyCharged: true });

      const monId = await submitAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2, lopUsed: 1, available: 0 });

      // Cancel Sat first: Sat 1.0 refunded, Sun remains active for Mon
      await cancelAs(persona.profileId, satId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 1, lopUsed: 1, available: 1 });
      const activeSunAfterSatCancel = await db.query<{ status: string; source_request_ids: string[] }>(
        "SELECT status, source_request_ids FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = DATE '2026-12-27'",
        [persona.empId],
      );
      expect(activeSunAfterSatCancel.rows[0].status).toBe('active');
      expect(activeSunAfterSatCancel.rows[0].source_request_ids).toEqual([monId]);

      // Cancel Mon second: orphaned Sun reversed & refunded once (zero double refund)
      await cancelAs(persona.profileId, monId);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 2 });

      // Reverse order: submit Sat 26 (1 paid + Sun 1 paid) & Mon 28 (1 LOP), then cancel Mon FIRST -> Sat & Sun stay active; cancel Sat -> Sun reversed once
      const satId2 = await submitAs(persona.profileId, { startDate: '2026-12-26', mode: 'full_day' });
      const monId2 = await submitAs(persona.profileId, { startDate: '2026-12-28', mode: 'full_day' });
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2, lopUsed: 1, available: 0 });

      await cancelAs(persona.profileId, monId2);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2, lopUsed: 0, available: 0 });
      const sunAfterMonCancel = await db.query<{ status: string; source_request_ids: string[] }>(
        "SELECT status, source_request_ids FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = DATE '2026-12-27' AND status = 'active'",
        [persona.empId],
      );
      expect(sunAfterMonCancel.rows).toHaveLength(1);
      expect(sunAfterMonCancel.rows[0].source_request_ids).toEqual([satId2]);

      await cancelAs(persona.profileId, satId2);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 2 });
    });
  }

  it('verifies rollback patch restores 202612210004 chronological planner and 202612210005 restores Option B', async () => {
    await resetScenarioState({ traineeJoinedDate: '2026-11-15', permBalance: 1.0 });

    const rollbackSql = readFileSync(
      resolve(process.cwd(), 'supabase/rollbacks/202612210005_sandwich_allocation_requested_first_rollback.sql'),
      'utf8',
    );
    await db.exec(rollbackSql);

    const rolledBack = await previewAs(traineeProfileId, { startDate: '2026-12-28', mode: 'full_day' });
    expect(rolledBack.days[0]).toMatchObject({ date: '2026-12-28', paidPortion: 0, lopPortion: 1, isLop: true });
    expect(rolledBack.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 1, lopPortion: 0, isLop: false });

    const forwardSql = readFileSync(
      resolve(MIGRATIONS_DIR, '202612210005_sandwich_allocation_requested_first.sql'),
      'utf8',
    );
    await db.exec(forwardSql);

    const reapplied = await previewAs(traineeProfileId, { startDate: '2026-12-28', mode: 'full_day' });
    expect(reapplied.days[0]).toMatchObject({ date: '2026-12-28', paidPortion: 1, lopPortion: 0, isLop: false });
    expect(reapplied.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 0, lopPortion: 1, isLop: true });

    // Confirm internal REVOKE ACLs on _plan_leave_and_sandwich
    const aclRes = await db.query<{ anon_exec: boolean; auth_exec: boolean }>(
      `SELECT
         has_function_privilege('anon', 'public._plan_leave_and_sandwich(uuid, uuid, date, date, public.leave_duration_mode, public.leave_session, boolean)', 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', 'public._plan_leave_and_sandwich(uuid, uuid, date, date, public.leave_duration_mode, public.leave_session, boolean)', 'EXECUTE') AS auth_exec`,
    );
    expect(aclRes.rows[0]).toEqual({ anon_exec: false, auth_exec: false });
  });

  it('allows admin to call get_employee_leave_balance for other employees while blocking cross-employee calls', async () => {
    await resetScenarioState({ traineeJoinedDate: '2026-11-15', permBalance: 2.0 });

    let adminReadTrainee!: LeaveBalanceResult;
    await execAsUser(db, adminProfileId, async () => {
      const res = await db.query<{ bal: LeaveBalanceResult }>(
        'SELECT public.get_employee_leave_balance($1) AS bal',
        [traineeEmpId],
      );
      adminReadTrainee = res.rows[0].bal;
    });
    expect(adminReadTrainee.employeeId).toBe(traineeEmpId);
    expect(adminReadTrainee.available).toBe(1);

    await expect(
      execAsUser(db, traineeProfileId, async () => {
        await db.query('SELECT public.get_employee_leave_balance($1)', [permEmpId]);
      }),
    ).rejects.toThrow(/Employees can only read their own leave balance/);
  });
});
