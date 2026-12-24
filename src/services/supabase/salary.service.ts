import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_PF_RATE_PCT,
  DEFAULT_TDS_RATE_PCT,
  monthKeyToFirstDate,
  PAY_DAYS_BASIS,
  SALARY_NOT_ENABLED_MESSAGE,
  type SalaryDeductionType,
} from '@/lib/salary';
import type { EmploymentType } from '@/types';
import { supabase } from './client';

/**
 * Salary RPC client service.
 * Security & privacy invariants:
 *  - Never accesses `employee_salaries` or `salary_settings` directly (RLS blocks direct access).
 *  - Uses only `set_my_salary`, `get_my_salary_report`, `admin_list_salaries`, and `set_salary_rates`.
 *  - Never logs salary values and never persists salary data in localStorage/sessionStorage.
 *  - Surfaces `SalaryNotEnabledError` cleanly when migration 0009 has not been applied yet.
 */

export class SalaryNotEnabledError extends Error {
  constructor(message = SALARY_NOT_ENABLED_MESSAGE) {
    super(message);
    this.name = 'SalaryNotEnabledError';
  }
}

export interface SalaryReportResponse {
  hasSalary: boolean;
  isBeforeFirstSalary: boolean;
  firstEffectiveFrom: string | null;
  effectiveFrom: string | null;
  month: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  employmentType: EmploymentType;
  deductionType: SalaryDeductionType;
  rate: number;
  salary: number | null;
  payDaysBasis: number;
  paidDays: number;
  workingDays: number;
  lopDays: number;
  dayRate: number;
  lopAmount: number;
  earned: number;
  deductionAmount: number;
  net: number;
  isEstimate: boolean;
  updatedAt: string | null;
}

export interface AdminSalaryListItem {
  id: string;
  name: string;
  code: string;
  type: EmploymentType;
  monthlyAmount: number | null;
  deductionType: SalaryDeductionType;
  rate: number;
  updatedAt: string | null;
}

export interface SalaryService {
  setMySalary(amount: number, effectiveMonth: string): Promise<{ effectiveFrom: string; updatedAt: string | null }>;
  getMySalaryReport(monthKey: string): Promise<SalaryReportResponse>;
  adminListSalaries(): Promise<AdminSalaryListItem[]>;
  setSalaryRates(tdsRatePct: number, pfRatePct: number): Promise<{ tdsRatePct: number; pfRatePct: number }>;
}

/** Detects errors caused by migration 0009 RPCs/tables not being deployed yet. */
export function isSalaryBackendMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };
  const code = typeof rec.code === 'string' ? rec.code.toUpperCase() : '';
  const status = Number(rec.statusCode ?? rec.status ?? 0);
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';

  if (code === 'PGRST202' || code === '42883' || code === '42P01') return true;
  if (msg.includes('could not find the function')) return true;
  if (
    (msg.includes('set_my_salary') ||
      msg.includes('get_my_salary_report') ||
      msg.includes('admin_list_salaries') ||
      msg.includes('set_salary_rates') ||
      msg.includes('employee_salaries') ||
      msg.includes('salary_settings')) &&
    msg.includes('does not exist')
  ) {
    return true;
  }
  if (status === 404 && (msg.includes('rpc') || msg.includes('function'))) return true;
  return false;
}

function normalizeEmploymentType(raw: unknown): EmploymentType {
  return raw === 'Permanent' ? 'Permanent' : 'Trainee';
}

function normalizeDeductionType(raw: unknown, employmentType: EmploymentType): SalaryDeductionType {
  if (raw === 'PF' || raw === 'TDS') return raw;
  return employmentType === 'Trainee' ? 'TDS' : 'PF';
}

