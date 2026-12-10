import {
  deleteField,
  doc,
  serverTimestamp,
  Timestamp,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import type { DaySummary } from './attendanceRules';
import type { MonthClosePlan } from './ledger';
import { ledgerIds } from './ledger';
import type { LeavePlan } from './leaveRules';
import { officeConfigToFirestore, type OfficeConfig } from './officeSettings';
import type { PolicyAssignment, PolicyVersionInput } from './policies';
import { monthOfKey } from './time';
import type { LeaveType } from '@/types';

/**
 * Write plans: every multi-document change as a list of operations that is committed atomically.
 * Services commit these with `commitOps`; tests/security replays the same plans against the emulator,
 * so the rules are tested against exactly what the app writes. Field sets must match firestore.rules.
 */

export type WriteOp =
  | { op: 'set'; path: string; data: DocumentData; merge?: boolean }
  | { op: 'update'; path: string; data: DocumentData }
  | { op: 'delete'; path: string };

/** Commits operations in one batch (Firestore allows up to 500 writes per batch). */
export async function commitOps(db: Firestore, ops: WriteOp[]): Promise<void> {
  if (ops.length > 500) throw new Error('Too many writes for one batch.');
  const batch = writeBatch(db);
  for (const o of ops) {
    const ref = doc(db, o.path);
    if (o.op === 'set') batch.set(ref, o.data, { merge: o.merge === true });
    else if (o.op === 'update') batch.update(ref, o.data);
    else batch.delete(ref);
  }
  await batch.commit();
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Firestore-style 20-character random id, generated client side so it can be referenced in the same batch. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

/** Removes `undefined` (Firestore rejects it) from a shallow object. */
const defined = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const ts = (d: Date | null): Timestamp | null => (d ? Timestamp.fromDate(d) : null);

// ---------------------------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------------------------

export interface AuditInput {
  actorUid: string;
  action: string;
  targetEmployeeUid?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

export function auditOp(a: AuditInput): { id: string; op: WriteOp } {
  const id = newId();
  return {
    id,
    op: {
      op: 'set',
      path: `auditLogs/${id}`,
      data: defined({
        action: a.action,
        actorUid: a.actorUid,
        targetEmployeeUid: a.targetEmployeeUid ?? null,
        before: a.before ?? null,
        after: a.after ?? null,
        reason: a.reason?.trim() || undefined,
        timestamp: serverTimestamp(),
      }),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------------------------

export const attendancePath = (uid: string, dateKey: string) => `attendance/${uid}_${dateKey}`;

/** Clock-in: raw facts only; the server time is enforced by the rules (`== request.time`). */
export const clockInOps = (p: { uid: string; employeeId: string }, dateKey: string): WriteOp[] => [
  {
    op: 'set',
    path: attendancePath(p.uid, dateKey),
    data: {
      employeeUid: p.uid,
      employeeId: p.employeeId,
      attendanceDate: dateKey,
      clockInAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    },
  },
];

export const clockOutOps = (uid: string, dateKey: string): WriteOp[] => [
  {
    op: 'update',
    path: attendancePath(uid, dateKey),
    data: { clockOutAt: serverTimestamp(), updatedAt: serverTimestamp() },
  },
];

export interface CorrectionInput {
  employeeUid: string;
  employeeId: string;
  attendanceDate: string;
  /** The current document, or null when the admin creates a missing day. */
  existing: { clockInAt?: Timestamp | null; clockOutAt?: Timestamp | null; corrections?: unknown[] } | null;
  clockInAt: Date;
  clockOutAt: Date | null;
  actorUid: string;
  reason: string;
}

/** Admin correction: new times, an appended correction entry and an audit log, all in one batch. */
export function attendanceCorrectionOps(c: CorrectionInput): WriteOp[] {
  const before = { clockInAt: c.existing?.clockInAt ?? null, clockOutAt: c.existing?.clockOutAt ?? null };
  const after = { clockInAt: ts(c.clockInAt), clockOutAt: ts(c.clockOutAt) };
  const reason = c.reason.trim();
  const audit = auditOp({
    actorUid: c.actorUid,
    action: 'attendance.correct',
    targetEmployeeUid: c.employeeUid,
    before: { date: c.attendanceDate, ...before },
    after: { date: c.attendanceDate, ...after },
    reason,
  });
  // serverTimestamp() is not allowed inside arrays, so `at` is the client time; updatedAt is the trusted time.
  const entry = { at: Timestamp.now(), by: c.actorUid, reason, before, after };
  const path = attendancePath(c.employeeUid, c.attendanceDate);
  const common = {
    clockInAt: after.clockInAt,
    clockOutAt: after.clockOutAt,
    updatedAt: serverTimestamp(),
    updatedBy: c.actorUid,
    lastAuditId: audit.id,
  };
  const write: WriteOp = c.existing
    ? { op: 'update', path, data: { ...common, corrections: [...(c.existing.corrections ?? []), entry] } }
    : {
        op: 'set',
        path,
        data: {
          ...common,
          employeeUid: c.employeeUid,
          employeeId: c.employeeId,
          attendanceDate: c.attendanceDate,
          corrections: [entry],
          createdAt: serverTimestamp(),
        },
      };
  return [write, audit.op];
}

// ---------------------------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------------------------

export interface LeaveCreateInput {
  recordId: string;
  employeeUid: string;
  actorUid: string;
  /** Admin entry: needs a reason of 10+ characters and writes an audit log. */
  byAdmin: boolean;
  type: LeaveType;
  plan: LeavePlan;
  session?: 'am' | 'pm';
  reason: string;
}

/**
 * Leave record (with its `dates`) + the days added to the employee's leave calendar + the `leave_used`
 * ledger entry (+ audit for admins), atomically. The calendar write is a merge, so it only adds keys.
 */
export function leaveCreateOps(l: LeaveCreateInput): WriteOp[] {
  const reason = l.reason.trim();
  const audit = l.byAdmin
    ? auditOp({
        actorUid: l.actorUid,
        action: 'leave.create',
        targetEmployeeUid: l.employeeUid,
        after: {
          recordId: l.recordId,
          type: l.type,
          startDate: l.plan.startDate,
          endDate: l.plan.endDate,
          duration: l.plan.duration,
        },
        reason,
      })
    : null;
  const record: WriteOp = {
    op: 'set',
    path: `leaveRecords/${l.recordId}`,
    data: defined({
      employeeUid: l.employeeUid,
      startDate: l.plan.startDate,
      endDate: l.plan.endDate,
      leaveType: l.type,
      duration: l.plan.duration,
      reason,
      status: 'recorded',
      dates: l.plan.days.map((d) => d.date),
      session: l.type === 'Half Day' ? l.session : undefined,
      createdAt: serverTimestamp(),
      createdBy: l.actorUid,
      lastAuditId: audit?.id,
    }),
  };
  const calendar: WriteOp = {
    op: 'set',
    merge: true,
    path: leaveCalendarPath(l.employeeUid),
    data: {
      employeeUid: l.employeeUid,
      lastRecordId: l.recordId,
      days: Object.fromEntries(l.plan.days.map((d) => [d.date, l.recordId])),
    },
  };
  const used: WriteOp = {
    op: 'set',
    path: `leaveTransactions/${ledgerIds.leaveUsed(l.recordId)}`,
    data: {
      employeeUid: l.employeeUid,
      month: monthOfKey(l.plan.startDate),
      type: 'leave_used',
      amount: -l.plan.duration,
      refId: l.recordId,
      createdBy: l.actorUid,
      createdAt: serverTimestamp(),
    },
  };
  return [record, calendar, used, ...(audit ? [audit.op] : [])];
}

export const leaveCalendarPath = (employeeUid: string): string => `leaveCalendars/${employeeUid}`;

export interface LeaveCancelInput {
  recordId: string;
  record: { employeeUid: string; startDate: string; endDate: string; duration: number };
  /** The record's `dates`: released from the employee's leave calendar. */
  dates: string[];
  /** Amount of the record's `leave_used` entry (negative). */
  usedAmount: number;
  actorUid: string;
  reason: string;
}

/** Admin correction of leave: cancel the record, release its calendar days, reverse its ledger entry, audit. */
export function leaveCancelOps(c: LeaveCancelInput): WriteOp[] {
  const reason = c.reason.trim();
  const audit = auditOp({
    actorUid: c.actorUid,
    action: 'leave.cancel',
    targetEmployeeUid: c.record.employeeUid,
    before: { recordId: c.recordId, status: 'recorded', ...c.record },
    after: { recordId: c.recordId, status: 'cancelled' },
    reason,
  });
  return [
    {
      op: 'update',
      path: `leaveRecords/${c.recordId}`,
      data: {
        status: 'cancelled',
        cancelReason: reason,
        updatedAt: serverTimestamp(),
        updatedBy: c.actorUid,
        lastAuditId: audit.id,
      },
    },
    {
      op: 'update',
      path: leaveCalendarPath(c.record.employeeUid),
      data: {
        lastRecordId: c.recordId,
        ...Object.fromEntries(c.dates.map((d) => [`days.${d}`, deleteField()])),
      },
    },
    {
      op: 'set',
      path: `leaveTransactions/${ledgerIds.reversal(c.recordId)}`,
      data: {
        employeeUid: c.record.employeeUid,
        month: monthOfKey(c.record.startDate),
        type: 'reversal',
        amount: -c.usedAmount,
        refId: c.recordId,
        reason,
        createdBy: c.actorUid,
        createdAt: serverTimestamp(),
      },
    },
    audit.op,
  ];
}

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

export function holidayOps(h: { date: string; name: string; active: boolean; actorUid: string }): WriteOp[] {
  const audit = auditOp({
    actorUid: h.actorUid,
    action: 'holiday.save',
    after: { date: h.date, name: h.name.trim(), active: h.active },
  });
  return [
    {
      op: 'set',
      path: `holidays/${h.date}`,
      data: {
        date: h.date,
        name: h.name.trim(),
        active: h.active,
        updatedBy: h.actorUid,
        updatedAt: serverTimestamp(),
      },
    },
    audit.op,
  ];
}

/** Super Admin settings save. `lastClosedMonth` is carried over unchanged (only month close moves it). */
export function officeSettingsOps(s: {
  config: OfficeConfig;
  before: DocumentData | null;
  actorUid: string;
}): WriteOp[] {
  const data = officeConfigToFirestore(s.config);
  const audit = auditOp({ actorUid: s.actorUid, action: 'settings.update', before: s.before, after: data });
  return [
    {
      op: 'set',
      path: 'officeSettings/active',
      data: { ...data, updatedBy: s.actorUid, updatedAt: serverTimestamp(), lastAuditId: audit.id },
    },
    audit.op,
  ];
}

// ---------------------------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------------------------

const versionData = (v: PolicyVersionInput, actorUid: string) => ({
  monthlyLeaveCredit: v.monthlyLeaveCredit,
  allowedLateCount: v.allowedLateCount,
  lateDeduction: v.lateDeduction,
  carryForwardEnabled: v.carryForwardEnabled,
  maximumCarryForward: v.maximumCarryForward,
  excludeHolidaysFromLeave: v.excludeHolidaysFromLeave,
  effectiveFrom: v.effectiveFrom,
  createdBy: actorUid,
  createdAt: serverTimestamp(),
});

export function createPolicyOps(p: {
  policyId: string;
  name: string;
  employmentType: 'Trainee' | 'Permanent';
  version: PolicyVersionInput;
  actorUid: string;
}): WriteOp[] {
  const audit = auditOp({
    actorUid: p.actorUid,
    action: 'policy.create',
    after: { policyId: p.policyId, name: p.name, version: 'v1', ...p.version },
  });
  return [
    {
      op: 'set',
      path: `leavePolicies/${p.policyId}`,
      data: {
        name: p.name.trim(),
        employmentType: p.employmentType,
        status: 'active',
        latestVersion: 'v1',
        createdBy: p.actorUid,
        updatedBy: p.actorUid,
        updatedAt: serverTimestamp(),
        lastAuditId: audit.id,
      },
    },
    { op: 'set', path: `leavePolicies/${p.policyId}/versions/v1`, data: versionData(p.version, p.actorUid) },
    audit.op,
  ];
}

/** Editing a policy = a new immutable version plus a header pointer update, audited. */
export function policyVersionOps(p: {
  policyId: string;
  versionId: string;
  version: PolicyVersionInput;
  before: unknown;
  actorUid: string;
}): WriteOp[] {
  const audit = auditOp({
    actorUid: p.actorUid,
    action: 'policy.version',
    before: p.before,
    after: { policyId: p.policyId, version: p.versionId, ...p.version },
  });
  return [
    {
      op: 'set',
      path: `leavePolicies/${p.policyId}/versions/${p.versionId}`,
      data: versionData(p.version, p.actorUid),
    },
    {
      op: 'update',
      path: `leavePolicies/${p.policyId}`,
      data: { latestVersion: p.versionId, updatedBy: p.actorUid, updatedAt: serverTimestamp(), lastAuditId: audit.id },
    },
    audit.op,
  ];
}

export function policyStatusOps(p: {
  policyId: string;
  status: 'active' | 'inactive';
  before: string;
  actorUid: string;
}): WriteOp[] {
  const audit = auditOp({
    actorUid: p.actorUid,
    action: `policy.${p.status === 'active' ? 'activate' : 'deactivate'}`,
    before: { status: p.before },
    after: { status: p.status },
  });
  return [
    {
      op: 'update',
      path: `leavePolicies/${p.policyId}`,
      data: { status: p.status, updatedBy: p.actorUid, updatedAt: serverTimestamp(), lastAuditId: audit.id },
    },
    audit.op,
  ];
}

export function assignPolicyOps(a: {
  employeeUid: string;
  current: PolicyAssignment[];
  assignment: PolicyAssignment;
  actorUid: string;
}): WriteOp[] {
  const next = [...a.current.filter((x) => x.effectiveFrom !== a.assignment.effectiveFrom), a.assignment].sort((x, y) =>
    x.effectiveFrom.localeCompare(y.effectiveFrom),
  );
  const audit = auditOp({
    actorUid: a.actorUid,
    action: 'policy.assign',
    targetEmployeeUid: a.employeeUid,
    before: a.current,
    after: next,
  });
  return [
    {
      op: 'update',
      path: `users/${a.employeeUid}`,
      data: {
        leavePolicyAssignments: next,
        assignedPolicyId: next[next.length - 1].policyId,
        updatedAt: serverTimestamp(),
        updatedBy: a.actorUid,
      },
    },
    audit.op,
  ];
}

// ---------------------------------------------------------------------------------------------
// Month close
// ---------------------------------------------------------------------------------------------

const summaryData = (p: MonthClosePlan, s: DaySummary, actorUid: string) => ({
  employeeUid: p.employeeUid,
  month: p.month,
  present: s.present,
  late: s.late,
  absent: s.absent,
  halfDay: s.halfDay,
  leaveUsed: p.leaveUsed,
  lateDeduction: p.lateDeduction,
  accrual: p.accrual,
  openingBalance: p.openingBalance,
  closingBalance: p.closingBalance,
  policyId: p.policyId,
  version: p.version,
  closedBy: actorUid,
  closedAt: serverTimestamp(),
});

/** One employee's month-close writes: ledger entries still missing + the summary. */
export function monthCloseEmployeeOps(plan: MonthClosePlan, actorUid: string): WriteOp[] {
  return [
    ...plan.entries.map((e): WriteOp => ({
      op: 'set',
      path: `leaveTransactions/${e.id}`,
      data: defined({
        employeeUid: plan.employeeUid,
        month: plan.month,
        type: e.type,
        amount: e.amount,
        policyId: plan.policyId,
        version: plan.version,
        reason: e.reason,
        createdBy: actorUid,
        createdAt: serverTimestamp(),
      }),
    })),
    {
      op: 'set',
      path: `monthlySummaries/${ledgerIds.summary(plan.employeeUid, plan.month)}`,
      data: summaryData(plan, plan.summary, actorUid),
    },
  ];
}

/** Final month-close write: move `lastClosedMonth` forward, audited. */
export function monthCloseFinishOps(m: {
  month: string;
  previous: string;
  employees: number;
  actorUid: string;
}): WriteOp[] {
  const audit = auditOp({
    actorUid: m.actorUid,
    action: 'month.close',
    before: { lastClosedMonth: m.previous },
    after: { lastClosedMonth: m.month, employees: m.employees },
  });
  return [
    {
      op: 'update',
      path: 'officeSettings/active',
      data: { lastClosedMonth: m.month, updatedBy: m.actorUid, updatedAt: serverTimestamp(), lastAuditId: audit.id },
    },
    audit.op,
  ];
}

/** Signed balance adjustment (e.g. fixing a closed month); the reason is mandatory. */
export function adjustmentOps(a: {
  employeeUid: string;
  month: string;
  amount: number;
  reason: string;
  actorUid: string;
}): WriteOp[] {
  const id = newId();
  const reason = a.reason.trim();
  const audit = auditOp({
    actorUid: a.actorUid,
    action: 'balance.adjust',
    targetEmployeeUid: a.employeeUid,
    after: { month: a.month, amount: a.amount },
    reason,
  });
  return [
    {
      op: 'set',
      path: `leaveTransactions/${id}`,
      data: {
        employeeUid: a.employeeUid,
        month: a.month,
        type: 'adjustment',
        amount: a.amount,
        reason,
        createdBy: a.actorUid,
        createdAt: serverTimestamp(),
      },
    },
    audit.op,
  ];
}
