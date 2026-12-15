import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { missingSupabaseEnv, supabaseConfigError, supabaseReady } from '@/services/supabase/client';

const schemaSql = readFileSync('supabase/migrations/202612110001_initial_schema.sql', 'utf8');
const rlsSql = readFileSync('supabase/migrations/202612110002_rls_and_helpers.sql', 'utf8');
const rpcsSql = readFileSync('supabase/migrations/202612110003_domain_rpcs.sql', 'utf8');
const seedSql = readFileSync('supabase/migrations/202612110004_seed_defaults.sql', 'utf8');
const adminRpcsSql = readFileSync('supabase/migrations/202612110005_admin_rpcs.sql', 'utf8');

const REQUIRED_TABLES = [
  'profiles',
  'user_roles',
  'registration_requests',
  'leave_types',
  'leave_policies',
  'leave_policy_versions',
  'employees',
  'employee_policy_assignments',
  'office_settings',
  'holidays',
  'attendance',
  'attendance_corrections',
  'leave_requests',
  'leave_request_days',
  'employee_leave_balances',
  'leave_transactions',
  'monthly_summaries',
  'audit_logs',
];

describe('PostgreSQL schema & SQL migrations (Phase 2 & 3)', () => {
  it('defines all normalized tables, UUID keys, constraints, and indexes', () => {
    for (const table of REQUIRED_TABLES) {
      expect(schemaSql).toMatch(new RegExp(`CREATE TABLE public\\.${table}\\b`));
    }
    expect(schemaSql).toContain("timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'");
    expect(schemaSql).toContain("chk_sunday_always_off CHECK ((schedule->'0'->>'working')::BOOLEAN = false)");
    expect(schemaSql).toContain('UNIQUE (employee_id, attendance_date)');
    expect(schemaSql).toContain('UNIQUE (employee_id, leave_date)');
    expect(schemaSql).toContain('idempotency_key TEXT UNIQUE');
  });

  it('enables RLS on every table and defines explicit SELECT/INSERT/UPDATE/DELETE policies without permissive USING (true)', () => {
    for (const table of REQUIRED_TABLES) {
      expect(rlsSql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }
    // Strip SQL line comments before asserting zero permissive USING (true) / WITH CHECK (true) policies
    const rlsNoComments = rlsSql.replace(/--.*$/gm, '');
    expect(rlsNoComments).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(rlsNoComments).not.toMatch(/WITH CHECK\s*\(\s*true\s*\)/i);

    // Direct writes on attendance, leave_requests, balances, ledger, summaries, and audit logs must be denied
    for (const guarded of ['attendance', 'leave_requests', 'leave_transactions', 'employee_leave_balances', 'monthly_summaries', 'audit_logs']) {
      expect(rlsSql).toMatch(new RegExp(`ON public\\.${guarded}[\\s\\S]*?FOR INSERT[\\s\\S]*?WITH CHECK \\(false\\)`));
      expect(rlsSql).toMatch(new RegExp(`ON public\\.${guarded}[\\s\\S]*?FOR UPDATE[\\s\\S]*?USING \\(false\\)`));
      expect(rlsSql).toMatch(new RegExp(`ON public\\.${guarded}[\\s\\S]*?FOR DELETE[\\s\\S]*?USING \\(false\\)`));
    }
  });

  it('implements server-authoritative attendance, transactional leave workflow, and month-close RPCs with search_path hardening', () => {
    const expectedFns = [
      'current_employee_id',
      'is_active_employee',
      'is_admin',
      'is_super_admin',
      'has_permission',
      'compute_attendance_metrics',
      'clock_in',
      'clock_out',
      'correct_attendance',
      'submit_leave_request',
      'review_leave_request',
      'cancel_leave_request',
      'add_leave_adjustment',
      'close_month',
    ];
    for (const fn of expectedFns) {
      const sql = fn.startsWith('is_') || fn.startsWith('has_') || fn.startsWith('current_') ? rlsSql : rpcsSql;
      expect(sql).toMatch(new RegExp(`FUNCTION public\\.${fn}\\(`));
      expect(sql).toContain('SET search_path = public');
    }

    // Leave balance safety: FOR UPDATE locks + idempotency_key ON CONFLICT DO NOTHING
    expect(rpcsSql).toContain('FOR UPDATE');
    expect(rpcsSql).toContain('ON CONFLICT (idempotency_key) DO NOTHING');
    expect(rpcsSql).toContain("v_req.id::TEXT || '_used'");
    expect(rpcsSql).toContain("v_req.id::TEXT || '_reversal'");
  });

  it('seeds Asia/Kolkata Mon-Fri 10-19, Sat 10-15, Sun off schedule and Trainee/Permanent defaults', () => {
    const jsonMatch = /'(\{[\s\S]*?\})'::JSONB/.exec(seedSql);
    expect(jsonMatch).not.toBeNull();
    const schedule = JSON.parse(jsonMatch![1]) as Record<string, { working: boolean; start: string; end: string; breakMinutes: number; graceMinutes: number }>;
    expect(schedule['0']).toMatchObject({ working: false, breakMinutes: 0, graceMinutes: 0 });
    expect(schedule['1']).toMatchObject({ working: true, start: '10:00', end: '19:00', breakMinutes: 60, graceMinutes: 15 });
    expect(schedule['6']).toMatchObject({ working: true, start: '10:00', end: '15:00', breakMinutes: 0, graceMinutes: 15 });
    expect(seedSql).toContain("'trainee-default'");
    expect(seedSql).toContain("'permanent-default'");
    expect(seedSql).toContain("''");
    expect(seedSql).not.toMatch(/false,\s*\r?\n\s*NULL\s*\r?\n\)/);
    expect(seedSql).toContain('NULL::numeric');
  });

  it('implements hardened SECURITY DEFINER admin RPCs with audit logging', () => {
    const adminFns = [
      'update_employee_profile',
      'set_employee_account_status',
      'save_leave_type',
      'save_office_settings',
      'save_holiday',
      'create_leave_policy',
      'add_leave_policy_version',
      'set_leave_policy_status',
      'assign_employee_policy',
    ];
    for (const fn of adminFns) {
      expect(adminRpcsSql).toMatch(new RegExp(`FUNCTION public\\.${fn}\\(`));
      expect(adminRpcsSql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\(.*FROM PUBLIC, anon`));
    }
    expect(adminRpcsSql).toContain('SET search_path = public');
    expect(adminRpcsSql).toContain('INSERT INTO public.audit_logs');
    expect(adminRpcsSql).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE');
    expect(adminRpcsSql).toContain("v_role IS DISTINCT FROM 'employee'");
    expect(adminRpcsSql).toContain('REVOKE ALL ON FUNCTION public.next_employee_code() FROM PUBLIC, anon, authenticated');
    expect(adminRpcsSql).toContain('GRANT EXECUTE ON FUNCTION public.next_employee_code() TO service_role');
  });

  it('enforces pre-deployment hardening across 0002 (immutable profile cols, email check) and 0003 (grants, self-approval, close_month parity)', () => {
    // Migration 0002 hardening
    expect(rlsSql).toContain('FUNCTION public.guard_profile_immutable_columns()');
    expect(rlsSql).toContain('trg_profiles_guard_immutable');
    expect(rlsSql).toContain('IF NEW.email IS DISTINCT FROM OLD.email');
    expect(rlsSql).toContain('IF NEW.legacy_firebase_uid IS DISTINCT FROM OLD.legacy_firebase_uid');
    expect(rlsSql).toContain('lower(trim(email)) = public.current_auth_email()');
    expect(rlsSql).toContain('REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon');
    expect(rlsSql).toContain('REVOKE ALL ON FUNCTION public.guard_profile_immutable_columns() FROM PUBLIC, anon, authenticated');

    // Migration 0003 hardening
    expect(rpcsSql).toContain("IF p_decision = 'approved' AND v_emp.profile_id = auth.uid()");
    expect(rpcsSql).toContain('Administrators cannot approve their own leave requests.');
    expect(rpcsSql).toContain('REVOKE ALL ON FUNCTION public.recompute_employee_balance(UUID) FROM PUBLIC, anon, authenticated');
    expect(rpcsSql).toContain('GRANT EXECUTE ON FUNCTION public.recompute_employee_balance(UUID) TO service_role');
    for (const fn of [
      'ist_now()',
      'ist_today()',
      'is_holiday_date(DATE)',
      'clock_in()',
      'clock_out()',
      'correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT)',
      'review_leave_request(UUID, TEXT, TEXT)',
      'add_leave_adjustment(UUID, TEXT, NUMERIC, TEXT)',
      'close_month(TEXT)',
    ]) {
      expect(rpcsSql).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon;`);
    }
    expect(rpcsSql).toContain('v_settings.prorate_first_month');
    expect(rpcsSql).toContain('v_ver.carry_forward_enabled');
    expect(rpcsSql).toContain('v_ver.maximum_carry_forward');
    expect(rpcsSql).toContain("_carry'");
  });

  it('sets search_path on set_updated_at() and restricts admin-provision CORS via ALLOWED_ORIGIN', () => {
    const fnCode = readFileSync('supabase/functions/admin-provision/index.ts', 'utf8');
    const sharedCode = readFileSync('supabase/functions/_shared/adminCors.ts', 'utf8');
    const configToml = readFileSync('supabase/config.toml', 'utf8');
    const seedSqlLocal = readFileSync('supabase/seed.sql', 'utf8');

    expect(schemaSql).toMatch(/CREATE OR REPLACE FUNCTION public\.set_updated_at\(\)[\s\S]*?SET search_path = public/);
    expect(sharedCode).not.toContain("'Access-Control-Allow-Origin': '*'");
    expect(sharedCode).toContain("Deno.env.get('ALLOWED_ORIGIN')");
    expect(sharedCode).toContain("Deno.env.get('SITE_URL')");
    expect(fnCode).toContain('${siteUrl}/auth/reset-password');
    expect(fnCode).toContain('password_set: false');
    expect(fnCode).toContain('Origin not allowed.');
    expect(sharedCode).toContain('Access-Control-Allow-Origin');
    expect(fnCode).toContain("req.method === 'OPTIONS'");
    expect(sharedCode).toContain('https://teamattend.pages.dev');
    expect(sharedCode).toContain('http://localhost:5173');
    expect(configToml).toContain('project_id = "teamattend-local"');
    expect(seedSqlLocal).toContain('superadmin@teamattend.local');
    expect(seedSqlLocal).toContain('trainee@teamattend.local');

    const redirects = readFileSync('public/_redirects', 'utf8');
    expect(redirects.trim()).toBe('/*  /index.html  200');
    const routerCode = readFileSync('src/app/router/AppRouter.tsx', 'utf8');
    expect(routerCode).toContain('path="/auth/login"');
    expect(routerCode).toContain('path="/auth/callback"');
    expect(routerCode).toContain('path="/auth/accept-invite"');
    expect(routerCode).toContain('path="/auth/set-password"');
    expect(routerCode).toContain('path="/auth/forgot-password"');
    expect(routerCode).toContain('path="/auth/reset-password"');
    expect(routerCode).toContain('path="/auth/error"');
    expect(routerCode).toContain('path="/reset-password"');
    expect(routerCode).toContain('path="/forgot-password"');
  });
});

describe('Supabase browser client configuration guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('reports missing VITE_SUPABASE_* keys cleanly in unconfigured environments', () => {
    expect(typeof supabaseReady).toBe('boolean');
    if (!supabaseReady) {
      expect(missingSupabaseEnv).toEqual(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']);
      expect(supabaseConfigError).toMatch(/VITE_SUPABASE_URL/);
    }
  });

  it('reads VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY when configured and initializes client cleanly', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'example-anon-key-value');
    vi.resetModules();

    const mod = await import('@/services/supabase/client');
    expect(mod.supabaseReady).toBe(true);
    expect(mod.supabaseConfigError).toBeNull();
    expect(mod.supabaseUrl).toBe('https://example.supabase.co');
    expect(mod.supabaseAnonKey).toBe('example-anon-key-value');
    expect(() => mod.requireSupabase()).not.toThrow();
  });
});