function toSafeNum(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

export function mapSalaryReportRow(raw: Record<string, unknown>, fallbackMonth: string): SalaryReportResponse {
  const employmentType = normalizeEmploymentType(raw.employment_type);
  const deductionType = normalizeDeductionType(raw.deduction_type, employmentType);
  const defaultRate = deductionType === 'TDS' ? DEFAULT_TDS_RATE_PCT : DEFAULT_PF_RATE_PCT;
  const hasSalary = Boolean(raw.has_salary);

  return {
    hasSalary,
    isBeforeFirstSalary: Boolean(raw.is_before_first_salary),
    firstEffectiveFrom: typeof raw.first_effective_from === 'string' ? raw.first_effective_from : null,
    effectiveFrom: typeof raw.effective_from === 'string' ? raw.effective_from : null,
    month: typeof raw.month === 'string' ? raw.month : fallbackMonth,
    employeeId: typeof raw.employee_id === 'string' ? raw.employee_id : '',
    employeeCode: typeof raw.employee_code === 'string' ? raw.employee_code : '',
    employeeName: typeof raw.employee_name === 'string' ? raw.employee_name : '',
    employmentType,
    deductionType,
    rate: toSafeNum(raw.rate, defaultRate),
    salary: hasSalary && raw.salary !== null && raw.salary !== undefined ? toSafeNum(raw.salary) : null,
    payDaysBasis: Math.floor(toSafeNum(raw.pay_days_basis, PAY_DAYS_BASIS)) || PAY_DAYS_BASIS,
    paidDays: toSafeNum(
      raw.paid_days,
      Math.max(0, PAY_DAYS_BASIS - Math.min(PAY_DAYS_BASIS, toSafeNum(raw.lop_days))),
    ),
    workingDays: Math.floor(toSafeNum(raw.working_days, PAY_DAYS_BASIS)),
    lopDays: toSafeNum(raw.lop_days),
    dayRate: toSafeNum(raw.day_rate),
    lopAmount: toSafeNum(raw.lop_amount),
    earned: toSafeNum(raw.earned),
    deductionAmount: toSafeNum(raw.deduction_amount),
    net: toSafeNum(raw.net),
    isEstimate: raw.is_estimate !== false,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
  };
}

export function mapAdminSalaryRow(raw: Record<string, unknown>): AdminSalaryListItem {
  const type = normalizeEmploymentType(raw.type);
  const deductionType = normalizeDeductionType(raw.deduction_type, type);
  const defaultRate = deductionType === 'TDS' ? DEFAULT_TDS_RATE_PCT : DEFAULT_PF_RATE_PCT;
  const amountRaw = raw.monthly_amount;
  const monthlyAmount =
    amountRaw === null || amountRaw === undefined || amountRaw === '' ? null : toSafeNum(amountRaw);

  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    code: typeof raw.code === 'string' ? raw.code : '',
    type,
    monthlyAmount,
    deductionType,
    rate: toSafeNum(raw.rate, defaultRate),
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
  };
}

export function createSupabaseSalaryService(client: SupabaseClient | null): SalaryService {
  const requireClient = (): SupabaseClient => {
    if (!client) throw new SalaryNotEnabledError();
    return client;
  };

  return {
    async setMySalary(amount: number, effectiveMonth: string) {
      const sb = requireClient();
      const { data, error } = await sb.rpc('set_my_salary', {
        p_amount: amount,
        p_effective_from: monthKeyToFirstDate(effectiveMonth),
      });
      if (error) {
        if (isSalaryBackendMissingError(error)) throw new SalaryNotEnabledError();
        throw new Error(error.message || 'Could not save salary.');
      }
      const rec = (data ?? {}) as Record<string, unknown>;
      return {
        effectiveFrom:
          typeof rec.effective_from === 'string'
            ? rec.effective_from
            : monthKeyToFirstDate(effectiveMonth),
        updatedAt: typeof rec.updated_at === 'string' ? rec.updated_at : null,
      };
    },

    async getMySalaryReport(monthKey: string) {
      const sb = requireClient();
      const { data, error } = await sb.rpc('get_my_salary_report', {
        p_month: monthKeyToFirstDate(monthKey),
      });
      if (error) {
        if (isSalaryBackendMissingError(error)) throw new SalaryNotEnabledError();
        throw new Error(error.message || 'Could not load salary report.');
      }
      return mapSalaryReportRow((data ?? {}) as Record<string, unknown>, monthKey);
    },

    async adminListSalaries() {
      const sb = requireClient();
      const { data, error } = await sb.rpc('admin_list_salaries');
      if (error) {
        if (isSalaryBackendMissingError(error)) throw new SalaryNotEnabledError();
        throw new Error(error.message || 'Could not load salary list.');
      }
      const rows = Array.isArray(data) ? data : [];
      return rows.map((row) => mapAdminSalaryRow(row as Record<string, unknown>));
    },

    async setSalaryRates(tdsRatePct: number, pfRatePct: number) {
      const sb = requireClient();
      const { data, error } = await sb.rpc('set_salary_rates', {
        p_tds: tdsRatePct,
        p_pf: pfRatePct,
      });
      if (error) {
        if (isSalaryBackendMissingError(error)) throw new SalaryNotEnabledError();
        throw new Error(error.message || 'Could not update salary rates.');
      }
      const rec = (data ?? {}) as Record<string, unknown>;
      return {
        tdsRatePct: toSafeNum(rec.tds_rate_pct, tdsRatePct),
        pfRatePct: toSafeNum(rec.pf_rate_pct, pfRatePct),
      };
    },
  };
}

export const salaryService: SalaryService = createSupabaseSalaryService(supabase);
