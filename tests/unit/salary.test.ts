import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { AddSalarySheet } from '@/features/salary/components/AddSalarySheet';
import {
  computeSalaryBreakdown,
  filterAdminSalaryRows,
  formatInr,
  roundRupeesHalfUp,
  SALARY_NOT_ENABLED_MESSAGE,
  validateSalaryForm,
} from '@/lib/salary';
import {
  createSupabaseSalaryService,
  isSalaryBackendMissingError,
  SalaryNotEnabledError,
  type AdminSalaryListItem,
} from '@/services/supabase/salary.service';

describe('Salary calculation engine (pure math)', () => {
  it('matches exact required Trainee (TDS 2%) test values: 25000, 26 days, 1 LOP', () => {
    const res = computeSalaryBreakdown({
      salary: 25000,
      workingDays: 26,
      lopDays: 1,
      employmentType: 'Trainee',
    });
    expect(res).toMatchObject({
      salary: 25000,
      deductionType: 'TDS',
      rate: 2,
      workingDays: 26,
      lopDays: 1,
      paidDays: 25,
      lopAmount: 962,
      earned: 24038,
      deductionAmount: 481,
      net: 23557,
    });
    expect(formatInr(res.net)).toBe('₹23,557');
  });

  it('matches exact required Permanent (PF 12%) test values: 25000, 26 days, 1 LOP', () => {
    const res = computeSalaryBreakdown({
      salary: 25000,
      workingDays: 26,
      lopDays: 1,
      employmentType: 'Permanent',
    });
    expect(res).toMatchObject({
      salary: 25000,
      deductionType: 'PF',
      rate: 12,
      workingDays: 26,
      lopDays: 1,
      paidDays: 25,
      lopAmount: 962,
      earned: 24038,
      deductionAmount: 2885,
      net: 21153,
    });
    expect(formatInr(res.net)).toBe('₹21,153');
  });

  it('handles 0 LOP days, 2 LOP days, 27 working days, half-up rounding, and clamps net >= 0', () => {
    const zeroLop = computeSalaryBreakdown({
      salary: 25000,
      workingDays: 26,
      lopDays: 0,
      employmentType: 'Trainee',
    });
    expect(zeroLop.lopAmount).toBe(0);
    expect(zeroLop.earned).toBe(25000);
    expect(zeroLop.deductionAmount).toBe(500);
    expect(zeroLop.net).toBe(24500);

    const twoLop = computeSalaryBreakdown({
      salary: 25000,
      workingDays: 26,
      lopDays: 2,
      employmentType: 'Trainee',
    });
    // round(25000 / 26 * 2) = round(1923.0769) = 1923; earned = 23077; TDS = round(461.54) = 462; net = 22615
    expect(twoLop.lopAmount).toBe(1923);
    expect(twoLop.earned).toBe(23077);
    expect(twoLop.deductionAmount).toBe(462);
    expect(twoLop.net).toBe(22615);

    const twentySeven = computeSalaryBreakdown({
      salary: 27000,
      workingDays: 27,
      lopDays: 1,
      employmentType: 'Permanent',
    });
    expect(twentySeven.dayRate).toBe(1000);
    expect(twentySeven.lopAmount).toBe(1000);
    expect(twentySeven.earned).toBe(26000);
    expect(twentySeven.deductionAmount).toBe(3120);
    expect(twentySeven.net).toBe(22880);

    // Strict half-up rounding (not banker's rounding)
    expect(roundRupeesHalfUp(0.5)).toBe(1);
    expect(roundRupeesHalfUp(2.5)).toBe(3);
    expect(roundRupeesHalfUp(480.5)).toBe(481);
    expect(roundRupeesHalfUp(-5)).toBe(0);

    // Excessive LOP never produces negative earned or net
    const extreme = computeSalaryBreakdown({
      salary: 25000,
      workingDays: 26,
      lopDays: 40,
      employmentType: 'Permanent',
    });
    expect(extreme.lopAmount).toBe(25000);
    expect(extreme.earned).toBe(0);
    expect(extreme.deductionAmount).toBe(0);
    expect(extreme.net).toBe(0);
    expect(extreme.paidDays).toBe(0);
  });

  it('validates Add Salary form inputs cleanly', () => {
    expect(validateSalaryForm('25000', '2026-12', '2026-12')).toEqual({
      ok: true,
      amount: 25000,
      effectiveMonth: '2026-12',
      amountError: null,
      monthError: null,
    });
    expect(validateSalaryForm('', '2026-12', '2026-12').amountError).toBe('Enter your monthly salary.');
    expect(validateSalaryForm('0', '2026-12', '2026-12').amountError).toContain('greater than');
    expect(validateSalaryForm('25000.50', '2026-12', '2026-12').amountError).toContain('whole numbers');
    expect(validateSalaryForm('12345678', '2026-12', '2026-12').amountError).toContain('7 digits');
    expect(validateSalaryForm('25000', '2027-01', '2026-12').monthError).toContain('future month');
  });
});

