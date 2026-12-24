import { evaluateMonth, summarizeDays, type AttendanceFacts, type HolidayMap } from '@/lib/attendanceRules';
import { monthlyAccrual, openMonths, planMonthClose, type LedgerEntry, type MonthClosePlan } from '@/lib/ledger';
import { computeTraineeLeaveCredit, isTraineePolicy } from '@/lib/traineeLeave';
import {
  assertEmployeeStartDateAllowed,
  assertOpenMonth,
  LeaveRuleError,
  planLeave,
  validateCancelReason,
  validateLeaveReason,
  type LeavePlan,
} from '@/lib/leaveRules';
import { attendanceFacts, normalizeLeaveRecord, policyAssignments } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { resolvePolicy } from '@/lib/policies';
import { addDays, addMonths, isMonthKey, istMonthKey, monthFirst, monthLast, monthOfKey } from '@/lib/time';
import { officeToday } from '@/utils/date';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type {
  Attendance,
  DerivedChargeKind,
  DerivedLeaveDay,
  EmployeeLeaveBalanceRpcResult,
  LeavePolicyPreview,
  LeaveRecord,
  LeaveRequestDayDetail,
  LeaveRequestStatus,
  LeaveType,
  LeaveTypeOption,
  LedgerTransaction,
  MonthlySummary,
} from '@/types';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { requireSupabase } from './client';
import { fetchAllEmployees, resolveEmployeeDbId } from './employees.service';
import { loadAllPolicies } from './leave-policy.service';
import { fetchActiveSettings } from './office-settings.service';
import { notifyTablesChanged, subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

type Rows = WithId<LeaveRecord>[];
type OnError = (error: Error) => void;

interface LeaveTypeDbRow {
  id: string;
  code: string;
  name: string;
  description: string;
  counts_toward_balance: boolean;
  allow_half_day: boolean;
  is_active: boolean;
}

interface LeaveRequestDbRow {
  id: string;
  employee_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  duration_mode: 'full_day' | 'half_day' | 'multiple_days';
  session: 'am' | 'pm' | null;
  total_days: number;
  paid_days?: number | null;
  lop_days?: number | null;
  reason: string;
  status: LeaveRequestStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  employee: { profile_id: string } | null;
  leave_type: { id: string; code: string; name: string } | null;
  days?: Array<{ leave_date: string; portion?: number; is_lop?: boolean }>;
}

const LEAVE_SELECT = `
  id, employee_id, leave_type_id, start_date, end_date, duration_mode, session,
  total_days, paid_days, lop_days, reason, status, reviewed_by, reviewed_at, review_note,
  cancel_reason, cancelled_at, cancelled_by, created_by, created_at, updated_at,
  employee:employees!leave_requests_employee_id_fkey(profile_id),
  leave_type:leave_types!leave_requests_leave_type_id_fkey(id, code, name),
  days:leave_request_days(leave_date, portion, is_lop)
`;

const fromDurationMode = (mode: LeaveRequestDbRow['duration_mode']): LeaveType => {
  if (mode === 'half_day') return 'Half Day';
  if (mode === 'multiple_days') return 'Multiple Days';
  return 'Full Day';
};

const toDurationMode = (t: LeaveType): LeaveRequestDbRow['duration_mode'] => {
  if (t === 'Half Day') return 'half_day';
  if (t === 'Multiple Days') return 'multiple_days';
  return 'full_day';
};

function mapLeaveRow(r: LeaveRequestDbRow): WithId<LeaveRecord> {
  const defaultPortion = r.duration_mode === 'half_day' ? 0.5 : 1;
  const dayDetails: LeaveRequestDayDetail[] = (r.days ?? [])
    .map((d) => ({
      date: d.leave_date,
      portion: typeof d.portion === 'number' ? Number(d.portion) : defaultPortion,
      isLop: Boolean(d.is_lop),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const dates = dayDetails.map((d) => d.date);
  const derivedPaid = dayDetails.length
    ? Math.round(dayDetails.filter((d) => !d.isLop).reduce((s, d) => s + d.portion, 0) * 100) / 100
    : undefined;
  const derivedLop = dayDetails.length
    ? Math.round(dayDetails.filter((d) => d.isLop).reduce((s, d) => s + d.portion, 0) * 100) / 100
    : undefined;

  return normalizeLeaveRecord({
    id: r.id,
    employeeUid: r.employee?.profile_id ?? r.employee_id,
    startDate: r.start_date,
    endDate: r.end_date,
    leaveType: fromDurationMode(r.duration_mode),
    leaveTypeId: r.leave_type_id,
    leaveTypeName: r.leave_type?.name,
    duration: Number(r.total_days),
    paidDays: r.paid_days != null ? Number(r.paid_days) : derivedPaid,
    lopDays: r.lop_days != null ? Number(r.lop_days) : derivedLop,
    reason: r.reason ?? '',
    status: r.status,
    session: r.session ?? undefined,
    dates: dates.length ? dates : undefined,
    dayDetails: dayDetails.length ? dayDetails : undefined,
    reviewedBy: r.reviewed_by,
    reviewedAt: r.reviewed_at,
    reviewNote: r.review_note,
    cancelReason:
      r.cancel_reason ??
      (r.status === 'cancelled' || r.status === 'rejected' ? (r.review_note ?? undefined) : undefined),
    cancelledAt: r.cancelled_at ?? null,
    cancelledBy: r.cancelled_by ?? null,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
}

// ---------------------------------------------------------------------------
// Leave Types
// ---------------------------------------------------------------------------
export async function fetchLeaveTypes(activeOnly = false): Promise<LeaveTypeOption[]> {
  const client = requireSupabase();
  let q = client
    .from('leave_types')
    .select('id, code, name, description, counts_toward_balance, allow_half_day, is_active')
    .order('name', { ascending: true });
  if (activeOnly) q = q.eq('is_active', true);
  const { data, error } = await q;
  if (error) throw toServiceError(error, 'Could not load leave types.');
  return (data ?? []).map((r) => {
    const row = r as LeaveTypeDbRow;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description,
      countsTowardBalance: row.counts_toward_balance,
      allowHalfDay: row.allow_half_day,
      isActive: row.is_active,
    };
  });
}

export function subscribeLeaveTypes(onData: (rows: LeaveTypeOption[]) => void, onError: OnError): Unsubscribe {
  return subscribeTable('leave_types', ['leave_types'], () => fetchLeaveTypes(false), onData, onError);
}

export function subscribeActiveLeaveTypes(onData: (rows: LeaveTypeOption[]) => void, onError: OnError): Unsubscribe {
  return subscribeTable('leave_types/active', ['leave_types'], () => fetchLeaveTypes(true), onData, onError);
}

export async function saveLeaveType(input: {
  id?: string;
  code: string;
  name: string;
  description?: string;
  countsTowardBalance: boolean;
  allowHalfDay: boolean;
  isActive: boolean;
}): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('save_leave_type', {
    p_id: input.id ?? null,
    p_code: input.code,
    p_name: input.name,
    p_description: input.description ?? '',
    p_counts_toward_balance: input.countsTowardBalance,
    p_allow_half_day: input.allowHalfDay,
    p_is_active: input.isActive,
  });
  if (error) throw toServiceError(error, 'Could not save leave type.');
}

// ---------------------------------------------------------------------------
// Leave Requests Queries & Subscriptions
// ---------------------------------------------------------------------------
export async function fetchMyLeave(uid: string): Promise<Rows> {
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(uid);
  const { data, error } = await client
    .from('leave_requests')
    .select(LEAVE_SELECT)
    .eq('employee_id', empId)
    .order('start_date', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load leave records.');
  return ((data ?? []) as unknown as LeaveRequestDbRow[]).map(mapLeaveRow);
}

export async function fetchMyLeaveRange(uid: string, first: string, last: string): Promise<Rows> {
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(uid);
  const { data, error } = await client
    .from('leave_requests')
    .select(LEAVE_SELECT)
    .eq('employee_id', empId)
    .lte('start_date', last)
    .gte('end_date', first)
    .order('start_date', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load leave records.');
  return ((data ?? []) as unknown as LeaveRequestDbRow[]).map(mapLeaveRow);
}

export function subscribeMyLeave(uid: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeTable(
    `leave_requests?uid=${uid}`,
    ['leave_requests', 'leave_request_days'],
    () => fetchMyLeave(uid),
    onData,
    onError,
  );
}

export async function fetchAllLeave(): Promise<Rows> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('leave_requests')
    .select(LEAVE_SELECT)
    .order('start_date', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load team leave records.');
  return ((data ?? []) as unknown as LeaveRequestDbRow[]).map(mapLeaveRow);
}

export function subscribeAllLeave(onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeTable('leave_requests', ['leave_requests', 'leave_request_days'], fetchAllLeave, onData, onError);
}

export function subscribeLeaveStartingBy(date: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeTable(
    `leave_requests?startDate<=${date}`,
    ['leave_requests'],
    async () => {
      const client = requireSupabase();
      const { data, error } = await client
        .from('leave_requests')
        .select(LEAVE_SELECT)
        .lte('start_date', date)
        .in('status', ['approved', 'pending'])
        .order('start_date', { ascending: false });
      if (error) throw toServiceError(error, 'Could not load active leave.');
      return ((data ?? []) as unknown as LeaveRequestDbRow[]).map(mapLeaveRow);
    },
    onData,
    onError,
  );
}

// ---------------------------------------------------------------------------
// Leave Mutations (RPCs)
// ---------------------------------------------------------------------------
export interface LeaveInput {
  type: LeaveType;
  leaveTypeId?: string;
  startDate: string;
  endDate: string;
  session?: 'am' | 'pm';
  reason: string;
}

export interface LeaveContext {
  config: OfficeConfig;
  holidays: HolidayMap;
  excludeHolidays: boolean;
}

export function previewLeave(input: LeaveInput, ctx: LeaveContext): LeavePlan {
  const plan = planLeave(
    { type: input.type, startDate: input.startDate, endDate: input.endDate, excludeHolidays: ctx.excludeHolidays },
    ctx.config,
    ctx.holidays,
  );
  assertOpenMonth(plan.startDate, ctx.config.lastClosedMonth);
  return plan;
}

async function resolveDefaultLeaveTypeId(explicitId?: string): Promise<string> {
  if (explicitId) return explicitId;
  const types = await fetchLeaveTypes(true);
  const fallback = types.find((t) => t.code === 'annual') ?? types[0];
  if (!fallback) throw new LeaveRuleError('No active leave type is configured.');
  return fallback.id;
}

export async function submitLeaveRequest(
  params: { employeeUid: string; employeeRecordId?: string; actorUid: string; byAdmin: boolean; input: LeaveInput },
  ctx: LeaveContext,
): Promise<string> {
  const { employeeUid, employeeRecordId, byAdmin, input } = params;
  if (!byAdmin && !ctx.config.employeesCanRecordOwnLeave) {
    throw new LeaveRuleError('Leave is recorded by your administrator.');
  }
  assertEmployeeStartDateAllowed(input.startDate, officeToday(), byAdmin);
  const problem = validateLeaveReason(input.reason, byAdmin);
  if (problem) throw new LeaveRuleError(problem);
  previewLeave(input, ctx);

  const client = requireSupabase();
  const leaveTypeId = await resolveDefaultLeaveTypeId(input.leaveTypeId);
  const targetEmpId = byAdmin ? (employeeRecordId ?? (await resolveEmployeeDbId(employeeUid))) : null;

  const { data, error } = await client.rpc('submit_leave_request', {
    p_leave_type_id: leaveTypeId,
    p_start_date: input.startDate,
    p_end_date: input.type === 'Multiple Days' ? input.endDate : input.startDate,
    p_duration_mode: toDurationMode(input.type),
    p_session: input.type === 'Half Day' ? (input.session ?? 'am') : null,
    p_reason: input.reason.trim(),
    p_target_employee_id: targetEmpId,
    p_exclude_holidays: ctx.excludeHolidays,
  });
  if (error) throw toServiceError(error, 'Could not submit leave request.');
  invalidateCalendarCache('leave');
  notifyTablesChanged([
    'leave_requests',
    'leave_request_days',
    'derived_leave_days',
    'leave_transactions',
    'employee_leave_balances',
    'notifications',
  ]);
  return String((data as { id?: string } | null)?.id ?? '');
}

export async function reviewLeaveRequest(
  requestId: string,
  decision: 'approved' | 'rejected',
  note = '',
): Promise<void> {
  if (decision === 'rejected' && note.trim().length < 5) {
    throw new LeaveRuleError('Provide a rejection reason of at least 5 characters.');
  }
  const client = requireSupabase();
  const { error } = await client.rpc('review_leave_request', {
    p_request_id: requestId,
    p_decision: decision,
    p_note: note.trim(),
  });
  if (error) throw toServiceError(error, `Could not ${decision === 'approved' ? 'approve' : 'reject'} leave request.`);
  invalidateCalendarCache('leave');
  notifyTablesChanged([
    'leave_requests',
    'leave_request_days',
    'derived_leave_days',
    'leave_transactions',
    'employee_leave_balances',
  ]);
}

export async function cancelLeaveRequest(
  recordId: string,
  reason: string,
  _actorUid: string,
  _lastClosedMonth: string,
): Promise<void> {
  void _actorUid;
  void _lastClosedMonth;
  const reasonError = validateCancelReason(reason);
  if (reasonError) throw new LeaveRuleError(reasonError);
  const client = requireSupabase();
  const { error } = await client.rpc('cancel_leave_request', {
    p_request_id: recordId,
    p_reason: reason.trim(),
  });
  if (error) throw toServiceError(error, 'Could not cancel leave request.');
  invalidateCalendarCache('leave');
  notifyTablesChanged([
    'leave_requests',
    'leave_request_days',
    'derived_leave_days',
    'leave_transactions',
    'employee_leave_balances',
    'notifications',
  ]);
}

export async function correctLeave(
  oldRecordId: string,
  params: { employeeUid: string; employeeRecordId?: string; actorUid: string; input: LeaveInput },
  ctx: LeaveContext,
): Promise<string> {
  const reason = params.input.reason.trim();
  if (reason.length < 10) throw new LeaveRuleError('Give a reason of at least 10 characters.');
  await cancelLeaveRequest(oldRecordId, `Replaced by correction: ${reason}`.slice(0, 200), params.actorUid, ctx.config.lastClosedMonth);
  const newId = await submitLeaveRequest({ ...params, byAdmin: true }, ctx);
  return newId;
}

export const sortByStartDesc = <T extends { startDate: string }>(rows: T[]): T[] =>
  rows.slice().sort((a, b) => b.startDate.localeCompare(a.startDate));

// ---------------------------------------------------------------------------
// Ledger, Monthly Summaries & Month Close
// ---------------------------------------------------------------------------
interface LedgerDbRow {
  id: string;
  employee_id: string;
  month_key: string;
  tx_type: LedgerTransaction['type'];
  amount: number;
  leave_request_id: string | null;
  policy_version_id: string | null;
  reason: string | null;
  created_by: string | null;
  created_at: string;
  employee?: { profile_id: string } | null;
}

export function subscribeLedger(
  uid: string,
  onData: (rows: WithId<LedgerTransaction>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `leave_transactions?uid=${uid}`,
    ['leave_transactions'],
    async () => {
      const client = requireSupabase();
      const empId = await resolveEmployeeDbId(uid);
      const { data, error } = await client
        .from('leave_transactions')
        .select(
          `
          id, employee_id, month_key, tx_type, amount, leave_request_id, policy_version_id,
          reason, created_by, created_at,
          employee:employees!leave_transactions_employee_id_fkey(profile_id)
        `,
        )
        .eq('employee_id', empId)
        .order('created_at', { ascending: false });
      if (error) throw toServiceError(error, 'Could not load leave ledger.');
      return ((data ?? []) as unknown as LedgerDbRow[]).map((r) => ({
        id: r.id,
        employeeUid: r.employee?.profile_id ?? r.employee_id,
        month: r.month_key,
        type: r.tx_type,
        amount: Number(r.amount),
        refId: r.leave_request_id ?? undefined,
        reason: r.reason ?? undefined,
        createdBy: r.created_by ?? 'system',
        createdAt: r.created_at,
      }));
    },
    onData,
    onError,
  );
}

interface SummaryDbRow {
  id: string;
  employee_id: string;
  month_key: string;
  present_days: number;
  late_days: number;
  absent_days: number;
  half_days: number;
  leave_used: number;
  late_deduction: number;
  accrual: number;
  opening_balance: number;
  closing_balance: number;
  policy_version_id: string | null;
  closed_by: string;
  closed_at: string;
  employee: { profile_id: string } | null;
  policy_version: { policy_id: string; version_number: number } | null;
}

export function subscribeSummaries(
  uid: string,
  onData: (rows: WithId<MonthlySummary>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `monthly_summaries?uid=${uid}`,
    ['monthly_summaries'],
    async () => {
      const client = requireSupabase();
      const empId = await resolveEmployeeDbId(uid);
      const { data, error } = await client
        .from('monthly_summaries')
        .select(
          `
          id, employee_id, month_key, present_days, late_days, absent_days, half_days,
          leave_used, late_deduction, accrual, opening_balance, closing_balance,
          policy_version_id, closed_by, closed_at,
          employee:employees!monthly_summaries_employee_id_fkey(profile_id),
          policy_version:leave_policy_versions(policy_id, version_number)
        `,
        )
        .eq('employee_id', empId)
        .order('month_key', { ascending: false });
      if (error) throw toServiceError(error, 'Could not load monthly summaries.');
      return ((data ?? []) as unknown as SummaryDbRow[]).map((r) => ({
        id: r.id,
        employeeUid: r.employee?.profile_id ?? r.employee_id,
        month: r.month_key,
        present: Number(r.present_days),
        late: r.late_days,
        absent: r.absent_days,
        halfDay: r.half_days,
        leaveUsed: Number(r.leave_used),
        lateDeduction: Number(r.late_deduction),
        accrual: Number(r.accrual),
        openingBalance: Number(r.opening_balance),
        closingBalance: Number(r.closing_balance),
        policyId: r.policy_version?.policy_id ?? '',
        version: r.policy_version ? `v${r.policy_version.version_number}` : 'v1',
        closedBy: r.closed_by,
        closedAt: r.closed_at,
      }));
    },
    onData,
    onError,
  );
}

export async function addAdjustment(
  input: { employeeUid: string; month: string; amount: number; reason: string },
  _actorUid: string,
): Promise<void> {
  void _actorUid;
  if (!isMonthKey(input.month)) throw new Error('Choose a month.');
  if (!Number.isFinite(input.amount) || input.amount === 0 || !Number.isInteger(input.amount * 2)) {
    throw new Error('The adjustment must be a non-zero number of days in half-day steps.');
  }
  if (input.reason.trim().length < 10) throw new Error('Give a reason of at least 10 characters.');

  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(input.employeeUid);
  const { error } = await client.rpc('add_leave_adjustment', {
    p_employee_id: empId,
    p_month_key: input.month,
    p_amount: input.amount,
    p_reason: input.reason.trim(),
  });
  if (error) throw toServiceError(error, 'Could not save balance adjustment.');
  notifyTablesChanged(['leave_transactions', 'employee_leave_balances']);
}

export interface MonthCloseRow extends MonthClosePlan {
  name: string;
  employeeId: string;
  policyName: string;
}

export interface MonthClosePreview {
  month: string;
  previous: string;
  rows: MonthCloseRow[];
  alreadyClosed: { uid: string; name: string }[];
  skipped: { uid: string; name: string; reason: string }[];
}

export async function previewMonthClose(
  month: string,
  ctx: { config: OfficeConfig; holidays: HolidayMap; today: string },
): Promise<MonthClosePreview> {
  const current = istMonthKey(new Date());
  if (!isMonthKey(month) || month >= current) throw new Error('Only a past month can be closed.');

  const settings = await fetchActiveSettings();
  if (!settings) throw new Error('Save the office settings before closing a month.');
  const last = (settings.lastClosedMonth as string | undefined) ?? '';
  if (last && month <= last) throw new Error(`${month} is already closed.`);
  if (last && month !== addMonths(last, 1)) throw new Error(`Close months in order: the next one is ${addMonths(last, 1)}.`);

  const first = monthFirst(month);
  const end = monthLast(month);
  const client = requireSupabase();

  const [users, policies, attRes, leaveRows, txRes, sumRes] = await Promise.all([
    fetchAllEmployees(),
    loadAllPolicies(),
    client
      .from('attendance')
      .select('employee_id, attendance_date, clock_in_at, clock_out_at, employee:employees!attendance_employee_id_fkey(profile_id)')
      .gte('attendance_date', first)
      .lte('attendance_date', end),
    client
      .from('leave_requests')
      .select(LEAVE_SELECT)
      .gte('start_date', addDays(first, -31))
      .lte('start_date', end)
      .eq('status', 'approved'),
    client
      .from('leave_transactions')
      .select('id, idempotency_key, employee_id, month_key, tx_type, amount, employee:employees!leave_transactions_employee_id_fkey(profile_id)'),
    client
      .from('monthly_summaries')
      .select('employee_id, employee:employees!monthly_summaries_employee_id_fkey(profile_id)')
      .eq('month_key', month),
  ]);

  if (attRes.error) throw toServiceError(attRes.error);
  if (leaveRows.error) throw toServiceError(leaveRows.error);
  if (txRes.error) throw toServiceError(txRes.error);
  if (sumRes.error) throw toServiceError(sumRes.error);

  if (!last) {
    const earliest = users
      .filter((p) => p.role === 'employee' && p.accountStatus === 'active' && p.joiningDate)
      .map((p) => monthOfKey(p.joiningDate))
      .sort()[0];
    if (earliest && month > earliest) {
      throw new Error(`Close ${earliest} first: months are closed in order from the earliest joining month.`);
    }
  }

  const done = new Set(
    (sumRes.data ?? []).map((d) => {
      const emp = d.employee as unknown as { profile_id?: string } | null;
      return emp?.profile_id ?? String(d.employee_id);
    }),
  );

  const recordsByUid = new Map<string, Map<string, AttendanceFacts>>();
  for (const raw of attRes.data ?? []) {
    const emp = raw.employee as unknown as { profile_id?: string } | null;
    const uid = emp?.profile_id ?? String(raw.employee_id);
    if (!recordsByUid.has(uid)) recordsByUid.set(uid, new Map());
    recordsByUid.get(uid)!.set(String(raw.attendance_date), attendanceFacts(raw as unknown as Attendance));
  }

  const mappedLeave = ((leaveRows.data ?? []) as unknown as LeaveRequestDbRow[]).map(mapLeaveRow);
  const leaveByUid = new Map<string, Map<string, number>>();
  const groupedLeave = new Map<string, LeaveRecord[]>();
  for (const r of mappedLeave) {
    const list = groupedLeave.get(r.employeeUid) ?? [];
    list.push(r);
    groupedLeave.set(r.employeeUid, list);
  }
  for (const [uid, list] of groupedLeave) {
    leaveByUid.set(uid, leaveDaysByDate(list));
  }

  const entriesByUid = new Map<string, (LedgerEntry & { id: string })[]>();
  for (const raw of txRes.data ?? []) {
    const emp = raw.employee as unknown as { profile_id?: string } | null;
    const uid = emp?.profile_id ?? String(raw.employee_id);
    const list = entriesByUid.get(uid) ?? [];
    list.push({
      id: String(raw.idempotency_key ?? raw.id),
      employeeUid: uid,
      month: String(raw.month_key),
      type: raw.tx_type as LedgerEntry['type'],
      amount: Number(raw.amount),
    });
    entriesByUid.set(uid, list);
  }

  const rows: MonthCloseRow[] = [];
  const alreadyClosed: { uid: string; name: string }[] = [];
  const skipped: { uid: string; name: string; reason: string }[] = [];

  for (const p of users) {
    if (p.role !== 'employee' || p.accountStatus !== 'active') continue;
    if (!p.joiningDate || monthOfKey(p.joiningDate) > month) continue;
    if (done.has(p.uid)) {
      alreadyClosed.push({ uid: p.uid, name: p.name });
      continue;
    }
    const resolved = resolvePolicy(policyAssignments(p), p.employmentType, policies, month);
    if (!resolved) {
      skipped.push({ uid: p.uid, name: p.name, reason: `No ${p.employmentType} leave policy` });
      continue;
    }
    const evalRows = evaluateMonth(
      {
        month,
        joiningDate: p.joiningDate,
        today: ctx.today,
        records: recordsByUid.get(p.uid) ?? new Map(),
        leave: leaveByUid.get(p.uid) ?? new Map(),
      },
      ctx.config,
      ctx.holidays,
    );
    const summary = summarizeDays(evalRows);
    const plan = planMonthClose({
      employeeUid: p.uid,
      month,
      joiningDate: p.joiningDate,
      policyId: resolved.policy.id,
      version: resolved.version,
      summary,
      entries: entriesByUid.get(p.uid) ?? [],
      prorateFirstMonth: ctx.config.prorateFirstMonth,
    });
    rows.push({
      ...plan,
      name: p.name,
      employeeId: p.employeeId,
      policyName: resolved.policy.name,
    });
  }

  rows.sort((a, b) => a.name.localeCompare(b.name));
  return { month, previous: last, rows, alreadyClosed, skipped };
}

export async function closeMonth(
  month: string,
  _actorUid: string,
  _ctx: { config: OfficeConfig; holidays: HolidayMap; today: string },
): Promise<{ month: string; closed: number; alreadyClosed: number; skipped: { uid: string; name: string; reason: string }[] }> {
  void _actorUid;
  void _ctx;
  const client = requireSupabase();
  const { data, error } = await client.rpc('close_month', { p_month_key: month });
  if (error) throw toServiceError(error, 'Could not close month.');
  const res = (data as { month?: string; closed?: number } | null) ?? {};
  notifyTablesChanged(['monthly_summaries', 'leave_transactions', 'employee_leave_balances']);
  return {
    month: res.month ?? month,
    closed: res.closed ?? 0,
    alreadyClosed: 0,
    skipped: [],
  };
}

export async function fetchEmployeeLeaveBalance(uid: string): Promise<EmployeeLeaveBalanceRpcResult | null> {
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(uid);
  const { data, error } = await client.rpc('get_employee_leave_balance', {
    p_employee_id: empId,
  });
  if (error) {
    const code = String((error as { code?: string }).code ?? '');
    if (code === 'PGRST202' || code === '42883') return null;
    throw toServiceError(error, 'Could not load leave balance.');
  }
  if (!data || typeof data !== 'object') return null;
  const raw = data as Record<string, unknown>;
  return {
    employeeId: String(raw.employeeId ?? empId),
    isTraineePolicy: Boolean(raw.isTraineePolicy ?? false),
    policyId: raw.policyId ? String(raw.policyId) : null,
    policyName: raw.policyName ? String(raw.policyName) : null,
    monthlyCredit: Number(raw.monthlyCredit ?? 0),
    joinedDate: String(raw.joinedDate ?? ''),
    asOfDate: String(raw.asOfDate ?? ''),
    calendarYear: Number(raw.calendarYear ?? 0),
    completedMonths: raw.completedMonths != null ? Number(raw.completedMonths) : null,
    earned: Number(raw.earned ?? 0),
    approvedUsed: Number(raw.approvedUsed ?? 0),
    pendingUsed: Number(raw.pendingUsed ?? 0),
    used: Number(raw.used ?? 0),
    lopUsed: Number(raw.lopUsed ?? 0),
    available: Number(raw.available ?? 0),
    nextCreditDate: raw.nextCreditDate ? String(raw.nextCreditDate) : null,
    daysUntilNextCredit: raw.daysUntilNextCredit != null ? Number(raw.daysUntilNextCredit) : null,
  };
}

export function subscribeEmployeeLeaveBalance(
  uid: string,
  onData: (bal: EmployeeLeaveBalanceRpcResult | null) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `get_employee_leave_balance?uid=${uid}`,
    ['leave_requests', 'leave_request_days', 'derived_leave_days', 'leave_transactions', 'employee_leave_balances'],
    () => fetchEmployeeLeaveBalance(uid),
    onData,
    onError,
  );
}

function mapDerivedLeaveRow(r: DerivedLeaveDbRow, fallbackUid: string): WithId<DerivedLeaveDay> {
  return {
    id: r.id,
    employeeId: r.employee_id,
    employeeUid: r.employee?.profile_id ?? fallbackUid,
    policyVersionId: r.policy_version_id,
    chargeDate: r.charge_date,
    chargeKind: r.charge_kind,
    portion: Number(r.portion),
    paidPortion: Number(r.paid_portion),
    lopPortion: Number(r.lop_portion),
    isLop: Boolean(r.is_lop),
    sourceRequestIds: Array.isArray(r.source_request_ids) ? r.source_request_ids : [],
    sourceAttendanceIds: Array.isArray(r.source_attendance_ids) ? r.source_attendance_ids : [],
    reasonCode: r.reason_code,
    reasonText: r.reason_text,
    monthKey: r.month_key,
    status: r.status,
    reversedAt: r.reversed_at,
    reversedReason: r.reversed_reason,
    createdAt: r.created_at,
  };
}

export async function fetchTeamLeaveBalances(): Promise<Record<string, number>> {
  const client = requireSupabase();
  const today = officeToday();
  const curMonth = monthOfKey(today);

  const [balRes, employees, policies, assignRes, settings, leaveRes, derivedRes] = await Promise.all([
    client
      .from('employee_leave_balances')
      .select('employee_id, available_days, employee:employees!employee_leave_balances_employee_id_fkey(profile_id)'),
    fetchAllEmployees().catch(() => []),
    loadAllPolicies().catch(() => []),
    client.from('employee_policy_assignments').select('employee_id, policy_id, effective_from'),
    fetchActiveSettings().catch(() => null),
    client
      .from('leave_requests')
      .select(
        'id, employee_id, start_date, total_days, paid_days, lop_days, status, duration_mode, leave_type_id, leave_type:leave_types!leave_requests_leave_type_id_fkey(counts_toward_balance), days:leave_request_days(leave_date, portion, is_lop)',
      )
      .in('status', ['approved', 'pending']),
    client
      .from('derived_leave_days')
      .select(
        'id, employee_id, policy_version_id, charge_date, charge_kind, portion, paid_portion, lop_portion, is_lop, source_request_ids, source_attendance_ids, reason_code, reason_text, month_key, status, reversed_at, reversed_reason, created_at',
      )
      .eq('status', 'active'),
  ]);
  if (balRes.error) throw toServiceError(balRes.error, 'Could not load leave balances.');

  const map: Record<string, number> = {};
  const balByEmpId = new Map<string, number>();
  for (const row of (balRes.data ?? []) as unknown as Array<{
    employee_id: string;
    available_days: number;
    employee: { profile_id?: string } | null;
  }>) {
    const avail = Number(row.available_days ?? 0);
    if (row.employee_id) balByEmpId.set(row.employee_id, avail);
    const uid = row.employee?.profile_id;
    if (uid) map[uid] = avail;
  }

  if (employees.length === 0 || policies.length === 0) {
    return map;
  }

  const assignsByEmpId = new Map<string, Array<{ policyId: string; effectiveFrom: string }>>();
  if (!assignRes.error && Array.isArray(assignRes.data)) {
    for (const a of assignRes.data as Array<{ employee_id: string; policy_id: string; effective_from: string }>) {
      const arr = assignsByEmpId.get(a.employee_id) ?? [];
      arr.push({ policyId: a.policy_id, effectiveFrom: a.effective_from });
      assignsByEmpId.set(a.employee_id, arr);
    }
  }

  const leavesByEmpId = new Map<
    string,
    Array<{
      startDate: string;
      status: string;
      duration: number;
      paidDays?: number;
      countsTowardBalance?: boolean;
      dayDetails?: Array<{ date: string; portion: number; isLop: boolean }>;
    }>
  >();
  if (!leaveRes.error && Array.isArray(leaveRes.data)) {
    for (const r of leaveRes.data as Array<{
      employee_id: string;
      start_date: string;
      total_days: number;
      paid_days?: number | null;
      status: string;
      duration_mode: string;
      leave_type?: { counts_toward_balance?: boolean } | null;
      days?: Array<{ leave_date: string; portion?: number; is_lop?: boolean }>;
    }>) {
      const defPortion = r.duration_mode === 'half_day' ? 0.5 : 1;
      const item = {
        startDate: r.start_date,
        status: r.status,
        duration: Number(r.total_days ?? 0),
        paidDays: r.paid_days != null ? Number(r.paid_days) : undefined,
        countsTowardBalance: r.leave_type?.counts_toward_balance ?? true,
        dayDetails: (r.days ?? []).map((d) => ({
          date: d.leave_date,
          portion: typeof d.portion === 'number' ? Number(d.portion) : defPortion,
          isLop: Boolean(d.is_lop),
        })),
      };
      const arr = leavesByEmpId.get(r.employee_id) ?? [];
      arr.push(item);
      leavesByEmpId.set(r.employee_id, arr);
    }
  }

  const derivedByEmpId = new Map<string, DerivedLeaveDay[]>();
  if (!derivedRes.error && Array.isArray(derivedRes.data)) {
    for (const d of derivedRes.data as unknown as DerivedLeaveDbRow[]) {
      const mapped = mapDerivedLeaveRow(d, d.employee_id);
      const arr = derivedByEmpId.get(d.employee_id) ?? [];
      arr.push(mapped);
      derivedByEmpId.set(d.employee_id, arr);
    }
  }

  const lastClosedMonth = typeof settings?.lastClosedMonth === 'string' ? settings.lastClosedMonth : '';
  const prorateFirstMonth = typeof settings?.prorateFirstMonth === 'boolean' ? settings.prorateFirstMonth : false;

  for (const emp of employees) {
    if (emp.accountStatus !== 'active') continue;
    const empDbId = emp.employeeRecordId ?? emp.uid;
    const empAssigns = policyAssignments({
      assignedPolicyId: emp.assignedPolicyId,
      joiningDate: emp.joiningDate,
      leavePolicyAssignments: assignsByEmpId.get(empDbId) ?? emp.leavePolicyAssignments,
    });
    const resolved = resolvePolicy(empAssigns, emp.employmentType, policies, curMonth);
    if (!resolved) continue;

    const empLeaves = leavesByEmpId.get(empDbId) ?? [];
    const empDerived = derivedByEmpId.get(empDbId) ?? [];

    if (isTraineePolicy(resolved.policy, emp.employmentType)) {
      const credit = computeTraineeLeaveCredit({
        joinedDate: emp.joiningDate,
        today,
        monthlyCredit: resolved.version.monthlyLeaveCredit,
        policyName: resolved.policy.name,
        leaveRequests: empLeaves,
        derivedDays: empDerived,
      });
      map[emp.uid] = credit.available;
    } else {
      const ledgerAvail = balByEmpId.get(empDbId) ?? map[emp.uid] ?? 0;
      const openAccrual = emp.joiningDate
        ? openMonths(lastClosedMonth, emp.joiningDate, curMonth).reduce((s, m) => {
            const mr = resolvePolicy(empAssigns, emp.employmentType, policies, m);
            return s + (mr ? monthlyAccrual(m, emp.joiningDate, mr.version, prorateFirstMonth) : 0);
          }, 0)
        : 0;
      const pendingPaid = empLeaves
        .filter((r) => r.status === 'pending' && r.countsTowardBalance !== false)
        .reduce((s, r) => s + (r.paidDays ?? r.duration), 0);
      map[emp.uid] = Math.max(0, Math.round((ledgerAvail + openAccrual - pendingPaid) * 100) / 100);
    }
  }

  return map;
}

export function subscribeTeamLeaveBalances(
  onData: (balances: Record<string, number>) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    'employee_leave_balances',
    ['employee_leave_balances', 'leave_requests', 'leave_request_days', 'derived_leave_days', 'leave_transactions'],
    fetchTeamLeaveBalances,
    onData,
    onError,
  );
}

// ---------------------------------------------------------------------------
// Leave policy preview RPC + Derived leave days queries
// ---------------------------------------------------------------------------

export async function previewLeavePolicy(params: {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  durationMode: 'full_day' | 'half_day' | 'multiple_days';
  session?: 'am' | 'pm' | null;
  targetEmployeeId?: string | null;
  excludeHolidays?: boolean;
}): Promise<LeavePolicyPreview> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('preview_leave_policy', {
    p_leave_type_id: params.leaveTypeId,
    p_start_date: params.startDate,
    p_end_date: params.durationMode === 'multiple_days' ? params.endDate : params.startDate,
    p_duration_mode: params.durationMode,
    p_session: params.durationMode === 'half_day' ? (params.session ?? 'am') : null,
    p_target_employee_id: params.targetEmployeeId ?? null,
    p_exclude_holidays: params.excludeHolidays ?? true,
  });
  if (error) throw toServiceError(error, 'Could not preview leave calculation.');
  const raw = data as Record<string, unknown>;
  const rawDays = Array.isArray(raw.days) ? (raw.days as Array<Record<string, unknown>>) : [];
  const rawSundays = Array.isArray(raw.sundays) ? (raw.sundays as Array<Record<string, unknown>>) : [];
  const rawHolidays = Array.isArray(raw.holidays) ? (raw.holidays as Array<Record<string, unknown>>) : [];
  return {
    employeeId: String(raw.employeeId ?? ''),
    leaveTypeId: String(raw.leaveTypeId ?? params.leaveTypeId),
    leaveTypeCode: String(raw.leaveTypeCode ?? ''),
    countsTowardBalance: Boolean(raw.countsTowardBalance ?? true),
    requestedDays: Number(raw.requestedDays ?? 0),
    additionalSundayDays: Number(raw.additionalSundayDays ?? 0),
    additionalHolidayDays: Number(raw.additionalHolidayDays ?? 0),
    totalDays: Number(raw.totalDays ?? 0),
    availableBefore: Number(raw.availableBefore ?? 0),
    paidDays: Number(raw.paidDays ?? 0),
    requestedPaidDays: Number(raw.requestedPaidDays ?? 0),
    derivedPaidDays: Number(raw.derivedPaidDays ?? 0),
    lopDays: Number(raw.lopDays ?? 0),
    requestedLopDays: Number(raw.requestedLopDays ?? 0),
    derivedLopDays: Number(raw.derivedLopDays ?? 0),
    balanceAfter: Number(raw.balanceAfter ?? 0),
    hasSandwich: Boolean(raw.hasSandwich ?? false),
    hasConflict: Boolean(raw.hasConflict ?? false),
    conflictMessage: (raw.conflictMessage as string | null) ?? null,
    conflictKind: (raw.conflictKind as 'CHECKIN_ALREADY_RECORDED' | 'DATE_CONFLICT' | null) ?? null,
    policyVersionLabel: String(raw.policyVersionLabel ?? '1.0'),
    policyEffectiveFrom: String(raw.policyEffectiveFrom ?? ''),
    days: rawDays.map((d) => ({
      date: String(d.date ?? ''),
      kind: 'requested' as const,
      portion: Number(d.portion ?? 1),
      paidPortion: Number(d.paidPortion ?? 0),
      lopPortion: Number(d.lopPortion ?? 0),
      isLop: Boolean(d.isLop ?? false),
    })),
    sundays: rawSundays.map((s) => ({
      date: String(s.date ?? ''),
      portion: Number(s.portion ?? 1),
      paidPortion: Number(s.paidPortion ?? 0),
      lopPortion: Number(s.lopPortion ?? 0),
      isLop: Boolean(s.isLop ?? false),
      alreadyCharged: Boolean(s.alreadyCharged ?? false),
      policyVersionId: (s.policyVersionId as string | null) ?? null,
      reasonCode: String(s.reasonCode ?? 'sunday_sandwich'),
      reasonText: String(s.reasonText ?? ''),
      existingDerivedId: (s.existingDerivedId as string | null) ?? null,
      existingSourceIds: Array.isArray(s.existingSourceIds) ? (s.existingSourceIds as string[]) : [],
    })),
    holidays: rawHolidays.map((h) => ({
      date: String(h.date ?? ''),
      portion: Number(h.portion ?? 1),
      paidPortion: Number(h.paidPortion ?? 0),
      lopPortion: Number(h.lopPortion ?? 0),
      isLop: Boolean(h.isLop ?? false),
      alreadyCharged: Boolean(h.alreadyCharged ?? false),
      policyVersionId: (h.policyVersionId as string | null) ?? null,
      reasonCode: String(h.reasonCode ?? 'holiday_sandwich'),
      reasonText: String(h.reasonText ?? ''),
      existingDerivedId: (h.existingDerivedId as string | null) ?? null,
      existingSourceIds: Array.isArray(h.existingSourceIds) ? (h.existingSourceIds as string[]) : [],
    })),
  };
}

interface DerivedLeaveDbRow {
  id: string;
  employee_id: string;
  policy_version_id: string | null;
  charge_date: string;
  charge_kind: DerivedChargeKind;
  portion: number;
  paid_portion: number;
  lop_portion: number;
  is_lop: boolean;
  source_request_ids: string[] | null;
  source_attendance_ids: string[] | null;
  reason_code: string;
  reason_text: string;
  month_key: string;
  status: 'active' | 'reversed';
  reversed_at: string | null;
  reversed_reason: string | null;
  created_at: string;
  employee?: { profile_id: string } | null;
}

export async function fetchDerivedLeaveDays(
  employeeUid: string,
  options?: { startDate?: string; endDate?: string; activeOnly?: boolean },
): Promise<WithId<DerivedLeaveDay>[]> {
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(employeeUid);
  let q = client
    .from('derived_leave_days')
    .select(
      `
      id, employee_id, policy_version_id, charge_date, charge_kind,
      portion, paid_portion, lop_portion, is_lop,
      source_request_ids, source_attendance_ids, reason_code, reason_text,
      month_key, status, reversed_at, reversed_reason, created_at,
      employee:employees!derived_leave_days_employee_id_fkey(profile_id)
    `,
    )
    .eq('employee_id', empId)
    .order('charge_date', { ascending: true });

  if (options?.activeOnly !== false) {
    q = q.eq('status', 'active');
  }
  if (options?.startDate) q = q.gte('charge_date', options.startDate);
  if (options?.endDate) q = q.lte('charge_date', options.endDate);

  const { data, error } = await q;
  if (error) {
    // Graceful empty list if migration not yet applied during staged rollouts
    if (String((error as { code?: string }).code ?? '') === '42P01') return [];
    throw toServiceError(error, 'Could not load derived leave days.');
  }

  return ((data ?? []) as unknown as DerivedLeaveDbRow[]).map((r) => mapDerivedLeaveRow(r, employeeUid));
}

export function subscribeDerivedLeaveDays(
  employeeUid: string,
  onData: (rows: WithId<DerivedLeaveDay>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `derived_leave_days?uid=${employeeUid}`,
    ['derived_leave_days'],
    () => fetchDerivedLeaveDays(employeeUid, { activeOnly: true }),
    onData,
    onError,
  );
}
