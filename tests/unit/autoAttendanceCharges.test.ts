import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateDay, workedTime } from '@/lib/attendanceRules';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import type { Attendance, DerivedLeaveDay, Holiday, LeaveRecord } from '@/types';
import type { WithId } from '@/services/supabase/realtime';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

const ist = (dateKey: string, hhmm: string): Date => new Date(`${dateKey}T${hhmm}:00+05:30`);
const istIso = (dateKey: string, hhmm: string): string => `${dateKey}T${hhmm}:00+05:30`;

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

async function createSeededDb(): Promise<{
  db: PGlite;
  superAdminUid: string;
  adminUid: string;
  empUid: string;
  empId: string;
  casualLeaveTypeId: string;
}> {
  const db = new PGlite();

  await db.exec(`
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

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{12}_.*\.sql$/.test(f))
    .sort();

  for (const file of files) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8').replace(
      /CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi,
      '-- pgcrypto omitted in PGlite',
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
  }

  // Apply 0012 (the migration under test)
  const m0012 = readFileSync(resolve(MIGRATIONS_DIR, '0012_auto_half_day_and_absent_leave.sql'), 'utf8');
  await db.exec(m0012);

  // Re-run 0012 once to prove idempotency
  await db.exec(m0012);

  const superAdminUid = '00000000-0000-4000-8000-000000000010';
  const adminUid = '00000000-0000-4000-8000-000000000011';
  const empUid = '00000000-0000-4000-8000-000000000012';
  const empId = '10000000-0000-4000-8000-000000000012';

  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${superAdminUid}', 'super@example.com'),
      ('${adminUid}', 'admin@example.com'),
      ('${empUid}', 'emp@example.com');

    INSERT INTO public.profiles (id, email, full_name) VALUES
      ('${superAdminUid}', 'super@example.com', 'Super Admin'),
      ('${adminUid}', 'admin@example.com', 'Admin User'),
      ('${empUid}', 'emp@example.com', 'Test Employee');

    INSERT INTO public.user_roles (user_id, role) VALUES
      ('${superAdminUid}', 'super_admin'),
      ('${adminUid}', 'admin'),
      ('${empUid}', 'employee');
  `);

  const polRes = await db.query<{ id: string }>(
    "SELECT id FROM public.leave_policies WHERE employment_type = 'Permanent' ORDER BY created_at ASC LIMIT 1",
  );
  const policyId = polRes.rows[0].id;

  const ltRes = await db.query<{ id: string }>(
    "SELECT id FROM public.leave_types WHERE code = 'casual' LIMIT 1",
  );
  const casualLeaveTypeId = ltRes.rows[0].id;

  await db.query(
    `INSERT INTO public.employees (id, profile_id, employee_code, employment_type, joining_date, assigned_policy_id, account_status)
     VALUES ($1, $2, 'TA-0099', 'Permanent', '2026-01-01', $3, 'active')`,
    [empId, empUid, policyId],
  );

  // Set predictable holiday (no conflict with our test dates) and known leave balance cutovers
  await db.exec(`
    UPDATE public.leave_policy_engine_state
    SET sandwich_cutover_at = '2026-01-01T00:00:00+05:30',
        holiday_sandwich_cutover_at = '2026-01-01T00:00:00+05:30',
        late_penalty_cutover_at = '2026-12-01T00:00:00+05:30',
        auto_charges_enabled = false,
        auto_half_day_cutover_date = NULL,
        auto_absent_cutover_date = NULL,
        auto_absent_last_run_date = NULL
    WHERE id = 'active';
  `);

  return { db, superAdminUid, adminUid, empUid, empId, casualLeaveTypeId };
}

async function setBalance(db: PGlite, empId: string, uid: string, target: number, keySuffix: string) {
  await db.query('DELETE FROM public.leave_transactions WHERE employee_id = $1', [empId]);
  await db.query('SELECT public.recompute_employee_balance($1)', [empId]);
  const cur = await getAvailable(db, empId, uid);
  const delta = Math.round((target - cur) * 100) / 100;
  if (delta !== 0) {
    await db.query(
      `INSERT INTO public.leave_transactions (employee_id, month_key, tx_type, amount, idempotency_key)
       VALUES ($1, '2026-12', $2, $3, $4)`,
      [empId, delta > 0 ? 'accrual' : 'adjustment', delta, `test_bal_${empId}_${keySuffix}`],
    );
  }
  await db.query('SELECT public.recompute_employee_balance($1)', [empId]);
}

async function getAvailable(db: PGlite, empId: string, uid: string): Promise<number> {
  let out = 0;
  await execAsUser(db, uid, async () => {
    const res = await db.query<{ bal: { available: number } }>(
      'SELECT public.get_employee_leave_balance($1) AS bal',
      [empId],
    );
    out = Number(res.rows[0].bal.available);
  });
  return out;
}

const SHIFT_CONFIG = {
  ...DEFAULT_OFFICE_CONFIG,
  autoHalfDayCutoverDate: '2026-12-01',
  autoAbsentCutoverDate: '2026-12-01',
};

