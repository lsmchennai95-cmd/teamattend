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
  additionalHolidayDays: number;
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
  holidays: Array<{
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

describe('PostgreSQL (PGlite) 202612210006 Step 3 — Unified Holiday Chain + Live Late Penalty + Rollback', () => {
  let db: PGlite;
  const adminProfileId = '00000000-0000-4000-8000-000000000001';
  const traineeProfileId = '00000000-0000-4000-8000-000000000002';
  const permProfileId = '00000000-0000-4000-8000-000000000003';
  const traineeEmpId = '10000000-0000-4000-8000-000000000002';
  const permEmpId = '10000000-0000-4000-8000-000000000003';
  let casualLeaveTypeId = '';
  let unpaidLeaveTypeId = '';

  beforeAll(async () => {
    db = new PGlite();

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
      if (file.startsWith('202612210005_')) {
        // Create exact Query 4 + Query 6 backup table right before 0006 runs
        await db.exec(`
          CREATE SCHEMA IF NOT EXISTS backups_20261221;
          REVOKE ALL ON SCHEMA backups_20261221 FROM PUBLIC, anon, authenticated;
          CREATE TABLE IF NOT EXISTS backups_20261221.pre_step3_function_defs AS
          SELECT
            p.oid,
            p.proname,
            pg_get_function_identity_arguments(p.oid) AS args,
            pg_get_functiondef(p.oid) AS definition,
            now() AS backed_up_at
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN (
              '_lock_employee_policy_scope',
              '_plan_leave_and_sandwich',
              '_sync_sunday_sandwiches_for_employee',
              'submit_leave_request',
              'cancel_leave_request',
              'clock_out',
              'correct_attendance',
              'close_month',
              '_trg_attendance_policy_recompute_stmt',
              '_trg_leave_requests_policy_recompute_stmt',
              '_trg_holidays_policy_recompute'
            );
          REVOKE ALL ON backups_20261221.pre_step3_function_defs FROM PUBLIC, anon, authenticated;
        `);
      }
    }

    await db.exec(`
      CREATE OR REPLACE FUNCTION public.ist_today()
      RETURNS DATE
      LANGUAGE sql
      STABLE
      AS $$
        SELECT DATE '2026-12-21';
      $$;

      UPDATE public.leave_policy_engine_state
      SET
        sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30',
        holiday_sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30',
        late_penalty_cutover_at = TIMESTAMPTZ '2026-12-21 00:00:00+05:30'
      WHERE id = 'active';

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
        ('${traineeEmpId}', '${traineeProfileId}', 'TA-0015', 'Trainee', DATE '2026-10-15', 'active'),
        ('${permEmpId}', '${permProfileId}', 'TA-0021', 'Permanent', DATE '2026-12-01', 'active');
    `);

    const ltCasual = await db.query<{ id: string }>(
      "SELECT id FROM public.leave_types WHERE code = 'casual' LIMIT 1",
    );
    casualLeaveTypeId = ltCasual.rows[0].id;

    // Seed an unpaid / LOP leave type (counts_toward_balance = false) for Row 14 regression check
    const ltUnpaid = await db.query<{ id: string }>(
      "SELECT id FROM public.leave_types WHERE COALESCE(counts_toward_balance, true) = false LIMIT 1",
    );
    if (ltUnpaid.rows.length > 0) {
      unpaidLeaveTypeId = ltUnpaid.rows[0].id;
    } else {
      const insUnpaid = await db.query<{ id: string }>(
        `INSERT INTO public.leave_types (code, name, allow_half_day, counts_toward_balance, is_active)
         VALUES ('lop', 'Loss of Pay', true, false, true)
         RETURNING id`,
      );
      unpaidLeaveTypeId = insUnpaid.rows[0].id;
    }
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  async function resetState(opts?: {
    permBalance?: number;
    holidays?: Array<{ date: string; name?: string }>;
    traineeJoined?: string;
  }) {
    const permBal = opts?.permBalance ?? 2.0;
    const joined = opts?.traineeJoined ?? '2026-11-15'; // as of 2026-12-21 -> 1.0 month

    await db.exec(`
      DELETE FROM public.leave_request_days;
      DELETE FROM public.derived_leave_days;
      DELETE FROM public.leave_transactions;
      DELETE FROM public.leave_requests;
      DELETE FROM public.attendance_corrections;
      DELETE FROM public.attendance;
      DELETE FROM public.monthly_summaries;
      DELETE FROM public.audit_logs;
      DELETE FROM public.notifications;
      DELETE FROM public.holidays;
      DELETE FROM public.company_leave_policy_versions WHERE version_label NOT IN ('1.0');
      UPDATE public.office_settings SET last_closed_month = '2026-11' WHERE id = 'active';
      UPDATE public.employees SET joining_date = DATE '${joined}' WHERE id = '${traineeEmpId}';
      UPDATE public.employees SET joining_date = DATE '2026-12-01' WHERE id = '${permEmpId}';
      DELETE FROM public.employee_leave_balances WHERE employee_id IN ('${traineeEmpId}', '${permEmpId}');
    `);

    for (const h of opts?.holidays ?? []) {
      await db.query(
        `INSERT INTO public.holidays (holiday_date, name, holiday_type, approval_status, is_active, is_optional)
         VALUES ($1::DATE, $2, 'company', 'approved', true, false)`,
        [h.date, h.name ?? 'Govt Holiday'],
      );
    }

    // Calibrate Permanent balance accurately
    const curPerm = await getBalance(permProfileId);
    const delta = Math.round((permBal - curPerm.available) * 100) / 100;
    if (delta !== 0) {
      await db.query(
        `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
         VALUES ($1, '2026-11', 'adjustment', $2, 'Test target balance', 'test_perm_' || gen_random_uuid()::TEXT)`,
        [permEmpId, delta],
      );
      await db.query('SELECT public.recompute_employee_balance($1)', [permEmpId]);
    }
  }

  async function previewAs(
    profileId: string,
    params: {
      startDate: string;
      endDate?: string;
      mode?: 'full_day' | 'half_day' | 'multiple_days';
      session?: 'am' | 'pm' | null;
      leaveTypeId?: string;
    },
  ): Promise<PlanPreviewResult> {
    let out!: PlanPreviewResult;
    await execAsUser(db, profileId, async () => {
      const res = await db.query<{ preview: PlanPreviewResult }>(
        'SELECT public.preview_leave_policy($1, $2::DATE, $3::DATE, $4::public.leave_duration_mode, $5::public.leave_session, NULL, true) AS preview',
        [
          params.leaveTypeId ?? casualLeaveTypeId,
          params.startDate,
          params.endDate ?? params.startDate,
          params.mode ?? 'full_day',
          params.session ?? null,
        ],
      );
      out = res.rows[0].preview;
    });
    return out;
  }

  async function submitAs(
    profileId: string,
    params: {
      startDate: string;
      endDate?: string;
      mode?: 'full_day' | 'half_day' | 'multiple_days';
      session?: 'am' | 'pm' | null;
      leaveTypeId?: string;
      reason?: string;
    },
  ): Promise<string> {
    let id = '';
    await execAsUser(db, profileId, async () => {
      const res = await db.query<{ id: string }>(
        'SELECT id FROM public.submit_leave_request($1, $2::DATE, $3::DATE, $4::public.leave_duration_mode, $5::public.leave_session, $6, NULL, true)',
        [
          params.leaveTypeId ?? casualLeaveTypeId,
          params.startDate,
          params.endDate ?? params.startDate,
          params.mode ?? 'full_day',
          params.session ?? null,
          params.reason ?? 'Step 3 PGlite test',
        ],
      );
      id = res.rows[0].id;
    });
    return id;
  }

  async function cancelAs(profileId: string, reqId: string) {
    await execAsUser(db, profileId, async () => {
      await db.query('SELECT public.cancel_leave_request($1, $2)', [reqId, 'Test cancellation']);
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

  it('Matrix Rows 1-3: Sat 26 + Fri 25 hol across balances 0/0.5/1/2/3, Thu 24 + Fri 25, Mon 28 & Tue 29 after holiday', async () => {
    // Row 1: Sat 26 Dec + Fri 25 holiday + Sun 27 -> Option B split for balances 0, 0.5, 1, 2, 3
    const row1Expectations = [
      { bal: 0, satP: 0, satL: 1, friP: 0, friL: 1, sunP: 0, sunL: 1, used: 0, lop: 3, avail: 0 },
      { bal: 0.5, satP: 0, satL: 1, friP: 0.5, friL: 0.5, sunP: 0, sunL: 1, used: 0.5, lop: 2.5, avail: 0 },
      { bal: 1, satP: 1, satL: 0, friP: 0, friL: 1, sunP: 0, sunL: 1, used: 1, lop: 2, avail: 0 },
      { bal: 2, satP: 1, satL: 0, friP: 1, friL: 0, sunP: 0, sunL: 1, used: 2, lop: 1, avail: 0 },
      { bal: 3, satP: 1, satL: 0, friP: 1, friL: 0, sunP: 1, sunL: 0, used: 3, lop: 0, avail: 0 },
    ];
    for (const c of row1Expectations) {
      await resetState({ permBalance: c.bal, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
      const pre = await previewAs(permProfileId, { startDate: '2026-12-26' });
      expect(pre).toMatchObject({
        requestedDays: 1,
        additionalHolidayDays: 1,
        additionalSundayDays: 1,
        totalDays: 3,
        paidDays: c.used,
        lopDays: c.lop,
        balanceAfter: c.avail,
      });
      expect(pre.days[0]).toMatchObject({ date: '2026-12-26', paidPortion: c.satP, lopPortion: c.satL });
      expect(pre.holidays[0]).toMatchObject({ date: '2026-12-25', paidPortion: c.friP, lopPortion: c.friL });
      expect(pre.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: c.sunP, lopPortion: c.sunL });

      const id = await submitAs(permProfileId, { startDate: '2026-12-26' });
      expect(await getBalance(permProfileId)).toMatchObject({ used: c.used, lopUsed: c.lop, available: c.avail });
      await cancelAs(permProfileId, id);
      expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: c.bal });
    }

    // Row 2: Thu 24 + Fri 25 holiday across 0 / 0.5 / 1 / 2
    for (const bal of [0, 0.5, 1, 2]) {
      await resetState({ permBalance: bal, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
      const pre = await previewAs(permProfileId, { startDate: '2026-12-24' });
      expect(pre).toMatchObject({
        requestedDays: 1,
        additionalHolidayDays: 1,
        additionalSundayDays: 0,
        totalDays: 2,
        paidDays: Math.min(bal, 2),
        lopDays: Math.max(0, 2 - bal),
      });
      const id = await submitAs(permProfileId, { startDate: '2026-12-24' });
      expect(await getBalance(permProfileId)).toMatchObject({ used: Math.min(bal, 2), lopUsed: Math.max(0, 2 - bal) });
      await cancelAs(permProfileId, id);
      expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: bal });
    }

    // Row 3: Leave AFTER Mon holiday -> Tue 29 chains through Mon 28 holiday -> Sun 27 (3 days); Wed 30 after Tue 29 holiday -> 2 days
    await resetState({ permBalance: 3, holidays: [{ date: '2026-12-28', name: 'Mon Holiday' }] });
    const tueAfterMonHol = await previewAs(permProfileId, { startDate: '2026-12-29' });
    expect(tueAfterMonHol.holidays.map((h) => h.date)).toEqual(['2026-12-28']);
    expect(tueAfterMonHol.sundays.map((s) => s.date)).toEqual(['2026-12-27']);
    expect(tueAfterMonHol.totalDays).toBe(3);

    await resetState({ permBalance: 2, holidays: [{ date: '2026-12-29', name: 'Tue Holiday' }] });
    const wedAfterTueHol = await previewAs(permProfileId, { startDate: '2026-12-30' });
    expect(wedAfterTueHol.holidays.map((h) => h.date)).toEqual(['2026-12-29']);
    expect(wedAfterTueHol.additionalSundayDays).toBe(0);
    expect(wedAfterTueHol.totalDays).toBe(2);
  });

  it('Matrix Rows 4-9: Mon hol, Sat hol, Sun hol overlap, 2-3 consecutive non-working days, ranges', async () => {
    // Row 4: Sat 26 + Mon 28 hol -> Sat + Sun + Mon = 3 days
    await resetState({ permBalance: 3, holidays: [{ date: '2026-12-28', name: 'Mon Hol' }] });
    const row4 = await previewAs(permProfileId, { startDate: '2026-12-26' });
    expect(row4.sundays.map((s) => s.date)).toEqual(['2026-12-27']);
    expect(row4.holidays.map((h) => h.date)).toEqual(['2026-12-28']);
    expect(row4.totalDays).toBe(3);

    // Row 5: Fri 25 + Sat 26 hol -> Fri + Sat hol + Sun = 3 days (chain crosses Sat holiday into Sun!)
    await resetState({ permBalance: 3, holidays: [{ date: '2026-12-26', name: 'Sat Hol' }] });
    const row5Id = await submitAs(permProfileId, { startDate: '2026-12-25' });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 3, lopUsed: 0, available: 0 });
    await cancelAs(permProfileId, row5Id);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 3 });

    // Row 6: Sun 27 hol + Sat 26 leave -> Sun charged ONCE as sunday_sandwich only (2 days total)
    await resetState({ permBalance: 2, holidays: [{ date: '2026-12-27', name: 'Sunday Hol' }] });
    const row6Id = await submitAs(permProfileId, { startDate: '2026-12-26' });
    const row6Der = await db.query<{ charge_date: string; charge_kind: string }>(
      "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active'",
      [permEmpId],
    );
    expect(row6Der.rows).toEqual([{ charge_date: '2026-12-27', charge_kind: 'sunday_sandwich' }]);
    await cancelAs(permProfileId, row6Id);

    // Row 7: Two consecutive holidays (Thu 24 + Fri 25) + Wed 23 -> 3 days; and 3 consecutive non-working (Sat 26 + Sun 27 + Mon 28 hol + Tue 29 hol) -> 4 days
    await resetState({
      permBalance: 4,
      holidays: [{ date: '2026-12-24', name: 'Eve' }, { date: '2026-12-25', name: 'Xmas' }],
    });
    const row7a = await previewAs(permProfileId, { startDate: '2026-12-23' });
    expect(row7a.holidays.map((h) => h.date)).toEqual(['2026-12-24', '2026-12-25']);
    expect(row7a.totalDays).toBe(3);

    await resetState({
      permBalance: 4,
      holidays: [{ date: '2026-12-28', name: 'Mon Hol' }, { date: '2026-12-29', name: 'Tue Hol' }],
    });
    const row7b = await previewAs(permProfileId, { startDate: '2026-12-26' });
    expect(row7b.sundays.map((s) => s.date)).toEqual(['2026-12-27']);
    expect(row7b.holidays.map((h) => h.date)).toEqual(['2026-12-28', '2026-12-29']);
    expect(row7b.totalDays).toBe(4);

    // Row 8: Holiday inside range Thu 24..Sat 26 (Fri 25 hol) -> Thu + Sat requested (2), Fri hol + Sun derived (2) = 4 days
    await resetState({ permBalance: 4, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const row8Id = await submitAs(permProfileId, {
      startDate: '2026-12-24',
      endDate: '2026-12-26',
      mode: 'multiple_days',
    });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 4, lopUsed: 0, available: 0 });
    const row8ReqDays = await db.query<{ leave_date: string }>(
      'SELECT leave_date::TEXT FROM public.leave_request_days WHERE leave_request_id = $1 ORDER BY leave_date',
      [row8Id],
    );
    expect(row8ReqDays.rows.map((r) => r.leave_date)).toEqual(['2026-12-24', '2026-12-26']);
    await cancelAs(permProfileId, row8Id);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 4 });

    // Row 9: Range Sat 26..Mon 28 (no hol) -> Sat + Mon requested, Sun derived = 3 days
    await resetState({ permBalance: 3 });
    const row9Id = await submitAs(permProfileId, {
      startDate: '2026-12-26',
      endDate: '2026-12-28',
      mode: 'multiple_days',
    });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 3, lopUsed: 0, available: 0 });
    await cancelAs(permProfileId, row9Id);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 3 });
  });

  it('Matrix Rows 10-13: Half-day directional rules & Sat half-day rejection', async () => {
    // Row 10: Mon AM + Sun -> 1.5 days
    await resetState({ permBalance: 2 });
    const row10 = await previewAs(permProfileId, { startDate: '2026-12-28', mode: 'half_day', session: 'am' });
    expect(row10.totalDays).toBe(1.5);
    expect(row10.sundays.map((s) => s.date)).toEqual(['2026-12-27']);

    // Row 11: Mon PM + Tue 29 holiday -> Tue holiday charged, Sun NOT charged (1.5 days)
    await resetState({ permBalance: 2, holidays: [{ date: '2026-12-29', name: 'Tue Hol' }] });
    const row11 = await previewAs(permProfileId, { startDate: '2026-12-28', mode: 'half_day', session: 'pm' });
    expect(row11.additionalSundayDays).toBe(0);
    expect(row11.additionalHolidayDays).toBe(1);
    expect(row11.totalDays).toBe(1.5);

    // Row 12: Tue AM after Mon 28 holiday -> chains through Mon 28 hol + Sun 27 = 2.5 days (Confirmed Part B Decision 2)
    await resetState({ permBalance: 3, holidays: [{ date: '2026-12-28', name: 'Mon Hol' }] });
    const row12a = await previewAs(permProfileId, { startDate: '2026-12-29', mode: 'half_day', session: 'am' });
    expect(row12a.holidays.map((h) => h.date)).toEqual(['2026-12-28']);
    expect(row12a.sundays.map((s) => s.date)).toEqual(['2026-12-27']);
    expect(row12a.totalDays).toBe(2.5);

    // Tue PM after Mon 28 holiday -> 0.5 day only
    const row12b = await previewAs(permProfileId, { startDate: '2026-12-29', mode: 'half_day', session: 'pm' });
    expect(row12b.totalDays).toBe(0.5);
    expect(row12b.additionalHolidayDays).toBe(0);
    expect(row12b.additionalSundayDays).toBe(0);

    // Row 13: Sat half-day rejected
    await expect(
      previewAs(permProfileId, { startDate: '2026-12-26', mode: 'half_day', session: 'am' }),
    ).rejects.toThrow(/Half-day leave is not allowed on Saturday/i);
  });

  it('Matrix Rows 14-17: Unpaid LOP type, shared holiday multi-request cancel, TA-0021 pre-cutover untouched, & holiday_sandwich=false', async () => {
    // Row 14: Unpaid LOP leave type -> derived Fri 25 & Sun 27 ALSO LOP, balance untouched (3.0 stays 3.0)
    await resetState({ permBalance: 3.0, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const lopReqId = await submitAs(permProfileId, {
      startDate: '2026-12-26',
      leaveTypeId: unpaidLeaveTypeId,
    });
    const balAfterLopType = await getBalance(permProfileId);
    expect(balAfterLopType).toMatchObject({ used: 0, lopUsed: 3, available: 3 });
    const derLopRows = await db.query<{ charge_date: string; charge_kind: string; paid_portion: string; lop_portion: string }>(
      "SELECT charge_date::TEXT, charge_kind, paid_portion::TEXT, lop_portion::TEXT FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date",
      [permEmpId],
    );
    expect(derLopRows.rows.map((r) => [r.charge_date, r.charge_kind, Number(r.paid_portion), Number(r.lop_portion)])).toEqual([
      ['2026-12-25', 'holiday_sandwich', 0, 1],
      ['2026-12-27', 'sunday_sandwich', 0, 1],
    ]);
    await cancelAs(permProfileId, lopReqId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 3 });

    // Row 15: Thu 24 + Sat 26 sharing Fri 25 holiday; cancel 1 of 2 keeps Fri 25, cancel 2 of 2 reverses once; past-date & double-cancel guards
    await resetState({ permBalance: 5.0, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const thuId = await submitAs(permProfileId, { startDate: '2026-12-24' });
    const satId = await submitAs(permProfileId, { startDate: '2026-12-26' });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 4, lopUsed: 0, available: 1 });

    const friShared = await db.query<{ source_request_ids: string[] }>(
      "SELECT source_request_ids FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = DATE '2026-12-25' AND status = 'active'",
      [permEmpId],
    );
    expect(new Set(friShared.rows[0].source_request_ids)).toEqual(new Set([thuId, satId]));

    // Cancel Thu first -> Fri 25 stays active with [satId], balance refunded only for Thu (1.0) -> used 3, available 2
    await cancelAs(permProfileId, thuId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 3, lopUsed: 0, available: 2 });
    const friAfterThuCancel = await db.query<{ source_request_ids: string[]; status: string }>(
      "SELECT source_request_ids, status FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = DATE '2026-12-25'",
      [permEmpId],
    );
    expect(friAfterThuCancel.rows[0]).toEqual({ status: 'active', source_request_ids: [satId] });

    // Re-cancel Thu fails cleanly
    await expect(cancelAs(permProfileId, thuId)).rejects.toThrow(/Only applied leave requests can be cancelled/i);

    // Cancel Sat second -> Fri 25 & Sun 27 reversed once each -> used 0, available 5
    await cancelAs(permProfileId, satId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 5 });

    // Past-dated cancel blocked cleanly (seed 2026-12-18 while ist_today = 2026-12-21)
    const pastReqRes = await db.query<{ id: string }>(
      `INSERT INTO public.leave_requests (employee_id, leave_type_id, start_date, end_date, duration_mode, total_days, paid_days, lop_days, reason, status)
       VALUES ($1, $2, DATE '2026-12-18', DATE '2026-12-18', 'full_day', 1, 1, 0, 'Past', 'approved')
       RETURNING id`,
      [permEmpId, casualLeaveTypeId],
    );
    await expect(cancelAs(permProfileId, pastReqRes.rows[0].id)).rejects.toThrow(/has passed and cannot be cancelled/i);

    // Row 16: Pre-cutover TA-0021 Thu 24 Dec leave stays untouched (no Fri 25 holiday charge created)
    await resetState({ permBalance: 2.0, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const preCutIdRes = await db.query<{ id: string }>(
      `INSERT INTO public.leave_requests (employee_id, leave_type_id, start_date, end_date, duration_mode, total_days, paid_days, lop_days, reason, status, created_at)
       VALUES ($1, $2, DATE '2026-12-24', DATE '2026-12-24', 'full_day', 1, 1, 0, 'Pre-cutover leave', 'approved', TIMESTAMPTZ '2026-12-19 10:00:00+05:30')
       RETURNING id`,
      [permEmpId, casualLeaveTypeId],
    );
    await db.query(
      `INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
       VALUES ($1, $2, DATE '2026-12-24', 1, false)`,
      [preCutIdRes.rows[0].id, permEmpId],
    );
    // Sync helper runs via internal trigger/submit on later date (Mon 28) -> MUST NOT touch Thu 24's Fri 25 holiday!
    const monId = await submitAs(permProfileId, { startDate: '2026-12-28' });
    const activeKinds = await db.query<{ charge_date: string; charge_kind: string }>(
      "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date",
      [permEmpId],
    );
    expect(activeKinds.rows).toEqual([{ charge_date: '2026-12-27', charge_kind: 'sunday_sandwich' }]);
    await cancelAs(permProfileId, monId);

    // Row 17: Later version disabling holiday_sandwich STILL walks across Sat holiday into Sunday (only sunday_sandwich emitted)
    await resetState({ permBalance: 3.0, holidays: [{ date: '2027-01-02', name: 'Sat Jan Hol' }] });
    await db.query(
      `INSERT INTO public.company_leave_policy_versions (version_number, version_label, effective_from, change_reason, is_active, settings)
       SELECT 2, '2.0', DATE '2027-01-01', 'Disable holiday sandwich for regression check', true, jsonb_set(settings, '{holiday_sandwich,enabled}', 'false'::jsonb)
       FROM public.company_leave_policy_versions WHERE version_label = '1.0' LIMIT 1`,
    );
    const v2NoHolPreview = await previewAs(permProfileId, { startDate: '2027-01-01' });
    expect(v2NoHolPreview.holidays).toEqual([]);
    expect(v2NoHolPreview.sundays.map((s) => s.date)).toEqual(['2027-01-03']);
    expect(v2NoHolPreview.totalDays).toBe(2);
  });

  it('Live Late Penalty Suite (Trainee + Permanent): 1st-4th lates, Jan reset, Sat/Mon AM Sunday (no holiday chain), leave suppression, correct_attendance reversal, frozen split', async () => {
    for (const persona of [
      { label: 'Trainee', empId: traineeEmpId, profileId: traineeProfileId },
      { label: 'Permanent', empId: permEmpId, profileId: permProfileId },
    ]) {
      await resetState({
        permBalance: 2.0,
        traineeJoined: '2026-10-15', // 2 completed months (earned = 2.0)
        holidays: [{ date: '2026-12-25', name: 'Christmas' }],
      });

      const makeLate = async (date: string, hhmm: string) => {
        await execAsUser(db, adminProfileId, async () => {
          await db.query(
            'SELECT public.correct_attendance($1, $2::DATE, ($2 || $3)::TIMESTAMPTZ, ($2 || $4)::TIMESTAMPTZ, $5)',
            [persona.empId, date, ` ${hhmm}:00+05:30`, ' 19:00:00+05:30', `Late mark on ${date}`],
          );
        });
      };

      // 1st & 2nd lates -> 0 derived penalty
      await makeLate('2026-12-21', '10:30');
      await makeLate('2026-12-23', '10:30');
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 0, lopUsed: 0, available: 2 });

      // 3rd late on Sat 26 Dec (morning 10:30, adjacent to Fri 25 holiday!) -> 0.5 late_penalty + Sun 27 (NO Fri 25 holiday!)
      await makeLate('2026-12-26', '10:30');
      const satLateDer = await db.query<{ charge_date: string; charge_kind: string; portion: string; paid_portion: string; lop_portion: string; reason_code: string }>(
        "SELECT charge_date::TEXT, charge_kind, portion::TEXT, paid_portion::TEXT, lop_portion::TEXT, reason_code FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_kind, charge_date",
        [persona.empId],
      );
      expect(satLateDer.rows.map((r) => [r.charge_date, r.charge_kind, Number(r.paid_portion), Number(r.lop_portion)])).toEqual([
        ['2026-12-26', 'late_penalty', 0.5, 0],
        ['2026-12-27', 'sunday_sandwich', 1, 0],
      ]);
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 1.5, lopUsed: 0, available: 0.5 });

      // 4th late on Tue 29 Dec -> additional 0.5 late_penalty -> balance exhausted -> exact frozen split check
      await makeLate('2026-12-29', '10:30');
      expect(await getBalance(persona.profileId)).toMatchObject({ used: 2.0, lopUsed: 0, available: 0 });

      // Half-day leave on 2026-12-21 suppresses that late -> Sat drops to rank 2, Tue drops to rank 3 -> reversals refunded once!
      const halfId = await submitAs(persona.profileId, {
        startDate: '2026-12-22', // add a weekday first to test later, no let's apply half day directly on future Mon 28 or Thu 24, wait let's test correct_attendance reversal first!
        mode: 'half_day',
        session: 'am',
      });
      await cancelAs(persona.profileId, halfId);

      // Admin corrects Sat 26 late -> On-time (10:00) -> Sat penalty + Sun 27 orphaned sandwich BOTH reversed, Tue 29 promoted cleanly to rank 3 (already penalized, still only 0.5)
      await execAsUser(db, adminProfileId, async () => {
        await db.query(
          'SELECT public.correct_attendance($1, DATE \'2026-12-26\', TIMESTAMPTZ \'2026-12-26 10:00:00+05:30\', TIMESTAMPTZ \'2026-12-26 19:00:00+05:30\', $2)',
          [persona.empId, 'Admin waived Sat lateness'],
        );
      });
      const afterWaive = await db.query<{ charge_date: string; charge_kind: string; portion: string }>(
        "SELECT charge_date::TEXT, charge_kind, portion::TEXT FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date",
        [persona.empId],
      );
      expect(afterWaive.rows.map((r) => [r.charge_date, r.charge_kind, Number(r.portion)])).toEqual([
        ['2026-12-29', 'late_penalty', 0.5],
      ]);

      // Month reset in Jan 2027: 1st & 2nd Jan lates = 0 penalty
      await makeLate('2027-01-05', '10:30');
      await makeLate('2027-01-07', '10:30');
      const janLates = await db.query<{ charge_date: string }>(
        "SELECT charge_date::TEXT FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' AND month_key = '2027-01'",
        [persona.empId],
      );
      expect(janLates.rows).toEqual([]);

      // Option A leave suppression directly on Mon 28 late (3rd Dec late -> then AM leave on Mon 28 -> suppressed!)
      await makeLate('2026-12-28', '10:30'); // ranks: Dec 21 (#1), Dec 23 (#2), Dec 28 (#3 Mon AM -> triggers Sun 27!), Dec 29 (#4)
      const withMonAm = await db.query<{ charge_date: string; charge_kind: string }>(
        "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date, charge_kind",
        [persona.empId],
      );
      expect(withMonAm.rows).toContainEqual({ charge_date: '2026-12-27', charge_kind: 'sunday_sandwich' });
      expect(withMonAm.rows).toContainEqual({ charge_date: '2026-12-28', charge_kind: 'late_penalty' });

      // Approved half-day leave on Mon 28 PM (cannot clock in? Wait: leave suppresses lateness on 28th)
      const monPmLeave = await submitAs(persona.profileId, {
        startDate: '2026-12-28',
        mode: 'half_day',
        session: 'pm',
      });
      const afterMonLeave = await db.query<{ charge_date: string; charge_kind: string }>(
        "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date, charge_kind",
        [persona.empId],
      );
      // Mon 28 late suppressed & Sun 27 removed; Dec 29 becomes rank 3 (remains penalized with original frozen split)
      expect(afterMonLeave.rows).toEqual([{ charge_date: '2026-12-29', charge_kind: 'late_penalty' }]);
      await cancelAs(persona.profileId, monPmLeave);
    }

    // Verify Mon PM 3rd late (>= 15:00 IST) does NOT trigger Sunday 27 sandwich
    await resetState({ permBalance: 2.0 });
    await execAsUser(db, adminProfileId, async () => {
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-21\', TIMESTAMPTZ \'2026-12-21 10:30:00+05:30\', TIMESTAMPTZ \'2026-12-21 19:00:00+05:30\', \'Late 1 for Mon PM test\')', [permEmpId]);
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-23\', TIMESTAMPTZ \'2026-12-23 10:30:00+05:30\', TIMESTAMPTZ \'2026-12-23 19:00:00+05:30\', \'Late 2 for Mon PM test\')', [permEmpId]);
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-28\', TIMESTAMPTZ \'2026-12-28 15:15:00+05:30\', TIMESTAMPTZ \'2026-12-28 19:00:00+05:30\', \'Late 3 Mon PM test\')', [permEmpId]);
    });
    const monPmRows = await db.query<{ charge_date: string; charge_kind: string }>(
      "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active'",
      [permEmpId],
    );
    expect(monPmRows.rows).toEqual([{ charge_date: '2026-12-28', charge_kind: 'late_penalty' }]);
  });

  it('Trigger safety proof: failure in late engine AND failure in audit_logs STILL lets attendance write succeed', async () => {
    await resetState({ permBalance: 2.0 });
    const origFnRes = await db.query<{ def: string }>(
      "SELECT pg_get_functiondef('public._sync_late_penalties_for_employee(uuid, text)'::regprocedure) AS def",
    );
    const origDef = origFnRes.rows[0].def;

    await db.exec(`
      CREATE OR REPLACE FUNCTION public._sync_late_penalties_for_employee(p_employee_id UUID, p_reason TEXT DEFAULT 'Attendance updated')
      RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated late engine boom!';
      END;
      $$;

      CREATE OR REPLACE FUNCTION public._test_break_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'policy.sync_error' THEN
          RAISE EXCEPTION 'Simulated audit_logs boom!';
        END IF;
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER trg_test_break_audit
        BEFORE INSERT ON public.audit_logs
        FOR EACH ROW EXECUTE FUNCTION public._test_break_audit();
    `);

    try {
      await execAsUser(db, adminProfileId, async () => {
        const res = await db.query<{ id: string; is_late: boolean }>(
          "SELECT id, is_late FROM public.correct_attendance($1, DATE '2026-12-21', TIMESTAMPTZ '2026-12-21 10:30:00+05:30', TIMESTAMPTZ '2026-12-21 19:00:00+05:30', 'Attendance must never be blocked')",
          [permEmpId],
        );
        expect(res.rows[0].is_late).toBe(true);
      });
    } finally {
      await db.exec(`
        DROP TRIGGER IF EXISTS trg_test_break_audit ON public.audit_logs;
        DROP FUNCTION IF EXISTS public._test_break_audit();
        ${origDef};
        REVOKE ALL ON FUNCTION public._sync_late_penalties_for_employee(UUID, TEXT) FROM PUBLIC, anon, authenticated;
      `);
    }
  });

  it('close_month for 2026-12 writes NO late_deduction tx, sets monthly_summaries.late_deduction = 0, preserves leave_used & accruals', async () => {
    await resetState({ permBalance: 2.0, traineeJoined: '2026-10-15' });

    // Seed 3 Dec lates on permEmpId so live engine creates a 0.5 late_penalty
    await execAsUser(db, adminProfileId, async () => {
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-21\', TIMESTAMPTZ \'2026-12-21 10:30:00+05:30\', TIMESTAMPTZ \'2026-12-21 19:00:00+05:30\', \'Dec late 1\')', [permEmpId]);
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-22\', TIMESTAMPTZ \'2026-12-22 10:30:00+05:30\', TIMESTAMPTZ \'2026-12-22 19:00:00+05:30\', \'Dec late 2\')', [permEmpId]);
      await db.query('SELECT public.correct_attendance($1, DATE \'2026-12-23\', TIMESTAMPTZ \'2026-12-23 10:30:00+05:30\', TIMESTAMPTZ \'2026-12-23 19:00:00+05:30\', \'Dec late 3\')', [permEmpId]);
    });

    await db.exec(`
      CREATE OR REPLACE FUNCTION public.ist_today() RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT DATE '2027-01-05'; $$;
    `);
    try {
      await execAsUser(db, adminProfileId, async () => {
        await db.query("SELECT public.close_month('2026-12')");
      });

      const lateTx = await db.query<{ cnt: string }>(
        "SELECT count(*)::TEXT AS cnt FROM public.leave_transactions WHERE month_key = '2026-12' AND tx_type = 'late_deduction'",
      );
      expect(Number(lateTx.rows[0].cnt)).toBe(0);

      const ms = await db.query<{ late_days: number; late_deduction: string }>(
        "SELECT late_days, late_deduction::TEXT FROM public.monthly_summaries WHERE employee_id = $1 AND month_key = '2026-12'",
        [permEmpId],
      );
      expect(ms.rows[0].late_days).toBe(3);
      expect(Number(ms.rows[0].late_deduction)).toBe(0);
    } finally {
      await db.exec(`
        CREATE OR REPLACE FUNCTION public.ist_today() RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT DATE '2026-12-21'; $$;
      `);
    }
  });

  it('ACL & trigger invariants + 202612210006 rollback restores Step 2 / 0005 behavior', async () => {
    // 0 policy triggers on holidays; _ functions revoked from anon & authenticated
    const holTriggers = await db.query<{ tgname: string }>(
      "SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relname = 'holidays' AND NOT t.tgisinternal ORDER BY t.tgname",
    );
    expect(holTriggers.rows.map((r) => r.tgname)).toEqual([
      'trg_holidays_sync_year',
      'trg_holidays_updated_at',
    ]);

    const privCheck = await db.query<{ fn: string; anon_ok: boolean; auth_ok: boolean }>(
      `SELECT
         p.proname AS fn,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_ok
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           '_lock_employee_policy_scope',
           '_is_non_working_policy_day',
           '_compute_non_working_chain',
           '_plan_leave_and_sandwich',
           '_sync_derived_sandwiches_for_employee',
           '_sync_late_penalties_for_employee',
           '_trg_attendance_policy_recompute_stmt',
           '_trg_leave_requests_policy_recompute_stmt'
         )`,
    );
    expect(privCheck.rows.length).toBe(8);
    for (const row of privCheck.rows) {
      expect(row).toMatchObject({ anon_ok: false, auth_ok: false });
    }

    // Apply rollback patch -> verify Step 2 / 0005 behavior is restored cleanly
    await resetState({ permBalance: 3.0, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const rollbackSql = readFileSync(
      resolve(process.cwd(), 'supabase/rollbacks/202612210006_step3_holiday_sandwich_and_late_penalty_rollback.sql'),
      'utf8',
    );
    await db.exec(rollbackSql);

    const preAfterRollback = await previewAs(permProfileId, { startDate: '2026-12-26' });
    // Step 2 / 0005: Fri 25 holiday NOT added; Sat 26 + Sun 27 = 2 days only
    expect(preAfterRollback.additionalSundayDays).toBe(1);
    expect(preAfterRollback.totalDays).toBe(2);
    expect(preAfterRollback.holidays ?? []).toEqual([]);

    // Re-apply 0006 so database ends in valid Step 3 state
    const forward0006Sql = readFileSync(
      resolve(MIGRATIONS_DIR, '202612210006_step3_holiday_sandwich_and_late_penalty.sql'),
      'utf8',
    );
    await db.exec(forward0006Sql);
    await db.exec(`
      UPDATE public.leave_policy_engine_state
      SET
        sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30',
        holiday_sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30',
        late_penalty_cutover_at = TIMESTAMPTZ '2026-12-21 00:00:00+05:30'
      WHERE id = 'active';
    `);
    const preAfterReapply = await previewAs(permProfileId, { startDate: '2026-12-26' });
    expect(preAfterReapply.additionalHolidayDays).toBe(1);
    expect(preAfterReapply.additionalSundayDays).toBe(1);
    expect(preAfterReapply.totalDays).toBe(3);
  });

  it('0.5 balance apply+cancel restores exact 0.5; two holiday rows on one date charge once; preview_leave_policy & guards work', async () => {
    // 1. preview_leave_policy returns holidays, additionalHolidayDays & totals from Step 3 planner
    await resetState({ permBalance: 2.0, holidays: [{ date: '2026-12-25', name: 'Christmas Day' }] });
    const previewSelf = await previewAs(permProfileId, { startDate: '2026-12-26' });
    expect(previewSelf).toMatchObject({
      requestedDays: 1,
      additionalHolidayDays: 1,
      additionalSundayDays: 1,
      totalDays: 3,
      paidDays: 2,
      lopDays: 1,
      balanceAfter: 0,
      hasSandwich: true,
    });
    expect(previewSelf.holidays).toHaveLength(1);
    expect(previewSelf.holidays[0]).toMatchObject({
      date: '2026-12-25',
      paidPortion: 1,
      lopPortion: 0,
      isLop: false,
      alreadyCharged: false,
      reasonCode: 'holiday_day_after',
    });

    // Employee cannot preview for another employee; admin can preview for target employee
    await expect(
      execAsUser(db, traineeProfileId, async () => {
        await db.query(
          "SELECT public.preview_leave_policy($1, DATE '2026-12-26', DATE '2026-12-26', 'full_day'::public.leave_duration_mode, NULL, $2, true)",
          [casualLeaveTypeId, permEmpId],
        );
      }),
    ).rejects.toThrow(/Employees cannot preview leave for another employee/i);

    await execAsUser(db, adminProfileId, async () => {
      const adminPreRes = await db.query<{ p: PlanPreviewResult }>(
        "SELECT public.preview_leave_policy($1, DATE '2026-12-26', DATE '2026-12-26', 'full_day'::public.leave_duration_mode, NULL, $2, true) AS p",
        [casualLeaveTypeId, permEmpId],
      );
      expect(adminPreRes.rows[0].p.additionalHolidayDays).toBe(1);
      expect(adminPreRes.rows[0].p.holidays).toHaveLength(1);
    });

    // 2. Two approved holiday rows on one date (2026-12-25) -> charged ONCE, no duplicate error
    await resetState({ permBalance: 3.0 });
    await db.query(
      `INSERT INTO public.holidays (holiday_date, name, holiday_type, state, approval_status, is_active, is_optional)
       VALUES
         (DATE '2026-12-25', 'Christmas', 'government', 'All', 'approved', true, false),
         (DATE '2026-12-25', 'Christmas Regional', 'company', 'Tamil Nadu', 'approved', true, false)`,
    );
    const dupHolPre = await previewAs(permProfileId, { startDate: '2026-12-26' });
    expect(dupHolPre.additionalHolidayDays).toBe(1);
    expect(dupHolPre.holidays).toHaveLength(1);
    expect(dupHolPre.totalDays).toBe(3);

    const dupHolReqId = await submitAs(permProfileId, { startDate: '2026-12-26' });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 3, lopUsed: 0, available: 0 });
    const dupDer = await db.query<{ charge_date: string; charge_kind: string }>(
      "SELECT charge_date::TEXT, charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_date",
      [permEmpId],
    );
    expect(dupDer.rows).toEqual([
      { charge_date: '2026-12-25', charge_kind: 'holiday_sandwich' },
      { charge_date: '2026-12-27', charge_kind: 'sunday_sandwich' },
    ]);
    await cancelAs(permProfileId, dupHolReqId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 3 });

    // 3. 0.5 balance: apply half-day + cancel -> exact 0.5 restored; apply full-day with holiday/Sunday + cancel -> exact 0.5 restored
    await resetState({ permBalance: 0.5, holidays: [{ date: '2026-12-25', name: 'Christmas' }] });
    const halfReqId = await submitAs(permProfileId, { startDate: '2026-12-22', mode: 'half_day', session: 'am' });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0.5, lopUsed: 0, available: 0 });
    await cancelAs(permProfileId, halfReqId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 0.5 });

    const satHalfBalId = await submitAs(permProfileId, { startDate: '2026-12-26' });
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0.5, lopUsed: 2.5, available: 0 });
    await cancelAs(permProfileId, satHalfBalId);
    expect(await getBalance(permProfileId)).toMatchObject({ used: 0, lopUsed: 0, available: 0.5 });

    // 4. NULL employee guard in submit_leave_request (fires before locking)
    await expect(
      execAsUser(db, adminProfileId, async () => {
        await db.query(
          "SELECT public.submit_leave_request($1, DATE '2026-12-22', DATE '2026-12-22', 'full_day'::public.leave_duration_mode, NULL, 'No employee record', NULL, true)",
          [casualLeaveTypeId],
        );
      }),
    ).rejects.toThrow(/Active employee profile not found/i);

    await expect(
      execAsUser(db, adminProfileId, async () => {
        await db.query(
          "SELECT public.submit_leave_request($1, DATE '2026-12-22', DATE '2026-12-22', 'full_day'::public.leave_duration_mode, NULL, 'Missing target uuid', '99999999-9999-4999-8999-999999999999'::UUID, true)",
          [casualLeaveTypeId],
        );
      }),
    ).rejects.toThrow(/Active employee profile not found/i);

    // 5. Swallowed late-sync error in submit_leave_request & cancel_leave_request logs 'policy.sync_error' to audit_logs
    await resetState({ permBalance: 2.0 });
    const origSyncFnRes = await db.query<{ def: string }>(
      "SELECT pg_get_functiondef('public._sync_late_penalties_for_employee(uuid, text)'::regprocedure) AS def",
    );
    await db.exec(`
      CREATE OR REPLACE FUNCTION public._sync_late_penalties_for_employee(p_employee_id UUID, p_reason TEXT DEFAULT 'Attendance late sync')
      RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated late sync error during leave submit/cancel';
      END;
      $$;
    `);
    try {
      const reqWithErrId = await submitAs(permProfileId, { startDate: '2026-12-22' });
      await cancelAs(permProfileId, reqWithErrId);
      const syncErrLogs = await db.query<{ ops: string[] }>(
        "SELECT array_agg(after_data->>'op' ORDER BY created_at ASC) AS ops FROM public.audit_logs WHERE action = 'policy.sync_error' AND target_employee_id = $1",
        [permEmpId],
      );
      expect(syncErrLogs.rows[0].ops).toEqual(['LEAVE_SUBMIT_LATE_SYNC', 'LEAVE_CANCEL_LATE_SYNC']);
    } finally {
      await db.exec(`
        ${origSyncFnRes.rows[0].def};
        REVOKE ALL ON FUNCTION public._sync_late_penalties_for_employee(UUID, TEXT) FROM PUBLIC, anon, authenticated;
      `);
    }
  });

  it('Failing late sync never blocks employee clock_in', async () => {
    await resetState({ permBalance: 2.0 });
    // Seed 2 prior Dec lates (ist_today is 2026-12-21, so set cutover to Dec 1 and clock in on Dec 21 as 3rd late!)
    await db.exec(`
      UPDATE public.leave_policy_engine_state
      SET late_penalty_cutover_at = TIMESTAMPTZ '2026-12-01 00:00:00+05:30'
      WHERE id = 'active';
      INSERT INTO public.company_leave_policy_versions (version_number, version_label, effective_from, change_reason, is_active, settings)
      SELECT 9, 'test-dec1', DATE '2026-12-01', 'Test Dec 1 cutover for clock_in test', true,
             jsonb_set(settings, '{late_penalty,count_from}', '"2026-12-01"'::jsonb)
      FROM public.company_leave_policy_versions WHERE version_label = '1.0' LIMIT 1;
    `);
    await execAsUser(db, adminProfileId, async () => {
      await db.query("SELECT public.correct_attendance($1, DATE '2026-12-18', TIMESTAMPTZ '2026-12-18 10:30:00+05:30', TIMESTAMPTZ '2026-12-18 19:00:00+05:30', 'Prior late 1 before clock_in')", [permEmpId]);
      await db.query("SELECT public.correct_attendance($1, DATE '2026-12-19', TIMESTAMPTZ '2026-12-19 10:30:00+05:30', TIMESTAMPTZ '2026-12-19 19:00:00+05:30', 'Prior late 2 before clock_in')", [permEmpId]);
    });

    const origSyncRes = await db.query<{ def: string }>(
      "SELECT pg_get_functiondef('public._sync_late_penalties_for_employee(uuid, text)'::regprocedure) AS def",
    );
    await db.exec(`
      CREATE OR REPLACE FUNCTION public._sync_late_penalties_for_employee(p_employee_id UUID, p_reason TEXT DEFAULT 'Attendance late sync')
      RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated late sync crash during clock_in';
      END;
      $$;
      CREATE OR REPLACE FUNCTION public._test_break_audit_clock_in()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'policy.sync_error' THEN
          RAISE EXCEPTION 'Simulated audit crash during clock_in';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_test_break_audit_clock_in
        BEFORE INSERT ON public.audit_logs
        FOR EACH ROW EXECUTE FUNCTION public._test_break_audit_clock_in();
    `);

    try {
      await execAsUser(db, permProfileId, async () => {
        const cinRes = await db.query<{ status: string; is_late: boolean }>(
          "SELECT status, is_late FROM public.clock_in(TIMESTAMPTZ '2026-12-21 10:35:00+05:30')",
        );
        expect(cinRes.rows[0]).toEqual({ status: 'In Progress', is_late: true });
      });
    } finally {
      await db.exec(`
        DROP TRIGGER IF EXISTS trg_test_break_audit_clock_in ON public.audit_logs;
        DROP FUNCTION IF EXISTS public._test_break_audit_clock_in();
        ${origSyncRes.rows[0].def};
        REVOKE ALL ON FUNCTION public._sync_late_penalties_for_employee(UUID, TEXT) FROM PUBLIC, anon, authenticated;
      `);
    }
  });
});

