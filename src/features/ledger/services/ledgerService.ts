import { query, where } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  readDoc,
  readQuery,
  requireDb,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import { evaluateMonth, summarizeDays, type AttendanceFacts, type HolidayMap } from '@/lib/attendanceRules';
import {
  adjustmentOps,
  commitOps,
  monthCloseEmployeeOps,
  monthCloseFinishOps,
  type WriteOp,
} from '@/lib/firestoreWrites';
import { planMonthClose, type LedgerEntry, type MonthClosePlan } from '@/lib/ledger';
import { attendanceFacts, normalizeLeaveRecord, normalizeProfile } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { resolvePolicy } from '@/lib/policies';
import { addDays, addMonths, isMonthKey, istMonthKey, monthFirst, monthLast, monthOfKey } from '@/lib/time';
import { loadAllPolicies } from '@/features/policies/services/policyService';
import type { Attendance, LeaveRecord, LedgerTransaction, MonthlySummary } from '@/types';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';

type OnError = (error: Error) => void;

/** One employee's ledger (owner or admin by rules). Index: leaveTransactions employeeUid + month. */
export function subscribeLedger(
  uid: string,
  onData: (rows: WithId<LedgerTransaction>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeToQuery<LedgerTransaction>(
    query(collectionRef(COLLECTIONS.leaveTransactions), where('employeeUid', '==', uid)),
    onData,
    onError,
    `leaveTransactions?employeeUid=${uid}`,
  );
}

export function subscribeSummaries(
  uid: string,
  onData: (rows: WithId<MonthlySummary>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeToQuery<MonthlySummary>(
    query(collectionRef(COLLECTIONS.monthlySummaries), where('employeeUid', '==', uid)),
    onData,
    onError,
    `monthlySummaries?employeeUid=${uid}`,
  );
}

/** Signed balance adjustment, the only way to fix a closed month. Reason of 10+ characters required. */
export async function addAdjustment(
  input: { employeeUid: string; month: string; amount: number; reason: string },
  actorUid: string,
): Promise<void> {
  if (!isMonthKey(input.month)) throw new Error('Choose a month.');
  if (!Number.isFinite(input.amount) || input.amount === 0 || !Number.isInteger(input.amount * 2))
    throw new Error('The adjustment must be a non-zero number of days in half-day steps.');
  if (input.reason.trim().length < 10) throw new Error('Give a reason of at least 10 characters.');
  await commitOps(requireDb(), adjustmentOps({ ...input, actorUid }));
}

export interface MonthCloseResult {
  month: string;
  closed: number;
  alreadyClosed: number;
  skipped: { uid: string; name: string; reason: string }[];
}

export interface MonthCloseRow extends MonthClosePlan {
  name: string;
  employeeId: string;
  policyName: string;
}

export interface MonthClosePreview {
  month: string;
  /** lastClosedMonth read live from Firestore ('' when nothing is closed yet). */
  previous: string;
  /** Employees this close will write for, with every figure. */
  rows: MonthCloseRow[];
  alreadyClosed: { uid: string; name: string }[];
  /** Employees with no leave policy; the close is refused while this is not empty. */
  skipped: { uid: string; name: string; reason: string }[];
}

const BATCH_LIMIT = 450;

/**
 * Reads everything month close needs and computes, without writing, what closing `month` would write for
 * each active employee: accrual and late-deduction entries (deterministic ids), any carry-forward
 * adjustment, and the monthly summary. Employees that already have a summary for the month are listed as
 * already closed and get nothing new.
 *
 * Spark plan note: the amounts are computed here, in the admin's browser, from the same pure rules the
 * UI uses. The rules restrict who writes them and their shape, not the arithmetic (docs/SECURITY.md).
 */
export async function previewMonthClose(
  month: string,
  ctx: { config: OfficeConfig; holidays: HolidayMap; today: string },
): Promise<MonthClosePreview> {
  const current = istMonthKey(new Date());
  if (!isMonthKey(month) || month >= current) throw new Error('Only a past month can be closed.');
  // Read the live value: the caller's settings snapshot may be stale (another admin, or a re-run).
  const settings = await readDoc(docRef(COLLECTIONS.officeSettings, 'active'), 'officeSettings/active');
  if (!settings.exists()) throw new Error('Save the office settings before closing a month.');
  const last = (settings.get('lastClosedMonth') as string | null | undefined) ?? '';
  if (last && month <= last) throw new Error(`${month} is already closed.`);
  if (last && month !== addMonths(last, 1))
    throw new Error(`Close months in order: the next one is ${addMonths(last, 1)}.`);

  const first = monthFirst(month);
  const end = monthLast(month);
  const [users, policies, attendance, leaveRecords, ledger, summaries] = await Promise.all([
    readQuery(collectionRef(COLLECTIONS.users), 'users'),
    loadAllPolicies(),
    readQuery(
      query(
        collectionRef(COLLECTIONS.attendance),
        where('attendanceDate', '>=', first),
        where('attendanceDate', '<=', end),
      ),
      `attendance?attendanceDate=[${first}..${end}]`,
    ),
    // A record covers at most 31 days, so every record touching the month starts on or after first - 31.
    readQuery(
      query(
        collectionRef(COLLECTIONS.leaveRecords),
        where('startDate', '>=', addDays(first, -31)),
        where('startDate', '<=', end),
      ),
      `leaveRecords?startDate=[${addDays(first, -31)}..${end}]`,
    ),
    readQuery(collectionRef(COLLECTIONS.leaveTransactions), 'leaveTransactions'),
    readQuery(
      query(collectionRef(COLLECTIONS.monthlySummaries), where('month', '==', month)),
      `monthlySummaries?month=${month}`,
    ),
  ]);

  // The first close starts at the earliest joining month: months before lastClosedMonth are never projected
  // again, so skipping one would silently drop its accrual from every balance.
  if (!last) {
    const joinMonths = users.docs
      .map((d) => normalizeProfile(d.data(), d.id))
      .filter((p) => p.role === 'employee' && p.accountStatus === 'active' && p.joiningDate)
      .map((p) => monthOfKey(p.joiningDate));
    const earliest = joinMonths.sort()[0];
    if (earliest && month > earliest)
      throw new Error(`Close ${earliest} first: months are closed in order from the earliest joining month.`);
  }

  const done = new Set(summaries.docs.map((d) => (d.data() as MonthlySummary).employeeUid));
  const recordsByUid = new Map<string, Map<string, AttendanceFacts>>();
  for (const d of attendance.docs) {
    const a = d.data() as Attendance;
    if (!recordsByUid.has(a.employeeUid)) recordsByUid.set(a.employeeUid, new Map());
    recordsByUid.get(a.employeeUid)!.set(a.attendanceDate, attendanceFacts(a));
  }
  const recordsOf = new Map<string, LeaveRecord[]>();
  for (const d of leaveRecords.docs) {
    const r = normalizeLeaveRecord(d.data() as LeaveRecord);
    if (!recordsOf.has(r.employeeUid)) recordsOf.set(r.employeeUid, []);
    recordsOf.get(r.employeeUid)!.push(r);
  }
  const leaveByUid = new Map<string, Map<string, number>>();
  for (const [uid, rows] of recordsOf) {
    const inMonth = new Map([...leaveDaysByDate(rows)].filter(([date]) => date >= first && date <= end));
    leaveByUid.set(uid, inMonth);
  }
  const entriesByUid = new Map<string, (LedgerEntry & { id: string })[]>();
  for (const d of ledger.docs) {
    const t = d.data() as LedgerTransaction;
    if (!entriesByUid.has(t.employeeUid)) entriesByUid.set(t.employeeUid, []);
    entriesByUid
      .get(t.employeeUid)!
      .push({ id: d.id, employeeUid: t.employeeUid, month: t.month, type: t.type, amount: t.amount });
  }

  const preview: MonthClosePreview = { month, previous: last, rows: [], alreadyClosed: [], skipped: [] };
  for (const d of users.docs) {
    const p = normalizeProfile(d.data(), d.id);
    if (p.role !== 'employee' || p.accountStatus !== 'active' || !p.joiningDate || p.joiningDate > end) continue;
    if (done.has(p.uid)) {
      preview.alreadyClosed.push({ uid: p.uid, name: p.name });
      continue;
    }
    const resolved = resolvePolicy(p.leavePolicyAssignments ?? [], p.employmentType, policies, month);
    if (!resolved) {
      preview.skipped.push({ uid: p.uid, name: p.name, reason: 'No leave policy applies' });
      continue;
    }
    const days = evaluateMonth(
      {
        month,
        today: ctx.today,
        records: recordsByUid.get(p.uid) ?? new Map(),
        leave: leaveByUid.get(p.uid) ?? new Map(),
        joiningDate: p.joiningDate,
      },
      ctx.config,
      ctx.holidays,
    );
    const plan = planMonthClose({
      employeeUid: p.uid,
      month,
      joiningDate: p.joiningDate,
      policyId: resolved.policy.id,
      version: resolved.version,
      prorateFirstMonth: ctx.config.prorateFirstMonth,
      summary: summarizeDays(days),
      entries: entriesByUid.get(p.uid) ?? [],
    });
    preview.rows.push({ ...plan, name: p.name, employeeId: p.employeeId, policyName: resolved.policy.name });
  }
  preview.rows.sort((a, b) => a.name.localeCompare(b.name));
  return preview;
}

/**
 * Closes `month`: commits what previewMonthClose computed (each employee's entries and summary stay in
 * one batch), then moves `lastClosedMonth` with an audit log. Re-running after an interrupted close
 * writes nothing new for employees already closed and only finishes the rest.
 */
export async function closeMonth(
  month: string,
  actorUid: string,
  ctx: { config: OfficeConfig; holidays: HolidayMap; today: string },
): Promise<MonthCloseResult> {
  const preview = await previewMonthClose(month, ctx);
  // Never freeze a month for someone without an accrual: fix their policy first.
  if (preview.skipped.length)
    throw new Error(
      `No leave policy applies to: ${preview.skipped.map((s) => s.name || s.uid).join(', ')}. Assign one, then close the month.`,
    );

  const db = requireDb();
  let batch: WriteOp[] = [];
  for (const row of preview.rows) {
    const g = monthCloseEmployeeOps(row, actorUid);
    if (batch.length + g.length > BATCH_LIMIT) {
      await commitOps(db, batch);
      batch = [];
    }
    batch.push(...g);
  }
  const finish = monthCloseFinishOps({
    month,
    previous: preview.previous,
    employees: preview.rows.length + preview.alreadyClosed.length,
    actorUid,
  });
  if (batch.length + finish.length > BATCH_LIMIT) {
    await commitOps(db, batch);
    batch = [];
  }
  await commitOps(db, [...batch, ...finish]);
  return { month, closed: preview.rows.length, alreadyClosed: preview.alreadyClosed.length, skipped: [] };
}