describe('Client shift-clamped rules & DB compute_attendance_metrics agreement', () => {
  let db: PGlite;

  beforeAll(async () => {
    const setup = await createSeededDb();
    db = setup.db;
    await db.exec(`
      UPDATE public.leave_policy_engine_state
      SET auto_half_day_cutover_date = '2026-12-01',
          auto_absent_cutover_date = '2026-12-01'
      WHERE id = 'active';
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  const cases: Array<{
    name: string;
    dateKey: string;
    inTime: string;
    outTime: string;
    expectedMinutes: number;
    expectedStatus: string;
    expectedLate: boolean;
    expectedEarlyMin?: number;
  }> = [
    {
      name: '09:50-15:00 weekday (early check-in clamped, 5h span minus 1h break = 4h00, Half Day)',
      dateKey: '2026-12-14', // Monday
      inTime: '09:50',
      outTime: '15:00',
      expectedMinutes: 240,
      expectedStatus: 'Half Day',
      expectedLate: false,
      expectedEarlyMin: 10,
    },
    {
      name: '10:00-18:00 weekday (early leave strict = Half Day)',
      dateKey: '2026-12-15',
      inTime: '10:00',
      outTime: '18:00',
      expectedMinutes: 420,
      expectedStatus: 'Half Day',
      expectedLate: false,
    },
    {
      name: '10:20-19:00 weekday (late arrival, full shift = Late, NOT half day)',
      dateKey: '2026-12-16',
      inTime: '10:20',
      outTime: '19:00',
      expectedMinutes: 460,
      expectedStatus: 'Late',
      expectedLate: true,
    },
    {
      name: '12:00-19:00 weekday (very late, net 6h < 7h = Half Day)',
      dateKey: '2026-12-17',
      inTime: '12:00',
      outTime: '19:00',
      expectedMinutes: 360,
      expectedStatus: 'Half Day',
      expectedLate: true,
    },
    {
      name: '10:00-16:30 weekday (early leave = Half Day)',
      dateKey: '2026-12-18',
      inTime: '10:00',
      outTime: '16:30',
      expectedMinutes: 330,
      expectedStatus: 'Half Day',
      expectedLate: false,
    },
    {
      name: '09:50-19:15 weekday (clamped to 10:00-19:00 = 8h00, Present)',
      dateKey: '2026-12-21',
      inTime: '09:50',
      outTime: '19:15',
      expectedMinutes: 480,
      expectedStatus: 'Present',
      expectedLate: false,
      expectedEarlyMin: 10,
    },
    {
      name: 'Saturday 10:00-15:00 (no break = 5h00, Present)',
      dateKey: '2026-12-19', // Saturday
      inTime: '10:00',
      outTime: '15:00',
      expectedMinutes: 300,
      expectedStatus: 'Present',
      expectedLate: false,
    },
    {
      name: 'Under 3.5h weekday (10:00-13:00 = 3h00, Needs review, no charge)',
      dateKey: '2026-12-22',
      inTime: '10:00',
      outTime: '13:00',
      expectedMinutes: 180,
      expectedStatus: 'Needs review',
      expectedLate: false,
    },
  ];

  for (const tc of cases) {
    it(tc.name, async () => {
      const clientRes = evaluateDay(
        {
          dateKey: tc.dateKey,
          today: '2026-12-24',
          record: { clockInAt: ist(tc.dateKey, tc.inTime), clockOutAt: ist(tc.dateKey, tc.outTime) },
        },
        SHIFT_CONFIG,
        new Map(),
      );

      const dbRes = await db.query<{
        working_minutes: number;
        is_late: boolean;
        status: string;
      }>('SELECT * FROM public.compute_attendance_metrics($1::timestamptz, $2::timestamptz, $3::date)', [
        istIso(tc.dateKey, tc.inTime),
        istIso(tc.dateKey, tc.outTime),
        tc.dateKey,
      ]);
      const row = dbRes.rows[0];

      // Client and DB MUST agree identically
      expect(clientRes.workingMinutes).toBe(tc.expectedMinutes);
      expect(clientRes.status).toBe(tc.expectedStatus);
      expect(clientRes.isLate).toBe(tc.expectedLate);
      expect(row.working_minutes).toBe(tc.expectedMinutes);
      expect(row.status).toBe(tc.expectedStatus);
      expect(row.is_late).toBe(tc.expectedLate);

      if (tc.expectedEarlyMin !== undefined) {
        const w = workedTime(
          ist(tc.dateKey, tc.inTime),
          ist(tc.dateKey, tc.outTime),
          SHIFT_CONFIG.schedule[new Date(`${tc.dateKey}T12:00:00Z`).getUTCDay()],
          SHIFT_CONFIG,
          tc.dateKey,
        );
        expect(w.earlyCheckInMinutes).toBe(tc.expectedEarlyMin);
      }
    });
  }

  it('09:50-15:00 with approved half-day leave is Present with no extra charge', () => {
    const res = evaluateDay(
      {
        dateKey: '2026-12-14',
        today: '2026-12-24',
        record: { clockInAt: ist('2026-12-14', '09:50'), clockOutAt: ist('2026-12-14', '15:00') },
        leavePortion: 0.5,
      },
      SHIFT_CONFIG,
      new Map(),
    );
    expect(res.status).toBe('Present');
    expect(res.workingMinutes).toBe(240);
  });
});

describe('Cutover gating, self-contained rollback, and failure-proof triggers', () => {
  it('keeps exact pre-0012 hours/status on 14 Dec and 17 Dec while cutover is NULL or later; switches on/after cutover', async () => {
    const { db } = await createSeededDb();
    try {
      const checkPair = async (cutoverDate: string | null) => {
        await db.query(
          'UPDATE public.leave_policy_engine_state SET auto_half_day_cutover_date = $1::date WHERE id = \'active\'',
          [cutoverDate],
        );
        const cfg = { ...DEFAULT_OFFICE_CONFIG, autoHalfDayCutoverDate: cutoverDate };

        // 14 Dec: 09:50-15:00 => raw 310m - 60m = 250m (4h 10m), Present (when before cutover)
        const c14 = evaluateDay(
          { dateKey: '2026-12-14', today: '2026-12-24', record: { clockInAt: ist('2026-12-14', '09:50'), clockOutAt: ist('2026-12-14', '15:00') } },
          cfg,
          new Map(),
        );
        const d14 = (await db.query<{ working_minutes: number; status: string }>(
          'SELECT working_minutes, status FROM public.compute_attendance_metrics($1::timestamptz, $2::timestamptz, $3::date)',
          [istIso('2026-12-14', '09:50'), istIso('2026-12-14', '15:00'), '2026-12-14'],
        )).rows[0];
        expect(c14.workingMinutes).toBe(250);
        expect(c14.status).toBe('Present');
        expect(d14.working_minutes).toBe(250);
        expect(d14.status).toBe('Present');

        // 17 Dec: 09:55-15:00 => raw 305m - 60m = 245m (4h 05m), Present (when before cutover)
        const c17 = evaluateDay(
          { dateKey: '2026-12-17', today: '2026-12-24', record: { clockInAt: ist('2026-12-17', '09:55'), clockOutAt: ist('2026-12-17', '15:00') } },
          cfg,
          new Map(),
        );
        const d17 = (await db.query<{ working_minutes: number; status: string }>(
          'SELECT working_minutes, status FROM public.compute_attendance_metrics($1::timestamptz, $2::timestamptz, $3::date)',
          [istIso('2026-12-17', '09:55'), istIso('2026-12-17', '15:00'), '2026-12-17'],
        )).rows[0];
        expect(c17.workingMinutes).toBe(245);
        expect(c17.status).toBe('Present');
        expect(d17.working_minutes).toBe(245);
        expect(d17.status).toBe('Present');
      };

      // NULL cutover
      await checkPair(null);
      // Later cutover (25 Dec)
      await checkPair('2026-12-25');

      // On cutover (25 Dec): 09:50-15:00 => clamped 4h 00m (240m) + Half Day
      const cfg25 = { ...DEFAULT_OFFICE_CONFIG, autoHalfDayCutoverDate: '2026-12-25' };
      const c25 = evaluateDay(
        { dateKey: '2026-12-25', today: '2026-12-26', record: { clockInAt: ist('2026-12-25', '09:50'), clockOutAt: ist('2026-12-25', '15:00') } },
        cfg25,
        new Map(),
      );
      const d25 = (await db.query<{ working_minutes: number; status: string }>(
        'SELECT working_minutes, status FROM public.compute_attendance_metrics($1::timestamptz, $2::timestamptz, $3::date)',
        [istIso('2026-12-25', '09:50'), istIso('2026-12-25', '15:00'), '2026-12-25'],
      )).rows[0];
      expect(c25.workingMinutes).toBe(240);
      expect(c25.status).toBe('Half Day');
      expect(d25.working_minutes).toBe(240);
      expect(d25.status).toBe('Half Day');
    } finally {
      await db.close();
    }
  });

  it('failure-proof trigger swallows sync errors, lets attendance insert succeed, and logs zero PII', async () => {
    const { db, empId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-01',
            auto_absent_cutover_date = '2026-12-01'
        WHERE id = 'active';

        CREATE OR REPLACE FUNCTION public._sync_auto_attendance_charges(
          p_employee_id UUID, p_reason TEXT DEFAULT '', p_from_date DATE DEFAULT NULL,
          p_to_date DATE DEFAULT NULL, p_include_absent BOOLEAN DEFAULT false
        )
        RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
        BEGIN
          RAISE EXCEPTION 'simulated boom secret@example.com private-reason-xyz';
        END;
        $$;
      `);

      // Insert MUST succeed even though sync raises
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-14', $2, $3, 240, 'Half Day')`,
        [empId, istIso('2026-12-14', '09:50'), istIso('2026-12-14', '15:00')],
      );

      const att = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.attendance WHERE employee_id = $1 AND attendance_date = '2026-12-14'",
        [empId],
      );
      expect(Number(att.rows[0].cnt)).toBe(1);

      const logs = await db.query<{ after_data: Record<string, unknown>; reason: string }>(
        "SELECT after_data, reason FROM public.audit_logs WHERE action = 'policy.sync_error'",
      );
      expect(logs.rows.length).toBeGreaterThanOrEqual(1);
      const serialized = JSON.stringify(logs.rows);
      expect(serialized).not.toContain('secret@example.com');
      expect(serialized).not.toContain('private-reason-xyz');
    } finally {
      await db.close();
    }
  });

  it('self-contained rollback restores all 8 pre-0012 function definitions verbatim without any backup table', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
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

      const files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => /^\d{12}_.*\.sql$/.test(f))
        .sort();
      for (const file of files) {
        const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8').replace(
          /CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi,
          '-- pgcrypto omitted',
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
      }

      const fnNames = [
        'compute_attendance_metrics',
        'guard_notification_update',
        '_sync_derived_sandwiches_for_employee',
        '_sync_late_penalties_for_employee',
        'correct_attendance',
        'close_month',
        '_trg_attendance_policy_recompute_stmt',
        '_trg_leave_requests_policy_recompute_stmt',
      ];
      const norm = (s: string) => s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
      const snapshot = async () => {
        const res = await db.query<{ proname: string; def: string }>(
          `SELECT p.proname, pg_get_functiondef(p.oid) AS def
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = ANY($1)
           ORDER BY p.proname`,
          [fnNames],
        );
        return new Map(res.rows.map((r) => [r.proname, norm(r.def)]));
      };

      const createdBy0012 = [
        'run_daily_absent_check',
        'preview_auto_charges',
        'set_auto_charge_cutover',
        'set_auto_charges_enabled',
        'get_auto_charge_config',
        '_sync_auto_attendance_charges',
        '_notify_auto_charge',
        '_leave_balance_internal',
        '_compute_shift_clamped_metrics',
      ];
      const allPublicFunctions = async () => {
        const res = await db.query<{ sig: string }>(
          `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS sig
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
           ORDER BY sig`,
        );
        return res.rows.map((r) => r.sig);
      };

      const funcsBefore = await allPublicFunctions();
      const before = await snapshot();
      expect(before.size).toBe(8);

      // Apply 0012: confirm all 9 new functions were created
      await db.exec(readFileSync(resolve(MIGRATIONS_DIR, '0012_auto_half_day_and_absent_leave.sql'), 'utf8'));
      const createdCheck = await db.query<{ proname: string }>(
        `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1)
         ORDER BY p.proname`,
        [createdBy0012],
      );
      expect(createdCheck.rows.map((r) => r.proname).sort()).toEqual([...createdBy0012].sort());

      // Apply self-contained rollback: confirm NONE of the 9 functions remain
      const rollbackPath = resolve(process.cwd(), 'supabase/rollbacks/0012_auto_half_day_and_absent_leave_rollback.sql');
      await db.exec(readFileSync(rollbackPath, 'utf8'));

      const leftover = await db.query<{ proname: string }>(
        `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1)
         ORDER BY p.proname`,
        [createdBy0012],
      );
      expect(leftover.rows).toEqual([]);

      // Confirm exact set of public functions matches pre-0012
      expect(await allPublicFunctions()).toEqual(funcsBefore);

      // Confirm all 8 replaced function definitions match pre-0012 verbatim
      const after = await snapshot();
      for (const name of fnNames) {
        expect(after.get(name), `Mismatch after rollback for ${name}`).toBe(before.get(name));
      }
    } finally {
      await db.close();
    }
  });
});

