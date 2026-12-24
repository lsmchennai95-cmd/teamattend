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
  formatDeductionInr,
  formatInr,
  formatInrDecimal,
  PAY_DAYS_BASIS,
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

describe('Salary calculation engine (fixed 30-day pay basis)', () => {
  it('uses PAY_DAYS_BASIS = 30 and matches exact required values for 25000 (TDS & PF)', () => {
    expect(PAY_DAYS_BASIS).toBe(30);

    const tds = computeSalaryBreakdown({
      salary: 25000,
      lopDays: 1,
      employmentType: 'Trainee',
    });
    expect(tds).toMatchObject({
      salary: 25000,
      deductionType: 'TDS',
      rate: 2,
      payDaysBasis: 30,
      lopDays: 1,
      paidDays: 29,
      dayRate: 833.33,
      lopAmount: 833,
      earned: 24167,
      deductionAmount: 483,
      net: 23684,
    });
    expect(formatInr(tds.net)).toBe('₹23,684');

    const pf = computeSalaryBreakdown({
      salary: 25000,
      lopDays: 1,
      employmentType: 'Permanent',
    });
    expect(pf).toMatchObject({
      salary: 25000,
      deductionType: 'PF',
      rate: 12,
      payDaysBasis: 30,
      lopDays: 1,
      paidDays: 29,
      dayRate: 833.33,
      lopAmount: 833,
      earned: 24167,
      deductionAmount: 2900,
      net: 21267,
    });
    expect(formatInr(pf.net)).toBe('₹21,267');
  });

  it('matches exact required values for 27500 (0 LOP & 1 LOP) and 25000 (2 LOP)', () => {
    const s27500Zero = computeSalaryBreakdown({
      salary: 27500,
      lopDays: 0,
      employmentType: 'Trainee',
    });
    expect(s27500Zero).toMatchObject({
      lopAmount: 0,
      earned: 27500,
      deductionAmount: 550,
      net: 26950,
      paidDays: 30,
    });

    const s27500One = computeSalaryBreakdown({
      salary: 27500,
      lopDays: 1,
      employmentType: 'Trainee',
    });
    expect(s27500One).toMatchObject({
      lopAmount: 917,
      earned: 26583,
      deductionAmount: 532,
      net: 26051,
      paidDays: 29,
    });

    const s25000Two = computeSalaryBreakdown({
      salary: 25000,
      lopDays: 2,
      employmentType: 'Trainee',
    });
    expect(s25000Two).toMatchObject({
      lopAmount: 1667,
      earned: 23333,
      deductionAmount: 467,
      net: 22866,
      paidDays: 28,
    });
  });

  it('gives full salary on a 31-day month with 0 LOP, same day rate on a 28-day month, and clamps >= 30 LOP', () => {
    const month31 = computeSalaryBreakdown({
      salary: 27500,
      workingDays: 27, // e.g. 31-day month with 4 Sundays
      lopDays: 0,
      employmentType: 'Trainee',
    });
    expect(month31.payDaysBasis).toBe(30);
    expect(month31.earned).toBe(27500);
    expect(month31.lopAmount).toBe(0);
    expect(month31.paidDays).toBe(30);

    const month28 = computeSalaryBreakdown({
      salary: 27500,
      workingDays: 24, // e.g. 28-day Feb with 4 Sundays
      lopDays: 1,
      employmentType: 'Trainee',
    });
    expect(month28.dayRate).toBe(month31.dayRate);
    expect(month28.dayRate).toBe(916.67);
    expect(month28.lopAmount).toBe(917);

    // 30 or more LOP days -> earned 0, deduction 0, net 0, paidDays 0, no negatives
    const lop30 = computeSalaryBreakdown({
      salary: 25000,
      lopDays: 30,
      employmentType: 'Permanent',
    });
    expect(lop30).toMatchObject({
      paidDays: 0,
      lopAmount: 25000,
      earned: 0,
      deductionAmount: 0,
      net: 0,
    });

    const lop40 = computeSalaryBreakdown({
      salary: 25000,
      lopDays: 40,
      employmentType: 'Permanent',
    });
    expect(lop40).toMatchObject({
      paidDays: 0,
      lopAmount: 25000,
      earned: 0,
      deductionAmount: 0,
      net: 0,
    });

    expect(roundRupeesHalfUp(0.5)).toBe(1);
    expect(roundRupeesHalfUp(2.5)).toBe(3);
    expect(roundRupeesHalfUp(-5)).toBe(0);
    expect(formatInrDecimal(1057.69)).toBe('₹1,057.69');
    expect(formatDeductionInr(0)).toBe('₹0');
    expect(formatDeductionInr(0)).not.toContain('−');
    expect(formatDeductionInr(0)).not.toContain('-');
    expect(formatDeductionInr(833)).toBe('−₹833');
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
  it('calls the 4 RPCs with 1st-of-month dates, maps pay_days_basis/paid_days, and handles missing migration cleanly', async () => {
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
            pay_days_basis: 30,
            paid_days: 29,
            working_days: 30,
            lop_days: 1,
            day_rate: 833.33,
            lop_amount: 833,
            earned: 24167,
            deduction_amount: 483,
            net: 23684,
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
    expect(rep.payDaysBasis).toBe(30);
    expect(rep.paidDays).toBe(29);
    expect(rep.net).toBe(23684);

    const list = await svc.adminListSalaries();
    expect(list).toHaveLength(1);
    expect(list[0].monthlyAmount).toBe(25000);

    await svc.setSalaryRates(2, 12);
    expect(rpc).toHaveBeenCalledWith('set_salary_rates', { p_tds: 2, p_pf: 12 });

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

describe('0009, 0010, 0011 SQL migrations & rollback static security checks', () => {
  const migSql = readFileSync(resolve(process.cwd(), 'supabase/migrations/0009_salary.sql'), 'utf8');
  const fix0010Sql = readFileSync(
    resolve(process.cwd(), 'supabase/migrations/0010_salary_admin_list_fix.sql'),
    'utf8',
  );
  const fix0011Sql = readFileSync(
    resolve(process.cwd(), 'supabase/migrations/0011_salary_fixed_30_day_rate.sql'),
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

    expect(migSql).toContain("SET lock_timeout = '5s'");
    expect(migSql).toContain("v_eff_month <= v_settings.last_closed_month");

    // 0010 admin_list_salaries fix
    expect(fix0010Sql).toContain("SELECT * INTO v_rates FROM public.salary_settings s WHERE s.id = 'active';");
    expect(fix0010Sql).toContain('REVOKE ALL ON FUNCTION public.admin_list_salaries() FROM PUBLIC, anon;');
    expect(fix0010Sql).toContain('GRANT EXECUTE ON FUNCTION public.admin_list_salaries() TO authenticated;');

    // 0011 fixed 30-day pay basis checks
    const sql0011NoComments = fix0011Sql
      .split(/\r?\n/)
      .filter((line) => !/^\s*--/.test(line))
      .join('\n');
    expect(sql0011NoComments).toContain('BEGIN;');
    expect(sql0011NoComments).toContain('COMMIT;');
    expect(sql0011NoComments).toContain('CREATE OR REPLACE FUNCTION public.get_my_salary_report(');
    expect(sql0011NoComments).toContain('STABLE');
    expect(sql0011NoComments).toContain('SECURITY DEFINER');
    expect(sql0011NoComments).toContain('SET search_path = public');
    expect(sql0011NoComments).toContain('v_pay_days_basis INT := 30;');
    expect(sql0011NoComments).not.toContain('generate_series(');
    expect(sql0011NoComments).toContain('v_day_rate := round(v_sal.monthly_amount / v_pay_days_basis, 2);');
    expect(sql0011NoComments).toContain('LEAST(v_pay_days_basis::NUMERIC, GREATEST(0, v_lop_days))');
    expect(sql0011NoComments).toContain("'pay_days_basis', v_pay_days_basis");
    expect(sql0011NoComments).toContain("'paid_days', v_paid_days");
    expect(sql0011NoComments).toContain("'working_days', v_working_days");
    expect(sql0011NoComments).toContain('UNION ALL');
    expect(sql0011NoComments).toContain('GROUP BY raw_lop.dt');
    expect(sql0011NoComments).toContain('REVOKE ALL ON FUNCTION public.get_my_salary_report(DATE) FROM PUBLIC, anon;');
    expect(sql0011NoComments).toContain('GRANT EXECUTE ON FUNCTION public.get_my_salary_report(DATE) TO authenticated;');
    expect(sql0011NoComments).not.toMatch(/RAISE\s+NOTICE/i);

    const auditInserts = [...migSql.matchAll(/INSERT INTO public\.audit_logs[\s\S]*?\);/g)].map((m) => m[0]);
    expect(auditInserts.length).toBe(2);
    expect(auditInserts[0]).not.toContain('monthly_amount');
    expect(auditInserts[0]).not.toContain('p_amount');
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

describe('Salary UI — Add sheet, 30-day tiles, Profile tile & Admin view-only list', () => {
  it('renders locked TDS/PF chip in AddSalarySheet', () => {
    const traineeHtml = renderToStaticMarkup(
      createElement(AddSalarySheet, {
        open: true,
        onClose: () => {},
        employmentType: 'Trainee',
        currentMonth: '2026-12',
        initialMonth: '2026-12',
        previewWorkingDays: 30,
        onSaved: () => {},
      }),
    );
    expect(traineeHtml).toContain('TDS · 2%');
    expect(traineeHtml).toContain('From month');
    expect(traineeHtml).toContain('Full-month preview');
    expect(traineeHtml).toContain('maxLength="7"');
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

  it('uses Pay days / Paid days / LOP days tiles and fixed 30-day note in EmployeeSalaryPage', () => {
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
    expect(empSalSrc).toContain('Pay days');
    expect(empSalSrc).toContain('Paid days');
    expect(empSalSrc).toContain('LOP days');
    expect(empSalSrc).toContain('Full month present = full salary. Sundays and holidays are paid.');
    expect(empSalSrc).toContain('formatDeductionInr(');
    expect(empSalSrc).toContain('formatInrDecimal(');
    expect(empSalSrc).toContain('salary-payslip-disabled');
  });
});
