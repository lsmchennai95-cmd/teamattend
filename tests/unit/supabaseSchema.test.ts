import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { missingSupabaseEnv, supabaseConfigError, supabaseReady } from '@/services/supabase/client';

const schemaSql = readFileSync('supabase/migrations/202612110001_initial_schema.sql', 'utf8');
const rlsSql = readFileSync('supabase/migrations/202612110002_rls_and_helpers.sql', 'utf8');
const rpcsSql = readFileSync('supabase/migrations/202612110003_domain_rpcs.sql', 'utf8');
const seedSql = readFileSync('supabase/migrations/202612110004_seed_defaults.sql', 'utf8');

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
    expect(seedSql).toContain('"0": {"working": false');
    expect(seedSql).toContain('"1": {"working": true,  "start": "10:00", "end": "19:00"');
    expect(seedSql).toContain('"6": {"working": true,  "start": "10:00", "end": "15:00"');
    expect(seedSql).toContain("'trainee-default'");
    expect(seedSql).toContain("'permanent-default'");
  });
});

describe('Supabase browser client configuration guard', () => {
  it('reports missing VITE_SUPABASE_* keys cleanly in unconfigured environments', () => {
    expect(typeof supabaseReady).toBe('boolean');
    if (!supabaseReady) {
      expect(missingSupabaseEnv).toEqual(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']);
      expect(supabaseConfigError).toMatch(/VITE_SUPABASE_URL/);
    }
  });
});