describe('Salary RPC service & privacy invariants', () => {
  it('calls the 4 RPCs with 1st-of-month dates and handles missing migration cleanly', async () => {
    const rpc = vi.fn().mockImplementation(async (fn: string) => {
      if (fn === 'set_my_salary') {
        return { data: { effective_from: '2026-12-01', updated_at: '2026-12-24T00:00:00Z' }, error: null };
      }
      if (fn === 'get_my_salary_report') {
        return {
          data: {
            has_salary: true,
            month: '2026-12',
            employment_type: 'Trainee',
            deduction_type: 'TDS',
            rate: 2,
            salary: 25000,
            working_days: 26,
            lop_days: 1,
            day_rate: 961.54,
            lop_amount: 962,
            earned: 24038,
            deduction_amount: 481,
            net: 23557,
            is_estimate: true,
          },
          error: null,
        };
      }
      if (fn === 'admin_list_salaries') {
        return {
          data: [
            {
              id: 'e1',
              name: 'Madhan',
              code: 'TA-0015',
              type: 'Trainee',
              monthly_amount: 25000,
              deduction_type: 'TDS',
              rate: 2,
              updated_at: '2026-12-24T00:00:00Z',
            },
          ],
          error: null,
        };
      }
      return { data: { tds_rate_pct: 2, pf_rate_pct: 12 }, error: null };
    });

    const svc = createSupabaseSalaryService({ rpc } as unknown as SupabaseClient);
    await svc.setMySalary(25000, '2026-12');
    expect(rpc).toHaveBeenCalledWith('set_my_salary', { p_amount: 25000, p_effective_from: '2026-12-01' });

    const rep = await svc.getMySalaryReport('2026-12');
    expect(rpc).toHaveBeenCalledWith('get_my_salary_report', { p_month: '2026-12-01' });
    expect(rep.net).toBe(23557);

    const list = await svc.adminListSalaries();
    expect(list).toHaveLength(1);
    expect(list[0].monthlyAmount).toBe(25000);

    await svc.setSalaryRates(2, 12);
    expect(rpc).toHaveBeenCalledWith('set_salary_rates', { p_tds: 2, p_pf: 12 });

    // Missing RPC fallback
    expect(isSalaryBackendMissingError({ code: 'PGRST202', message: 'Could not find the function' })).toBe(true);
    const missingSvc = createSupabaseSalaryService({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '42883', message: 'function get_my_salary_report() does not exist' } }),
    } as unknown as SupabaseClient);
    await expect(missingSvc.getMySalaryReport('2026-12')).rejects.toThrow(
      new SalaryNotEnabledError(SALARY_NOT_ENABLED_MESSAGE),
    );
  });

  it('never uses localStorage, sessionStorage, or console logging in salary service', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/services/supabase/salary.service.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(src).not.toContain('localStorage');
    expect(src).not.toContain('sessionStorage');
    expect(src).not.toContain('console.');
  });
});