describe('PostgreSQL (PGlite) 0006 upgrade & rollback from production-shaped 0004+0005 only state', () => {
  it('snapshots 0004+0005 functions into backups_20261221.pre_step3_function_defs, upgrades cleanly to 0006, and rolls back cleanly', async () => {
    const prodDb = new PGlite();
    const adminId = '00000000-0000-4000-8000-000000000001';
    const empUserId = '00000000-0000-4000-8000-000000000013';
    const empId = '10000000-0000-4000-8000-000000000013';

    try {
      await prodDb.exec(`
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY, email TEXT);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
          SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
        $$;
        CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB LANGUAGE sql STABLE AS $$
          SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::JSONB, '{}'::JSONB);
        $$;
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF;
        END $$;
      `);

      const pre0006Files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => /^\d{12}_.*\.sql$/.test(f) && f <= '202612210005_sandwich_allocation_requested_first.sql')
        .sort();

      for (const file of pre0006Files) {
        const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8').replace(
          /CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi,
          '-- pgcrypto omitted in PGlite',
        );
        await prodDb.exec(sql);
        if (file.startsWith('202612210004_')) {
          // Strip 0002-only artifacts so DB matches live production (0004+0005 only: no policy triggers or 0002 columns/constraints)
          await prodDb.exec(`
            ALTER TABLE public.leave_request_days DROP CONSTRAINT IF EXISTS chk_leave_request_days_portion_sum;
            ALTER TABLE public.leave_request_days
              ALTER COLUMN paid_portion DROP NOT NULL,
              ALTER COLUMN paid_portion DROP DEFAULT,
              ALTER COLUMN lop_portion DROP NOT NULL,
              ALTER COLUMN lop_portion DROP DEFAULT;
            ALTER TABLE public.derived_leave_days ALTER COLUMN migration_tag DROP NOT NULL;
            DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_ins ON public.attendance;
            DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_upd ON public.attendance;
            DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_del ON public.attendance;
            DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_upd ON public.leave_requests;
            DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_del ON public.leave_requests;
            DROP TRIGGER IF EXISTS trg_holidays_policy_recompute ON public.holidays;
            DROP FUNCTION IF EXISTS public._trg_attendance_policy_recompute_stmt();
            DROP FUNCTION IF EXISTS public._trg_leave_requests_policy_recompute_stmt();
            DROP FUNCTION IF EXISTS public._trg_holidays_policy_recompute();
            DROP FUNCTION IF EXISTS public._recompute_employee_policy_charges(UUID, TEXT, TEXT, BOOLEAN);
            DROP FUNCTION IF EXISTS public._holiday_adjacent_working_days(DATE, BOOLEAN);
            DROP FUNCTION IF EXISTS public._plan_leave_and_sandwich(UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN, UUID);
          `);
        }
      }

      // Deterministic clock & seed data + approved Dec 25 holiday + 1.0 balance
      await prodDb.exec(`
        CREATE OR REPLACE FUNCTION public.ist_today() RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT DATE '2026-12-21'; $$;
        UPDATE public.leave_policy_engine_state SET sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30' WHERE id = 'active';
        UPDATE public.office_settings SET last_closed_month = '2026-11' WHERE id = 'active';
        INSERT INTO auth.users (id, email) VALUES ('${adminId}', 'admin@prod.local'), ('${empUserId}', 'emp@prod.local');
        INSERT INTO public.profiles (id, email, full_name) VALUES ('${adminId}', 'admin@prod.local', 'Admin'), ('${empUserId}', 'emp@prod.local', 'Employee');
        INSERT INTO public.user_roles (user_id, role) VALUES ('${adminId}', 'admin'), ('${empUserId}', 'employee');
        INSERT INTO public.employees (id, profile_id, employee_code, employment_type, joining_date, account_status)
        VALUES ('${empId}', '${empUserId}', 'TA-0099', 'Permanent', DATE '2026-12-01', 'active');
        DELETE FROM public.holidays;
        INSERT INTO public.holidays (holiday_date, name, holiday_type, approval_status, is_active, is_optional)
        VALUES (DATE '2026-12-25', 'Christmas', 'company', 'approved', true, false);
      `);
      const ltRes = await prodDb.query<{ id: string }>("SELECT id FROM public.leave_types WHERE code = 'casual' LIMIT 1");
      const casualId = ltRes.rows[0].id;

      // Calibrate permanent employee balance to 1.0 day
      let curAvail = 0;
      await execAsUser(prodDb, empUserId, async () => {
        const b = await prodDb.query<{ bal: LeaveBalanceResult }>('SELECT public.get_employee_leave_balance(NULL) AS bal');
        curAvail = b.rows[0].bal.available;
      });
      if (1.0 - curAvail !== 0) {
        await prodDb.query(
          `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
           VALUES ($1, '2026-11', 'adjustment', $2, 'Target balance 1.0', 'prod_seed_bal')`,
          [empId, 1.0 - curAvail],
        );
        await prodDb.query('SELECT public.recompute_employee_balance($1)', [empId]);
      }

      // Run exact Query 4 + Query 6 backup before 0006
      await prodDb.exec(`
        CREATE SCHEMA IF NOT EXISTS backups_20261221;
        REVOKE ALL ON SCHEMA backups_20261221 FROM PUBLIC, anon, authenticated;
        CREATE TABLE IF NOT EXISTS backups_20261221.pre_step3_function_defs AS
        SELECT
          p.oid,
          p.proname,
          pg_get_function_identity_arguments(p.oid) AS args,
          pg_get_functiondef(p.oid) AS definition,
          now() AS backed_up_at
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            '_lock_employee_policy_scope',
            '_plan_leave_and_sandwich',
            '_sync_sunday_sandwiches_for_employee',
            'submit_leave_request',
            'cancel_leave_request',
            'clock_out',
            'correct_attendance',
            'close_month',
            '_trg_attendance_policy_recompute_stmt',
            '_trg_leave_requests_policy_recompute_stmt',
            '_trg_holidays_policy_recompute'
          );
        REVOKE ALL ON backups_20261221.pre_step3_function_defs FROM PUBLIC, anon, authenticated;
      `);

      const backedUp = await prodDb.query<{ proname: string }>(
        'SELECT proname FROM backups_20261221.pre_step3_function_defs ORDER BY proname',
      );
      expect(backedUp.rows.map((r) => r.proname)).toEqual([
        '_lock_employee_policy_scope',
        '_plan_leave_and_sandwich',
        '_sync_sunday_sandwiches_for_employee',
        'cancel_leave_request',
        'clock_out',
        'close_month',
        'correct_attendance',
        'submit_leave_request',
      ]);

      // Capture exact md5(prosrc) & lengths from 0001-0005 chain in PGlite
      const fnHashes = await prodDb.query<{
        proname: string;
        args: string;
        prosrc_md5: string;
        prosrc_len: number;
        funcdef_len: number;
      }>(`
        SELECT
          p.proname,
          pg_get_function_identity_arguments(p.oid) AS args,
          md5(p.prosrc) AS prosrc_md5,
          char_length(p.prosrc) AS prosrc_len,
          char_length(pg_get_functiondef(p.oid)) AS funcdef_len
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'submit_leave_request',
            'cancel_leave_request',
            'clock_out',
            'correct_attendance',
            'close_month',
            '_plan_leave_and_sandwich',
            '_sync_sunday_sandwiches_for_employee',
            '_lock_employee_policy_scope'
          )
        ORDER BY p.proname ASC, args ASC
      `);
      expect(fnHashes.rows).toHaveLength(8);

      // Verify exact READ-ONLY readiness query (columns + 8 fns + ordered loop rows)
      const readinessRes = await prodDb.query<{
        rollback_ready: boolean;
        exec_order: number | null;
        proname: string | null;
      }>(`
        WITH req_cols(col_name) AS (
          VALUES ('oid'), ('proname'), ('args'), ('definition'), ('backed_up_at')
        ),
        req_fns(exec_order, fn_name) AS (
          VALUES
            (1, '_lock_employee_policy_scope'),
            (2, '_sync_sunday_sandwiches_for_employee'),
            (3, '_plan_leave_and_sandwich'),
            (4, 'submit_leave_request'),
            (5, 'cancel_leave_request'),
            (6, 'clock_out'),
            (7, 'correct_attendance'),
            (8, 'close_month')
        ),
        col_check AS (
          SELECT array_agg(r.col_name ORDER BY r.col_name) FILTER (
            WHERE NOT EXISTS (
              SELECT 1 FROM information_schema.columns c
              WHERE c.table_schema = 'backups_20261221'
                AND c.table_name = 'pre_step3_function_defs'
                AND c.column_name = r.col_name
            )
          ) AS missing_cols
          FROM req_cols r
        ),
        latest_defs AS (
          SELECT DISTINCT ON (b.proname, b.args)
            b.oid,
            b.proname,
            b.args,
            b.definition,
            b.backed_up_at
          FROM backups_20261221.pre_step3_function_defs b
          JOIN req_fns rf ON rf.fn_name = b.proname
          ORDER BY b.proname, b.args, b.backed_up_at DESC NULLS LAST, b.oid DESC
        ),
        fn_check AS (
          SELECT array_agg(rf.fn_name ORDER BY rf.exec_order) FILTER (
            WHERE NOT EXISTS (
              SELECT 1 FROM latest_defs ld
              WHERE ld.proname = rf.fn_name
                AND ld.definition IS NOT NULL
                AND ld.definition <> ''
            )
          ) AS missing_fns
          FROM req_fns rf
        )
        SELECT
          (to_regclass('backups_20261221.pre_step3_function_defs') IS NOT NULL
           AND COALESCE(array_length(cc.missing_cols, 1), 0) = 0
           AND COALESCE(array_length(fc.missing_fns, 1), 0) = 0) AS rollback_ready,
          COALESCE(cc.missing_cols, '{}'::TEXT[]) AS missing_cols,
          COALESCE(fc.missing_fns, '{}'::TEXT[]) AS missing_fns,
          rf.exec_order,
          ld.oid,
          ld.proname,
          ld.args,
          char_length(ld.definition) AS def_length,
          md5(ld.definition) AS def_md5,
          ld.backed_up_at
        FROM col_check cc
        CROSS JOIN fn_check fc
        LEFT JOIN req_fns rf ON true
        LEFT JOIN latest_defs ld ON ld.proname = rf.fn_name
        ORDER BY rf.exec_order ASC, ld.oid ASC
      `);
      expect(readinessRes.rows).toHaveLength(8);
      for (let i = 0; i < 8; i += 1) {
        expect(readinessRes.rows[i].rollback_ready).toBe(true);
        expect(readinessRes.rows[i].exec_order).toBe(i + 1);
      }

      // Calibrate permanent employee to 3.0 days so Step 3 leave + lates both deduct from balance,
      // then prove rollback reverses every active holiday_sandwich & late_penalty + refunds via derived_<id>_reversal!
      await prodDb.query(
        `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
         VALUES ($1, '2026-11', 'adjustment', 2.0, 'Seed 3.0 total for Step 3 reversal rollback test', 'prod_seed_bal_plus2')`,
        [empId],
      );
      await prodDb.query('SELECT public.recompute_employee_balance($1)', [empId]);

      // Apply 0006 forward migration on top of 0004+0005 state
      await prodDb.exec(readFileSync(resolve(MIGRATIONS_DIR, '202612210006_step3_holiday_sandwich_and_late_penalty.sql'), 'utf8'));
      await prodDb.exec(`
        UPDATE public.leave_policy_engine_state
        SET
          holiday_sandwich_cutover_at = TIMESTAMPTZ '2026-12-20 00:00:00+05:30',
          late_penalty_cutover_at = TIMESTAMPTZ '2026-12-21 00:00:00+05:30'
        WHERE id = 'active';
      `);

      // Verify Step 3 active on 0004+0005 DB: Sat 26 + Fri 25 hol + Sun 27 = 3 days (all 3 paid out of 3.0 balance)
      await execAsUser(prodDb, empUserId, async () => {
        const res = await prodDb.query<{ p: PlanPreviewResult }>(
          "SELECT public.preview_leave_policy($1, DATE '2026-12-26', DATE '2026-12-26', 'full_day'::public.leave_duration_mode, NULL, NULL, true) AS p",
          [casualId],
        );
        expect(res.rows[0].p).toMatchObject({
          requestedDays: 1,
          additionalHolidayDays: 1,
          additionalSundayDays: 1,
          totalDays: 3,
          paidDays: 3,
          lopDays: 0,
        });
      });

      // Create an active holiday_sandwich (Thu 24 -> Fri 25 hol paid 1.0) AND an active late_penalty (3rd late -> paid 0.5)!
      await execAsUser(prodDb, empUserId, async () => {
        await prodDb.query(
          "SELECT public.submit_leave_request($1, DATE '2026-12-24', DATE '2026-12-24', 'full_day'::public.leave_duration_mode, NULL, 'Thu before Xmas for rollback reversal test', NULL, true)",
          [casualId],
        );
      });
      await execAsUser(prodDb, adminId, async () => {
        await prodDb.query("SELECT public.correct_attendance($1, DATE '2026-12-21', TIMESTAMPTZ '2026-12-21 10:30:00+05:30', TIMESTAMPTZ '2026-12-21 19:00:00+05:30', 'Step 3 late 1 before rollback')", [empId]);
        await prodDb.query("SELECT public.correct_attendance($1, DATE '2026-12-22', TIMESTAMPTZ '2026-12-22 10:30:00+05:30', TIMESTAMPTZ '2026-12-22 19:00:00+05:30', 'Step 3 late 2 before rollback')", [empId]);
        await prodDb.query("SELECT public.correct_attendance($1, DATE '2026-12-23', TIMESTAMPTZ '2026-12-23 10:30:00+05:30', TIMESTAMPTZ '2026-12-23 19:00:00+05:30', 'Step 3 late 3 before rollback')", [empId]);
      });

      const activeStep3Derived = await prodDb.query<{ id: string; charge_kind: string; paid_portion: string }>(
        "SELECT id, charge_kind, paid_portion::TEXT FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active' ORDER BY charge_kind",
        [empId],
      );
      expect(activeStep3Derived.rows.map((r) => [r.charge_kind, Number(r.paid_portion)])).toEqual([
        ['holiday_sandwich', 1],
        ['late_penalty', 0.5],
      ]);
      const holDerivedId = activeStep3Derived.rows[0].id;
      const lateDerivedId = activeStep3Derived.rows[1].id;

      await execAsUser(prodDb, empUserId, async () => {
        const b = await prodDb.query<{ bal: LeaveBalanceResult }>('SELECT public.get_employee_leave_balance(NULL) AS bal');
        expect(b.rows[0].bal).toMatchObject({ used: 2.5, available: 0.5 });
      });

      // Execute rewritten rollback built from backups_20261221.pre_step3_function_defs
      await prodDb.exec(
        readFileSync(resolve(process.cwd(), 'supabase/rollbacks/202612210006_step3_holiday_sandwich_and_late_penalty_rollback.sql'), 'utf8'),
      );

      // Verify both active holiday_sandwich & late_penalty rows were reversed, refunded with derived_<id>_reversal, and balance recomputed!
      const reversedRows = await prodDb.query<{ id: string; status: string; charge_kind: string }>(
        "SELECT id, status, charge_kind FROM public.derived_leave_days WHERE id IN ($1::UUID, $2::UUID) ORDER BY charge_kind",
        [holDerivedId, lateDerivedId],
      );
      expect(reversedRows.rows.map((r) => [r.charge_kind, r.status])).toEqual([
        ['holiday_sandwich', 'reversed'],
        ['late_penalty', 'reversed'],
      ]);

      const refundTxs = await prodDb.query<{ idempotency_key: string; tx_type: string; amount: string }>(
        'SELECT idempotency_key, tx_type::TEXT, amount::TEXT FROM public.leave_transactions WHERE idempotency_key IN ($1, $2)',
        [`derived_${holDerivedId}_reversal`, `derived_${lateDerivedId}_reversal`],
      );
      expect(refundTxs.rows).toHaveLength(2);
      expect(refundTxs.rows.find((t) => t.idempotency_key === `derived_${holDerivedId}_reversal`)).toMatchObject({
        tx_type: 'reversal',
        amount: '1.00',
      });
      expect(refundTxs.rows.find((t) => t.idempotency_key === `derived_${lateDerivedId}_reversal`)).toMatchObject({
        tx_type: 'reversal',
        amount: '0.50',
      });

      await execAsUser(prodDb, empUserId, async () => {
        const b = await prodDb.query<{ bal: LeaveBalanceResult }>('SELECT public.get_employee_leave_balance(NULL) AS bal');
        // Only Thu 24 requested leave (1.0d) remains used out of 3.0 -> 2.0 available!
        expect(b.rows[0].bal).toMatchObject({ used: 1.0, lopUsed: 0, available: 2.0 });
      });

      // Reset balance to 1.0 to verify 0004+0005 Requested-First behavior is restored cleanly
      await prodDb.query(
        `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, reason, idempotency_key)
         VALUES ($1, '2026-11', 'adjustment', -1.0, 'Set remaining balance to 1.0 for 0005 check', 'prod_seed_bal_minus1')`,
        [empId],
      );
      await prodDb.query('SELECT public.recompute_employee_balance($1)', [empId]);

      await execAsUser(prodDb, empUserId, async () => {
        const res = await prodDb.query<{ p: PlanPreviewResult }>(
          "SELECT public.preview_leave_policy($1, DATE '2026-12-26', DATE '2026-12-26', 'full_day'::public.leave_duration_mode, NULL, NULL, true) AS p",
          [casualId],
        );
        expect(res.rows[0].p).toMatchObject({
          requestedDays: 1,
          additionalHolidayDays: 0,
          additionalSundayDays: 1,
          totalDays: 2,
          paidDays: 1,
          lopDays: 1,
        });
        expect(res.rows[0].p.days[0]).toMatchObject({ date: '2026-12-26', paidPortion: 1, lopPortion: 0 });
        expect(res.rows[0].p.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 0, lopPortion: 1 });
      });

      // Verify zero Step 3 functions, zero Step 3 cutover columns, zero policy triggers, and exact ACLs remain
      const leftoverFns = await prodDb.query<{ cnt: string }>(
        `SELECT count(*)::TEXT AS cnt FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname IN (
           '_is_non_working_policy_day', '_compute_non_working_chain', '_sync_derived_sandwiches_for_employee',
           '_sync_late_penalties_for_employee', '_trg_attendance_policy_recompute_stmt', '_trg_leave_requests_policy_recompute_stmt'
         )`,
      );
      expect(Number(leftoverFns.rows[0].cnt)).toBe(0);

      const leftoverCols = await prodDb.query<{ cnt: string }>(
        `SELECT count(*)::TEXT AS cnt FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'leave_policy_engine_state'
           AND column_name IN ('holiday_sandwich_cutover_at', 'late_penalty_cutover_at')`,
      );
      expect(Number(leftoverCols.rows[0].cnt)).toBe(0);

      const leftoverTrgs = await prodDb.query<{ cnt: string }>(
        `SELECT count(*)::TEXT AS cnt FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         WHERE NOT t.tgisinternal AND c.relname IN ('attendance', 'leave_requests', 'holidays')
           AND t.tgname LIKE 'trg_%policy_recompute%'`,
      );
      expect(Number(leftoverTrgs.rows[0].cnt)).toBe(0);

      // Verify 3rd+ late after rollback creates zero new derived rows (no triggers restored)
      await execAsUser(prodDb, adminId, async () => {
        await prodDb.query("SELECT public.correct_attendance($1, DATE '2026-12-28', TIMESTAMPTZ '2026-12-28 10:30:00+05:30', TIMESTAMPTZ '2026-12-28 19:00:00+05:30', 'Post-rollback extra late')", [empId]);
      });
      const postRbDerived = await prodDb.query<{ cnt: string }>(
        "SELECT count(*)::TEXT AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active'",
        [empId],
      );
      expect(Number(postRbDerived.rows[0].cnt)).toBe(0);

      const aclCheck = await prodDb.query<{ proname: string; anon_ok: boolean; auth_ok: boolean }>(
        `SELECT p.proname,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_ok
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             '_lock_employee_policy_scope', '_sync_sunday_sandwiches_for_employee', '_plan_leave_and_sandwich',
             'submit_leave_request', 'cancel_leave_request', 'clock_out', 'correct_attendance', 'close_month'
           )
         ORDER BY p.proname`,
      );
      expect(aclCheck.rows).toEqual([
        { proname: '_lock_employee_policy_scope', anon_ok: false, auth_ok: false },
        { proname: '_plan_leave_and_sandwich', anon_ok: false, auth_ok: false },
        { proname: '_sync_sunday_sandwiches_for_employee', anon_ok: false, auth_ok: false },
        { proname: 'cancel_leave_request', anon_ok: false, auth_ok: true },
        { proname: 'clock_out', anon_ok: false, auth_ok: true },
        { proname: 'close_month', anon_ok: false, auth_ok: true },
        { proname: 'correct_attendance', anon_ok: false, auth_ok: true },
        { proname: 'submit_leave_request', anon_ok: false, auth_ok: true },
      ]);
    } finally {
      await prodDb.close();
    }
  }, 60_000);
});