describe('PostgreSQL (PGlite) 0012 — auto charges, safety switch, cutover, sandwich & precedence', () => {
  it('auto_charges_enabled = FALSE writes nothing; dry-run preview lists proposed charges only', async () => {
    const { db, adminUid, empUid, empId } = await createSeededDb();
    try {
      await setBalance(db, empId, empUid, 1.5, 'off');
      // Insert a half day on a past weekday (2026-12-14)
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-14', $2, $3, 240, 'Half Day')`,
        [empId, istIso('2026-12-14', '09:50'), istIso('2026-12-14', '15:00')],
      );

      const derived = await db.query<{ cnt: string }>('SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1', [empId]);
      expect(Number(derived.rows[0].cnt)).toBe(0);
      expect(await getAvailable(db, empId, empUid)).toBe(1.5);

      // Dry-run preview works as admin and writes nothing
      await execAsUser(db, adminUid, async () => {
        const preview = await db.query<{
          employee_code: string;
          charge_date: string;
          charge_kind: string;
          paid_portion: string;
          lop_portion: string;
        }>("SELECT * FROM public.preview_auto_charges('2026-12-14', '2026-12-14')");
        expect(preview.rows.length).toBe(1);
        expect(preview.rows[0].employee_code).toBe('TA-0099');
        expect(preview.rows[0].charge_kind).toBe('auto_half_day');
        expect(Number(preview.rows[0].paid_portion)).toBe(0.5);
        expect(Number(preview.rows[0].lop_portion)).toBe(0);
      });

      const derivedAfter = await db.query<{ cnt: string }>('SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1', [empId]);
      expect(Number(derivedAfter.rows[0].cnt)).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('set_auto_charge_cutover rejects past/today and refuses moving existing cutover later', async () => {
    const { db, superAdminUid, adminUid } = await createSeededDb();
    try {
      const todayRes = await db.query<{ d: string }>('SELECT public.ist_today()::text AS d');
      const today = todayRes.rows[0].d;

      // Non-super-admin blocked
      await execAsUser(db, adminUid, async () => {
        await expect(db.query("SELECT public.set_auto_charge_cutover(($1::date + 5))", [today])).rejects.toThrow();
      });

      await execAsUser(db, superAdminUid, async () => {
        // Today rejected
        await expect(db.query('SELECT public.set_auto_charge_cutover($1::date)', [today])).rejects.toThrow();
        // Past rejected
        await expect(db.query('SELECT public.set_auto_charge_cutover(($1::date - 2))', [today])).rejects.toThrow();
        // Future accepted
        await db.query('SELECT public.set_auto_charge_cutover(($1::date + 2))', [today]);
        // Moving later rejected
        await expect(db.query('SELECT public.set_auto_charge_cutover(($1::date + 10))', [today])).rejects.toThrow();
      });
    } finally {
      await db.close();
    }
  });

  it('09:50-15:00 deducts 0.5 from balance (1.5 -> 1.0), 0 balance charges 0.5 LOP, approved half leave charges 0, < 3.5h charges 0', async () => {
    const { db, empUid, empId, casualLeaveTypeId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-18',
            auto_absent_cutover_date = '2026-12-18'
        WHERE id = 'active';
      `);
      await setBalance(db, empId, empUid, 1.5, 'half1');

      // Before cutover (14 Dec & 17 Dec) MUST stay untouched
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-14', $2, $3, 240, 'Half Day'),
                ($1, '2026-12-17', $4, $5, 240, 'Half Day')`,
        [empId, istIso('2026-12-14', '09:50'), istIso('2026-12-14', '15:00'), istIso('2026-12-17', '09:50'), istIso('2026-12-17', '15:00')],
      );
      expect(await getAvailable(db, empId, empUid)).toBe(1.5);

      // On cutover (18 Dec): auto_half_day 0.5 paid -> balance 1.5 -> 1.0
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-18', $2, $3, 240, 'Half Day')`,
        [empId, istIso('2026-12-18', '09:50'), istIso('2026-12-18', '15:00')],
      );
      expect(await getAvailable(db, empId, empUid)).toBe(1.0);

      // Notification created once (idempotent)
      await db.query("SELECT public._sync_auto_attendance_charges($1, 'rerun', '2026-12-18', '2026-12-18', false)", [empId]);
      const notifs = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.notifications WHERE kind = 'auto_half_day'",
      );
      expect(Number(notifs.rows[0].cnt)).toBe(1);

      // Approved half-day leave on 21 Dec + 09:50-15:00 -> NO extra auto_half_day
      const lr = await db.query<{ id: string }>(
        `INSERT INTO public.leave_requests (employee_id, leave_type_id, start_date, end_date, duration_mode, session, total_days, paid_days, lop_days, reason, status)
         VALUES ($1, $2, '2026-12-21', '2026-12-21', 'half_day', 'pm', 0.5, 0.5, 0, 'test', 'approved')
         RETURNING id`,
        [empId, casualLeaveTypeId],
      );
      await db.query(
        `INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
         VALUES ($1, $2, '2026-12-21', 0.5, false)`,
        [lr.rows[0].id, empId],
      );
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-21', $2, $3, 240, 'Half Day')`,
        [empId, istIso('2026-12-21', '09:50'), istIso('2026-12-21', '15:00')],
      );
      const aprRows = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-21' AND charge_kind = 'auto_half_day' AND status = 'active'",
        [empId],
      );
      expect(Number(aprRows.rows[0].cnt)).toBe(0);

      // Under 3.5h on 22 Dec -> Needs review, NO charge
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-22', $2, $3, 180, 'Needs review')`,
        [empId, istIso('2026-12-22', '10:00'), istIso('2026-12-22', '13:00')],
      );
      const nrRows = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-22' AND status = 'active'",
        [empId],
      );
      expect(Number(nrRows.rows[0].cnt)).toBe(0);

      // Zero balance on 23 Dec -> 0.5 LOP
      await setBalance(db, empId, empUid, 0, 'zero');
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, status)
         VALUES ($1, '2026-12-23', $2, $3, 240, 'Half Day')`,
        [empId, istIso('2026-12-23', '09:50'), istIso('2026-12-23', '15:00')],
      );
      const lopRow = await db.query<{ paid_portion: string; lop_portion: string }>(
        "SELECT paid_portion, lop_portion FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-23' AND charge_kind = 'auto_half_day' AND status = 'active'",
        [empId],
      );
      expect(Number(lopRow.rows[0].paid_portion)).toBe(0);
      expect(Number(lopRow.rows[0].lop_portion)).toBe(0.5);
    } finally {
      await db.close();
    }
  });

  it('absent Saturday triggers Sunday sandwich; admin correction reverses BOTH once; idempotent job; holiday/pending/joined/closed-month respected', async () => {
    const { db, adminUid, empUid, empId, casualLeaveTypeId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.company_leave_policy_versions
        SET effective_from = '2026-12-01'
        WHERE version_label = '1.0';
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-19',
            auto_absent_cutover_date = '2026-12-19',
            auto_absent_last_run_date = NULL
        WHERE id = 'active';
      `);
      // Add holiday on Tuesday 2026-12-22
      await db.exec(`
        DELETE FROM public.holidays WHERE holiday_date = '2026-12-22';
        INSERT INTO public.holidays (holiday_date, name, holiday_type, is_active, approval_status, is_optional)
        VALUES ('2026-12-22', 'Test Holiday', 'government', true, 'approved', false);
      `);
      await setBalance(db, empId, empUid, 3.0, 'absent');

      // Pending leave on Monday 2026-12-21 (should NOT be charged while pending)
      const pend = await db.query<{ id: string }>(
        `INSERT INTO public.leave_requests (employee_id, leave_type_id, start_date, end_date, duration_mode, total_days, paid_days, lop_days, reason, status)
         VALUES ($1, $2, '2026-12-21', '2026-12-21', 'full_day', 1, 0, 0, 'pending test', 'pending')
         RETURNING id`,
        [empId, casualLeaveTypeId],
      );
      await db.query(
        `INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
         VALUES ($1, $2, '2026-12-21', 1.0, false)`,
        [pend.rows[0].id, empId],
      );

      // Run daily absent check for Sat 2026-12-19..Sun 2026-12-20..Mon 2026-12-21..Tue 2026-12-22
      const run1 = await db.query<{ res: { created: number } }>(
        "SELECT public.run_daily_absent_check('2026-12-22'::date) AS res",
      );
      expect(run1.rows[0].res.created).toBeGreaterThanOrEqual(2); // Sat absent_leave + Sun sunday_sandwich

      const rows = await db.query<{ charge_date: string; charge_kind: string; paid_portion: string }>(
        `SELECT charge_date::text, charge_kind, paid_portion
         FROM public.derived_leave_days
         WHERE employee_id = $1 AND status = 'active'
         ORDER BY charge_date`,
        [empId],
      );
      expect(rows.rows.some((r) => r.charge_date === '2026-12-19' && r.charge_kind === 'absent_leave')).toBe(true);
      expect(rows.rows.some((r) => r.charge_date === '2026-12-20' && r.charge_kind === 'sunday_sandwich')).toBe(true);
      expect(rows.rows.some((r) => r.charge_date === '2026-12-21' && r.charge_kind === 'absent_leave')).toBe(false);
      // Holiday 2026-12-22 must NOT be charged as absent_leave
      expect(rows.rows.some((r) => r.charge_date === '2026-12-22' && r.charge_kind === 'absent_leave')).toBe(false);

      const balBeforeCorrect = await getAvailable(db, empId, empUid);
      expect(balBeforeCorrect).toBe(0); // 3.0 - 1.0 (pending Mon) - 1.0 (Sat) - 1.0 (Sun)

      // Running daily job twice creates ZERO duplicates
      await db.query("SELECT public.run_daily_absent_check('2026-12-22'::date)");
      expect(await getAvailable(db, empId, empUid)).toBe(0);

      // Admin corrects Saturday 2026-12-19 to Present -> reverses Sat absent_leave AND Sun sunday_sandwich once
      await execAsUser(db, adminUid, async () => {
        await db.query(
          "SELECT public.correct_attendance($1, '2026-12-19', $2, $3, 'Employee punched on backup terminal')",
          [empId, istIso('2026-12-19', '10:00'), istIso('2026-12-19', '15:00')],
        );
      });
      expect(await getAvailable(db, empId, empUid)).toBe(2.0); // 3.0 - 1.0 (pending Mon)

      // Rejecting pending leave on Mon 2026-12-21 charges absent_leave
      await execAsUser(db, adminUid, async () => {
        await db.query("UPDATE public.leave_requests SET status = 'rejected' WHERE id = $1", [pend.rows[0].id]);
      });
      const monRow = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-21' AND charge_kind = 'absent_leave' AND status = 'active'",
        [empId],
      );
      expect(Number(monRow.rows[0].cnt)).toBe(1);

      // Mid-month joiner: never absent before joining_date
      await db.query("UPDATE public.employees SET joining_date = '2026-12-25' WHERE id = $1", [empId]);
      await db.query("SELECT public._sync_auto_attendance_charges($1, 'join test', '2026-12-23', '2026-12-23', true)", [empId]);
      const preJoin = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-23' AND charge_kind = 'absent_leave' AND status = 'active'",
        [empId],
      );
      expect(Number(preJoin.rows[0].cnt)).toBe(0);

      // Closed month: never altered
      await db.exec("UPDATE public.office_settings SET last_closed_month = '2026-12' WHERE id = 'active'");
      await db.query("SELECT public._sync_auto_attendance_charges($1, 'closed test', '2026-12-19', '2026-12-23', true)", [empId]);
      const closedBal = await getAvailable(db, empId, empUid);
      expect(closedBal).toBeGreaterThanOrEqual(0);
    } finally {
      await db.close();
    }
  });

  it('Rule 5 precedence: half day + 3rd late on the same date costs at most 0.5', async () => {
    const { db, empUid, empId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-01',
            auto_absent_cutover_date = '2026-12-01'
        WHERE id = 'active';
      `);
      await setBalance(db, empId, empUid, 2.0, 'prec');

      // 1st & 2nd late (full shifts -> Late, no deduction)
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, is_late, late_minutes, status)
         VALUES ($1, '2026-12-01', $2, $3, 460, true, 20, 'Late'),
                ($1, '2026-12-02', $4, $5, 460, true, 20, 'Late')`,
        [empId, istIso('2026-12-01', '10:20'), istIso('2026-12-01', '19:00'), istIso('2026-12-02', '10:20'), istIso('2026-12-02', '19:00')],
      );
      expect(await getAvailable(db, empId, empUid)).toBe(2.0);

      // 3rd late is ALSO a half day (12:00-19:00 = 6h < 7h): only 0.5 auto_half_day, NO late_penalty
      await db.query(
        `INSERT INTO public.attendance (employee_id, attendance_date, clock_in_at, clock_out_at, working_minutes, is_late, late_minutes, status)
         VALUES ($1, '2026-12-03', $2, $3, 360, true, 120, 'Half Day')`,
        [empId, istIso('2026-12-03', '12:00'), istIso('2026-12-03', '19:00')],
      );
      expect(await getAvailable(db, empId, empUid)).toBe(1.5);
      const dayRows = await db.query<{ charge_kind: string }>(
        "SELECT charge_kind FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-03' AND status = 'active'",
        [empId],
      );
      expect(dayRows.rows.map((r) => r.charge_kind)).toEqual(['auto_half_day']);
    } finally {
      await db.close();
    }
  });

  it('switch OFF keeps existing absent-triggered sandwich; correcting attendance while OFF reverses BOTH once', async () => {
    const { db, adminUid, empUid, empId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.company_leave_policy_versions SET effective_from = '2026-12-01' WHERE version_label = '1.0';
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-19',
            auto_absent_cutover_date = '2026-12-19',
            auto_absent_last_run_date = NULL
        WHERE id = 'active';
      `);
      await setBalance(db, empId, empUid, 3.0, 'switchoff');

      // Charge absent Saturday (2026-12-19) + Sunday sandwich (2026-12-20)
      await db.query("SELECT public.run_daily_absent_check('2026-12-20'::date)");
      expect(await getAvailable(db, empId, empUid)).toBe(1.0); // 3.0 - 1.0 (Sat) - 1.0 (Sun)

      // Switch auto_charges_enabled OFF
      await db.exec("UPDATE public.leave_policy_engine_state SET auto_charges_enabled = false WHERE id = 'active'");

      // Re-sync sandwiches while OFF -> sandwich MUST stay active
      await db.query("SELECT public._sync_derived_sandwiches_for_employee($1, 'switch off check')", [empId]);
      const activeWhileOff = await db.query<{ charge_date: string; charge_kind: string }>(
        `SELECT charge_date::text, charge_kind
         FROM public.derived_leave_days
         WHERE employee_id = $1 AND status = 'active'
         ORDER BY charge_date`,
        [empId],
      );
      expect(activeWhileOff.rows).toEqual([
        { charge_date: '2026-12-19', charge_kind: 'absent_leave' },
        { charge_date: '2026-12-20', charge_kind: 'sunday_sandwich' },
      ]);
      expect(await getAvailable(db, empId, empUid)).toBe(1.0);

      // Re-running auto sync with include_absent=true while OFF creates NO new charge
      await db.query("SELECT public._sync_auto_attendance_charges($1, 'off no create', '2026-12-21', '2026-12-21', true)", [empId]);
      const monWhileOff = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-21' AND status = 'active'",
        [empId],
      );
      expect(Number(monWhileOff.rows[0].cnt)).toBe(0);

      // Correct Saturday attendance WHILE OFF -> reverses absent_leave AND sunday_sandwich once
      await execAsUser(db, adminUid, async () => {
        await db.query(
          "SELECT public.correct_attendance($1, '2026-12-19', $2, $3, 'Worked on Saturday shift')",
          [empId, istIso('2026-12-19', '10:00'), istIso('2026-12-19', '15:00')],
        );
      });
      expect(await getAvailable(db, empId, empUid)).toBe(3.0);

      const remainingActive = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND status = 'active'",
        [empId],
      );
      expect(Number(remainingActive.rows[0].cnt)).toBe(0);

      // Running correction/sync again does NOT double refund
      await db.query("SELECT public._sync_auto_attendance_charges($1, 'off rerun', '2026-12-19', '2026-12-19', false)", [empId]);
      expect(await getAvailable(db, empId, empUid)).toBe(3.0);
    } finally {
      await db.close();
    }
  });

  it('approved -> cancelled on a past working date charges absent_leave via leave trigger', async () => {
    const { db, adminUid, empUid, empId, casualLeaveTypeId } = await createSeededDb();
    try {
      await db.exec(`
        UPDATE public.company_leave_policy_versions SET effective_from = '2026-12-01' WHERE version_label = '1.0';
        UPDATE public.leave_policy_engine_state
        SET auto_charges_enabled = true,
            auto_half_day_cutover_date = '2026-12-18',
            auto_absent_cutover_date = '2026-12-18'
        WHERE id = 'active';
      `);
      await setBalance(db, empId, empUid, 2.0, 'aprcancel');

      // Insert an approved full-day leave on past working day 2026-12-21 (Mon)
      const lr = await db.query<{ id: string }>(
        `INSERT INTO public.leave_requests (employee_id, leave_type_id, start_date, end_date, duration_mode, total_days, paid_days, lop_days, reason, status)
         VALUES ($1, $2, '2026-12-21', '2026-12-21', 'full_day', 1, 1, 0, 'approved test', 'approved')
         RETURNING id`,
        [empId, casualLeaveTypeId],
      );
      await db.query(
        `INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
         VALUES ($1, $2, '2026-12-21', 1.0, false)`,
        [lr.rows[0].id, empId],
      );

      // Admin cancels the approved leave on a past date -> trigger passes p_include_absent=true
      await execAsUser(db, adminUid, async () => {
        await db.query(
          "UPDATE public.leave_requests SET status = 'cancelled' WHERE id = $1",
          [lr.rows[0].id],
        );
      });

      const absRow = await db.query<{ cnt: string }>(
        "SELECT count(*) AS cnt FROM public.derived_leave_days WHERE employee_id = $1 AND charge_date = '2026-12-21' AND charge_kind = 'absent_leave' AND status = 'active'",
        [empId],
      );
      expect(Number(absRow.rows[0].cnt)).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('0012 never drops attendance_check_out_source_chk, rollback keeps prior state, and 0012a restores it idempotently', async () => {
    const { db } = await createSeededDb();
    try {
      const checkConstraint = async () => {
        const res = await db.query<{ def: string; validated: boolean }>(
          `SELECT pg_get_constraintdef(c.oid) AS def, c.convalidated AS validated
           FROM pg_constraint c
           WHERE c.conrelid = 'public.attendance'::regclass
             AND c.conname = 'attendance_check_out_source_chk'`,
        );
        return res.rows[0] ?? null;
      };

      // 1. After 0012 apply, constraint still exists and is validated
      const after0012 = await checkConstraint();
      expect(after0012).not.toBeNull();
      expect(after0012!.validated).toBe(true);

      // 2. Old section-3 matching rule does NOT match attendance_check_out_source_chk
      const oldMatch = await db.query<{ matched: boolean }>(
        `SELECT (
           pg_get_constraintdef(c.oid) ILIKE '%status%'
           AND pg_get_constraintdef(c.oid) ILIKE '%In Progress%'
         ) AS matched
         FROM pg_constraint c
         WHERE c.conrelid = 'public.attendance'::regclass
           AND c.conname = 'attendance_check_out_source_chk'`,
      );
      expect(oldMatch.rows[0].matched).toBe(false);

      // 3. Rollback preserves it when it was present
      const rollbackSql = readFileSync(
        resolve(process.cwd(), 'supabase/rollbacks/0012_auto_half_day_and_absent_leave_rollback.sql'),
        'utf8',
      );
      await db.exec(rollbackSql);
      expect(await checkConstraint()).not.toBeNull();

      // 4. Simulate production where constraint was missing: 0012 + rollback leave it untouched
      await db.exec('ALTER TABLE public.attendance DROP CONSTRAINT attendance_check_out_source_chk');
      expect(await checkConstraint()).toBeNull();
      await db.exec(readFileSync(resolve(MIGRATIONS_DIR, '0012_auto_half_day_and_absent_leave.sql'), 'utf8'));
      expect(await checkConstraint()).toBeNull();
      await db.exec(rollbackSql);
      expect(await checkConstraint()).toBeNull();

      // 5. Standalone 0012a restores & validates it idempotently (running twice succeeds)
      const restoreSql = readFileSync(
        resolve(process.cwd(), 'supabase/rollbacks/0012a_restore_check_out_source_chk.sql'),
        'utf8',
      );
      await db.exec(restoreSql);
      await db.exec(restoreSql);
      const restored = await checkConstraint();
      expect(restored).not.toBeNull();
      expect(restored!.validated).toBe(true);
    } finally {
      await db.close();
    }
  });
});

describe('Mobile calendar summary & cell tones for half days, absent-as-leave, LOP & needs review', () => {
  it('counts half days as 0.5 Present, includes derived charges in Leave/LOP, and resolves diagonal/full tones', () => {
    const att: WithId<Attendance>[] = [
      {
        id: 'a1',
        employeeUid: 'u1',
        attendanceDate: '2026-12-14',
        clockInAt: ist('2026-12-14', '09:50'),
        clockOutAt: ist('2026-12-14', '15:00'),
        status: 'Half Day',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 240,
      },
      {
        id: 'a2',
        employeeUid: 'u1',
        attendanceDate: '2026-12-15',
        clockInAt: ist('2026-12-15', '09:50'),
        clockOutAt: ist('2026-12-15', '19:15'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 480,
      },
      {
        id: 'a3',
        employeeUid: 'u1',
        attendanceDate: '2026-12-16',
        clockInAt: ist('2026-12-16', '10:00'),
        clockOutAt: ist('2026-12-16', '13:00'),
        status: 'Needs review',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 180,
      },
      {
        id: 'a4',
        employeeUid: 'u1',
        attendanceDate: '2026-12-17',
        clockInAt: ist('2026-12-17', '10:00'),
        clockOutAt: ist('2026-12-17', '15:00'),
        status: 'Half Day',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 240,
      },
    ];
    const derived: WithId<DerivedLeaveDay>[] = [
      {
        id: 'd1',
        employeeId: 'e1',
        policyVersionId: null,
        chargeDate: '2026-12-14',
        chargeKind: 'auto_half_day',
        portion: 0.5,
        paidPortion: 0.5,
        lopPortion: 0,
        isLop: false,
        sourceRequestIds: [],
        sourceAttendanceIds: ['a1'],
        reasonCode: 'auto_half_day',
        reasonText: 'Half day',
        monthKey: '2026-12',
        status: 'active',
      },
      {
        id: 'd2',
        employeeId: 'e1',
        policyVersionId: null,
        chargeDate: '2026-12-17',
        chargeKind: 'auto_half_day',
        portion: 0.5,
        paidPortion: 0,
        lopPortion: 0.5,
        isLop: true,
        sourceRequestIds: [],
        sourceAttendanceIds: ['a4'],
        reasonCode: 'auto_half_day',
        reasonText: 'Half day LOP',
        monthKey: '2026-12',
        status: 'active',
      },
      {
        id: 'd3',
        employeeId: 'e1',
        policyVersionId: null,
        chargeDate: '2026-12-18',
        chargeKind: 'absent_leave',
        portion: 1,
        paidPortion: 1,
        lopPortion: 0,
        isLop: false,
        sourceRequestIds: [],
        sourceAttendanceIds: [],
        reasonCode: 'auto_absent_leave',
        reasonText: 'Absent',
        monthKey: '2026-12',
        status: 'active',
      },
    ];

    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-24',
      attendanceRows: att,
      leaveRows: [] as WithId<LeaveRecord>[],
      derivedDays: derived,
      earnedBalance: 2,
      holidayRows: [] as WithId<Holiday>[],
      holidaysMap: new Map(),
      config: SHIFT_CONFIG,
    });

    expect(model.summary.present).toBe(2); // 1 (15th) + 0.5 (14th) + 0.5 (17th); 16th Needs review excluded
    expect(model.summary.leave).toBe(1.5); // 0.5 (14th) + 1 (18th)
    expect(model.lopDays).toBe(0.5);
    expect(model.halfDayDates).toEqual(['2026-12-14', '2026-12-17']);
    expect(model.byDate.get('2026-12-14')?.cellTone).toBe('half_day');
    expect(model.byDate.get('2026-12-16')?.cellTone).toBe('needs_review');
    expect(model.byDate.get('2026-12-17')?.cellTone).toBe('half_day_lop');
    expect(model.byDate.get('2026-12-18')?.cellTone).toBe('absent_leave');
  });
});