describe('0009_salary.sql migration, 0010_salary_admin_list_fix.sql & rollback static security checks', () => {
  const migSql = readFileSync(resolve(process.cwd(), 'supabase/migrations/0009_salary.sql'), 'utf8');
  const fix0010Sql = readFileSync(
    resolve(process.cwd(), 'supabase/migrations/0010_salary_admin_list_fix.sql'),
    'utf8',
  );
  const rbSql = readFileSync(resolve(process.cwd(), 'supabase/rollbacks/0009_salary_rollback.sql'), 'utf8');

  it('enables RLS, revokes direct table access, secures all 4 RPCs, and omits amount from audit_logs', () => {
    expect(migSql).toContain('CREATE TABLE IF NOT EXISTS public.employee_salaries');
    expect(migSql).toContain('CREATE TABLE IF NOT EXISTS public.salary_settings');
    expect(migSql).toContain('monthly_amount NUMERIC(12,2) NOT NULL CHECK (monthly_amount > 0 AND monthly_amount <= 10000000)');
    expect(migSql).toContain('ALTER TABLE public.employee_salaries ENABLE ROW LEVEL SECURITY;');
    expect(migSql).toContain('ALTER TABLE public.salary_settings ENABLE ROW LEVEL SECURITY;');
    expect(migSql).toContain('REVOKE ALL ON TABLE public.employee_salaries FROM PUBLIC, anon, authenticated;');
    expect(migSql).toContain('REVOKE ALL ON TABLE public.salary_settings FROM PUBLIC, anon, authenticated;');
    expect(migSql).not.toMatch(/CREATE POLICY\s+\w+\s+ON\s+public\.(employee_salaries|salary_settings)/i);

    for (const sig of [
      'set_my_salary(NUMERIC, DATE)',
      'get_my_salary_report(DATE)',
      'admin_list_salaries()',
      'set_salary_rates(NUMERIC, NUMERIC)',
    ]) {
      expect(migSql).toContain(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;`);
      expect(migSql).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO authenticated;`);
    }

    expect(migSql.match(/SECURITY DEFINER/g)?.length).toBeGreaterThanOrEqual(4);
    expect(migSql.match(/SET search_path = public/g)?.length).toBeGreaterThanOrEqual(4);
    expect(migSql).toContain("SET lock_timeout = '5s'");
    expect(migSql).toContain('public.is_admin()');
    expect(migSql).toContain('public.is_super_admin()');
    expect(migSql).toContain('profile_id = v_uid');
    expect(migSql).toContain('FOR UPDATE');

    // Server-side month checks (future + closed month with ERRCODE 22023)
    expect(migSql).toContain("date_trunc('month', v_today_ist)::DATE");
    expect(migSql).toContain("v_eff_month <= v_settings.last_closed_month");
    expect(migSql).toContain("Cannot set or update salary for a closed month");

    // No fallback to TDS/PF when employment_type is unknown
    expect(migSql).toContain('v_deduction_type := NULL;');
    expect(migSql).toContain('WHEN e.employment_type::TEXT = \'Permanent\' THEN \'PF\'\n      ELSE NULL');

    // Per-date LOP deduplication across derived_leave_days and leave_request_days
    expect(migSql).toContain('UNION ALL');
    expect(migSql).toContain('GROUP BY raw_lop.dt');
    expect(migSql).toContain('LEAST(1.00, MAX(raw_lop.lop_val))');

    // Role check is first statement in set_salary_rates (0009)
    const ratesFnBody = migSql.slice(migSql.indexOf('CREATE OR REPLACE FUNCTION public.set_salary_rates('));
    expect(ratesFnBody.indexOf('IF auth.uid() IS NULL OR NOT public.is_super_admin()')).toBeLessThan(
      ratesFnBody.indexOf('SELECT * INTO v_before'),
    );

    // 0010_salary_admin_list_fix.sql fixes ambiguous column ref `id` & explicit admin/super_admin check
    expect(fix0010Sql).toContain('CREATE OR REPLACE FUNCTION public.admin_list_salaries()');
    expect(fix0010Sql).toContain('SECURITY DEFINER');
    expect(fix0010Sql).toContain('SET search_path = public');
    expect(fix0010Sql).toContain("SELECT * INTO v_rates FROM public.salary_settings s WHERE s.id = 'active';");
    expect(fix0010Sql).not.toMatch(/FROM\s+public\.salary_settings\s+WHERE\s+id\s*=/i);
    expect(fix0010Sql).toContain("WHEN e.employment_type::TEXT = 'Permanent' THEN 'PF'\n      ELSE NULL");
    expect(fix0010Sql.indexOf('IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_super_admin())')).toBeLessThan(
      fix0010Sql.indexOf('SELECT * INTO v_rates'),
    );
    expect(fix0010Sql).toContain('REVOKE ALL ON FUNCTION public.admin_list_salaries() FROM PUBLIC, anon;');
    expect(fix0010Sql).toContain('GRANT EXECUTE ON FUNCTION public.admin_list_salaries() TO authenticated;');

    // Zero salary amounts in audit_logs, RAISE messages, or RAISE NOTICE (strip SQL comments first)
    const sqlNoComments = migSql
      .split(/\r?\n/)
      .filter((line) => !/^\s*--/.test(line))
      .join('\n');
    expect(sqlNoComments).not.toMatch(/RAISE\s+NOTICE/i);
    for (const raiseStmt of [...sqlNoComments.matchAll(/RAISE\s+EXCEPTION[\s\S]*?;/gi)].map((m) => m[0])) {
      expect(raiseStmt).not.toContain('p_amount');
      expect(raiseStmt).not.toContain('monthly_amount');
    }

    // Audit insert inside set_my_salary must NOT include monthly_amount or p_amount
    const auditInserts = [...migSql.matchAll(/INSERT INTO public\.audit_logs[\s\S]*?\);/g)].map((m) => m[0]);
    expect(auditInserts.length).toBe(2);
    expect(auditInserts[0]).not.toContain('monthly_amount');
    expect(auditInserts[0]).not.toContain('p_amount');
    expect(auditInserts[0]).toContain('effective_from');
  });

  it('rollback drops all 4 RPCs and both tables with a backup warning comment', () => {
    expect(rbSql).toMatch(/backup/i);
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.set_salary_rates(NUMERIC, NUMERIC);');
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.admin_list_salaries();');
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.get_my_salary_report(DATE);');
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.set_my_salary(NUMERIC, DATE);');
    expect(rbSql).toContain('DROP TABLE IF EXISTS public.employee_salaries;');
    expect(rbSql).toContain('DROP TABLE IF EXISTS public.salary_settings;');
  });
});

