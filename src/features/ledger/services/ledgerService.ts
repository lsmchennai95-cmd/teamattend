import { getDocs, query, where } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, requireDb, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { evaluateMonth, summarizeDays, type AttendanceFacts, type HolidayMap } from '@/lib/attendanceRules';
import {
  adjustmentOps,
  commitOps,
  monthCloseEmployeeOps,
  monthCloseFinishOps,
  type WriteOp,
} from '@/lib/firestoreWrites';
import { planMonthClose, type LedgerEntry } from '@/lib/ledger';
import { attendanceFacts, normalizeProfile } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { resolvePolicy } from '@/lib/policies';
import { addMonths, isMonthKey, istMonthKey, monthFirst, monthLast } from '@/lib/time';
import { loadAllPolicies } from '@/features/policies/services/policyService';
import type { Attendance, LeaveDayMarker, LedgerTransaction, MonthlySummary } from '@/types';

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

const BATCH_LIMIT = 450;

/**
 * Closes `month` for every active employee: accrual and late-deduction entries (deterministic ids), any
 * carry-forward adjustment, and the monthly summary, then moves `lastClosedMonth`. Re-running it writes
 * nothing new for employees that already have a summary for the month.
 *
 * Spark plan note: the amounts are computed here, in the admin's browser, from the same pure rules the
 * UI uses. The rules restrict who writes them and their shape, not the arithmetic (docs/SECURITY.md).
 */
export async function closeMonth(
  month: string,
  actorUid: string,
  ctx: { config: OfficeConfig; holidays: HolidayMap; today: string },
): Promise<MonthCloseResult> {
  const current = istMonthKey(new Date());
  const last = ctx.config.lastClosedMonth;
  if (!isMonthKey(month) || month >= current) throw new Error('Only a past month can be closed.');
  if (last && month !== addMonths(last, 1))
    throw new Error(`Close months in order: the next one is ${addMonths(last, 1)}.`);

  const first = monthFirst(month);
  const end = monthLast(month);
  const [users, policies, attendance, markers, ledger, summaries] = await Promise.all([
    getDocs(collectionRef(COLLECTIONS.users)),
    loadAllPolicies(),
    getDocs(
      query(
        collectionRef(COLLECTIONS.attendance),
        where('attendanceDate', '>=', first),
        where('attendanceDate', '<=', end),
      ),
    ),
    getDocs(query(collectionRef(COLLECTIONS.leaveDays), where('date', '>=', first), where('date', '<=', end))),
    getDocs(collectionRef(COLLECTIONS.leaveTransactions)),
    getDocs(query(collectionRef(COLLECTIONS.monthlySummaries), where('month', '==', month))),
  ]);

  const done = new Set(summaries.docs.map((d) => (d.data() as MonthlySummary).employeeUid));
  const recordsByUid = new Map<string, Map<string, AttendanceFacts>>();
  for (const d of attendance.docs) {
    const a = d.data() as Attendance;
    if (!recordsByUid.has(a.employeeUid)) recordsByUid.set(a.employeeUid, new Map());
    recordsByUid.get(a.employeeUid)!.set(a.attendanceDate, attendanceFacts(a));
  }
  const leaveByUid = new Map<string, Map<string, number>>();
  for (const d of markers.docs) {
    const m = d.data() as LeaveDayMarker;
    if (!leaveByUid.has(m.employeeUid)) leaveByUid.set(m.employeeUid, new Map());
    leaveByUid.get(m.employeeUid)!.set(m.date, m.portion);
  }
  const entriesByUid = new Map<string, (LedgerEntry & { id: string })[]>();
  for (const d of ledger.docs) {
    const t = d.data() as LedgerTransaction;
    if (!entriesByUid.has(t.employeeUid)) entriesByUid.set(t.employeeUid, []);
    entriesByUid
      .get(t.employeeUid)!
      .push({ id: d.id, employeeUid: t.employeeUid, month: t.month, type: t.type, amount: t.amount });
  }

  const result: MonthCloseResult = { month, closed: 0, alreadyClosed: 0, skipped: [] };
  const groups: WriteOp[][] = [];
  for (const d of users.docs) {
    const p = normalizeProfile(d.data(), d.id);
    if (p.role !== 'employee' || p.accountStatus !== 'active' || !p.joiningDate || p.joiningDate > end) continue;
    if (done.has(p.uid)) {
      result.alreadyClosed++;
      continue;
    }
    const resolved = resolvePolicy(p.leavePolicyAssignments ?? [], p.employmentType, policies, month);
    if (!resolved) {
      result.skipped.push({ uid: p.uid, name: p.name, reason: 'No leave policy applies' });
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
    groups.push(monthCloseEmployeeOps(plan, actorUid));
    result.closed++;
  }

  // Never freeze a month for someone without an accrual: fix their policy first.
  if (result.skipped.length)
    throw new Error(
      `No leave policy applies to: ${result.skipped.map((s) => s.name || s.uid).join(', ')}. Assign one, then close the month.`,
    );

  // Commit employee groups in batches (each group stays atomic), then move lastClosedMonth.
  const db = requireDb();
  let batch: WriteOp[] = [];
  for (const g of groups) {
    if (batch.length + g.length > BATCH_LIMIT) {
      await commitOps(db, batch);
      batch = [];
    }
    batch.push(...g);
  }
  const finish = monthCloseFinishOps({
    month,
    previous: last,
    employees: result.closed + result.alreadyClosed,
    actorUid,
  });
  if (batch.length + finish.length > BATCH_LIMIT) {
    await commitOps(db, batch);
    batch = [];
  }
  await commitOps(db, [...batch, ...finish]);
  return result;
}