describe('Salary UI — Add sheet, empty state, Profile tile & Admin view-only list', () => {
  it('renders locked TDS/PF chip in AddSalarySheet', () => {
    const traineeHtml = renderToStaticMarkup(
      createElement(AddSalarySheet, {
        open: true,
        onClose: () => {},
        employmentType: 'Trainee',
        currentMonth: '2026-12',
        initialMonth: '2026-12',
        previewWorkingDays: 26,
        onSaved: () => {},
      }),
    );
    expect(traineeHtml).toContain('TDS · 2%');
    expect(traineeHtml).toContain('From month');
    expect(traineeHtml).toContain('Full-month preview');
    expect(traineeHtml).toContain('maxLength="7"');

    const permHtml = renderToStaticMarkup(
      createElement(AddSalarySheet, {
        open: true,
        onClose: () => {},
        employmentType: 'Permanent',
        currentMonth: '2026-12',
        initialMonth: '2026-12',
        previewWorkingDays: 26,
        onSaved: () => {},
      }),
    );
    expect(permHtml).toContain('PF · 12%');
  });

  it('filters AdminSalaryList rows cleanly and enforces view-only UI (no edit/export/copy)', () => {
    const rows: AdminSalaryListItem[] = [
      { id: '1', name: 'Madhan', code: 'TA-0015', type: 'Trainee', monthlyAmount: 25000, deductionType: 'TDS', rate: 2, updatedAt: null },
      { id: '2', name: 'Arun', code: 'TA-0008', type: 'Permanent', monthlyAmount: 40000, deductionType: 'PF', rate: 12, updatedAt: null },
      { id: '3', name: 'Priya', code: 'TA-0022', type: 'Trainee', monthlyAmount: null, deductionType: 'TDS', rate: 2, updatedAt: null },
    ];
    expect(filterAdminSalaryRows(rows, '', 'all')).toHaveLength(3);
    expect(filterAdminSalaryRows(rows, '', 'trainee').map((r) => r.code)).toEqual(['TA-0015', 'TA-0022']);
    expect(filterAdminSalaryRows(rows, '', 'employee').map((r) => r.code)).toEqual(['TA-0008']);
    expect(filterAdminSalaryRows(rows, '', 'missing').map((r) => r.code)).toEqual(['TA-0022']);
    expect(filterAdminSalaryRows(rows, 'arun', 'all').map((r) => r.code)).toEqual(['TA-0008']);

    const adminSrc = readFileSync(
      resolve(process.cwd(), 'src/features/salary/pages/AdminSalaryListPage.tsx'),
      'utf8',
    );
    expect(adminSrc).toContain('View only');
    expect(adminSrc).not.toContain('setMySalary');
    expect(adminSrc).not.toContain('setSalaryRates');
    expect(adminSrc).not.toContain('clipboard');
    expect(adminSrc).not.toContain('downloadCsv');
    expect(adminSrc).not.toContain('Edit salary');
  });

  it('replaces Profile quick tile with green NEW Salary tile and keeps Install app in Account tab', () => {
    const profileSrc = readFileSync(
      resolve(process.cwd(), 'src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
      'utf8',
    );
    expect(profileSrc).toContain('profile-action-salary');
    expect(profileSrc).toContain('Boolean(profile.employeeRecordId)');
    expect(profileSrc).toContain('ta-pf-new-badge');
    expect(profileSrc).toContain('profile-action-install');

    const empSalSrc = readFileSync(
      resolve(process.cwd(), 'src/features/salary/pages/EmployeeSalaryPage.tsx'),
      'utf8',
    );
    expect(empSalSrc).toContain('salary-empty-state');
    expect(empSalSrc).toContain('No salary for this month');
    expect(empSalSrc).toContain('salary-payslip-disabled');
    expect(empSalSrc).toContain('See day by day');
    expect(empSalSrc).toContain('Where your pay goes');
    expect(empSalSrc).toContain('How it is calculated');
    expect(empSalSrc).toContain('disabled');
  });
});
