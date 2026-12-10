/**
 * End-to-end tests of the REAL app functions (services in src/features), not just the rules:
 * recordLeave, cancelLeave, correctAttendance, addAdjustment and closeMonth (including re-runs).
 * They sign in through the Auth emulator and write through the client SDK, so the deployed
 * firestore.rules (loaded by `npm run test:emulator` from firebase.json) judge every write.
 * Run with `npm run test:emulator`. Never touches a live project (demo-* id, emulator hosts).
 */
import { getApps as getAdminApps, initializeApp as initAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminDb, Timestamp } from 'firebase-admin/firestore';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { beforeAll, describe, expect, it } from 'vitest';
import { correctAttendance } from '@/features/attendance/services/attendanceService';
import { cancelLeave, recordLeave, type LeaveContext } from '@/features/leave/services/leaveRecordService';
import { addAdjustment, closeMonth } from '@/features/ledger/services/ledgerService';
import { requireAuth } from '@/lib/firebase';
import { DEFAULT_OFFICE_CONFIG, normalizeOfficeSettings, officeConfigToFirestore } from '@/lib/officeSettings';
import { istDateKey, istInstant } from '@/lib/time';

const PROJECT = 'demo-teamattend';
const PASSWORD = 'Emulator-Only-Pa55!';
const MONTH = '2026-11';

const admin = () => {
  if (!getAdminApps().length) initAdminApp({ projectId: PROJECT });
  return { auth: getAdminAuth(), db: getAdminDb() };
};

async function reset() {
  await fetch(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, {
    method: 'DELETE',
  });
}

const USERS = {
  admin: { uid: 'adminX', email: 'admin.x@example.com', role: 'admin', employmentType: 'Permanent' },
  empA: { uid: 'empA', email: 'emp.a@example.com', role: 'employee', employmentType: 'Permanent' },
  empB: { uid: 'empB', email: 'emp.b@example.com', role: 'employee', employmentType: 'Trainee' },
} as const;

async function signIn(key: keyof typeof USERS): Promise<string> {
  await signOut(requireAuth()).catch(() => undefined);
  const { user } = await signInWithEmailAndPassword(requireAuth(), USERS[key].email, PASSWORD);
  await user.getIdToken(true);
  return user.uid;
}

const policy = (name: string, employmentType: string, version: Record<string, unknown>) => ({
  header: { name, employmentType, status: 'active', latestVersion: 'v1' },
  version: {
    carryForwardEnabled: true,
    maximumCarryForward: null,
    excludeHolidaysFromLeave: true,
    effectiveFrom: '2026-01-01',
    createdBy: 'seed',
    ...version,
  },
});

const day = (uid: string, date: string, inAt: string, outAt: string) => ({
  employeeUid: uid,
  employeeId: `E-${uid}`,
  attendanceDate: date,
  clockInAt: Timestamp.fromDate(istInstant(date, inAt)),
  clockOutAt: Timestamp.fromDate(istInstant(date, outAt)),
  createdAt: Timestamp.fromDate(istInstant(date, inAt)),
});

const config = normalizeOfficeSettings(officeConfigToFirestore(DEFAULT_OFFICE_CONFIG));
const leaveCtx: LeaveContext = { config, holidays: new Map(), excludeHolidays: true };
const closeCtx = () => ({ config, holidays: new Map<string, string>(), today: istDateKey(new Date()) });

const ledgerIds = async () => (await admin().db.collection('leaveTransactions').get()).docs.map((d) => d.id).sort();
const auditActions = async () =>
  (await admin().db.collection('auditLogs').get()).docs.map((d) => d.get('action') as string).sort();

describe('real app functions against the real rules (emulator)', () => {
  let leaveId = '';

  beforeAll(async () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST, 'run via npm run test:emulator').toBeTruthy();
    await reset();
    const { auth, db } = admin();
    for (const u of Object.values(USERS)) {
      await auth.createUser({ uid: u.uid, email: u.email, password: PASSWORD });
      await db.doc(`users/${u.uid}`).set({
        uid: u.uid,
        employeeId: `E-${u.uid}`,
        name: `Name ${u.uid}`,
        email: u.email,
        role: u.role,
        employmentType: u.employmentType,
        // empA joins on Nov 1 so November is the first month to close (months close in order from the
        // earliest joining month); the admin's profile is not an employee and does not count.
        joiningDate: u.uid === 'empB' ? '2026-11-20' : u.uid === 'empA' ? '2026-11-01' : '2026-01-05',
        assignedPolicyId: '',
        accountStatus: 'active',
      });
    }
    await auth.setCustomUserClaims(USERS.admin.uid, { admin: true, role: 'admin' });
    await db.doc('officeSettings/active').set(officeConfigToFirestore(DEFAULT_OFFICE_CONFIG));

    const perm = policy('Permanent', 'Permanent', { monthlyLeaveCredit: 2, allowedLateCount: 1, lateDeduction: 0.5 });
    await db.doc('leavePolicies/perm').set(perm.header);
    await db.doc('leavePolicies/perm/versions/v1').set(perm.version);

    // November for empA: on time, then three late days (start 10:00 + 15 min grace).
    await db.doc('attendance/empA_2026-11-02').set(day('empA', '2026-11-02', '09:55', '19:00'));
    await db.doc('attendance/empA_2026-11-03').set(day('empA', '2026-11-03', '10:30', '19:00'));
    await db.doc('attendance/empA_2026-11-04').set(day('empA', '2026-11-04', '10:20', '19:00'));
    await db.doc('attendance/empA_2026-11-05').set(day('empA', '2026-11-05', '10:40', '19:00'));
  });

  // ---------------------------------------------------------------------------------------------
  it('recordLeave (employee): record with dates, calendar days and leave_used in one batch', async () => {
    await signIn('empA');
    leaveId = await recordLeave(
      {
        employeeUid: 'empA',
        actorUid: 'empA',
        byAdmin: false,
        input: { type: 'Multiple Days', startDate: '2026-11-16', endDate: '2026-11-18', reason: 'Family event' },
      },
      leaveCtx,
    );
    const { db } = admin();
    expect((await db.doc(`leaveRecords/${leaveId}`).get()).data()).toMatchObject({
      duration: 3,
      dates: ['2026-11-16', '2026-11-17', '2026-11-18'],
      status: 'recorded',
    });
    expect((await db.doc('leaveCalendars/empA').get()).get('days')).toEqual({
      '2026-11-16': leaveId,
      '2026-11-17': leaveId,
      '2026-11-18': leaveId,
    });
    expect((await db.doc(`leaveTransactions/${leaveId}_used`).get()).get('amount')).toBe(-3);
  });

  it('recordLeave refuses an overlapping day with a readable message (pre-check), and the rules agree', async () => {
    await expect(
      recordLeave(
        {
          employeeUid: 'empA',
          actorUid: 'empA',
          byAdmin: false,
          input: { type: 'Full Day', startDate: '2026-11-17', endDate: '2026-11-17', reason: '' },
        },
        leaveCtx,
      ),
    ).rejects.toThrow(/already recorded on Nov 17/);
  });

  it('recordLeave refuses a leave longer than 31 calendar days with the limit message', async () => {
    await expect(
      recordLeave(
        {
          employeeUid: 'empA',
          actorUid: 'empA',
          byAdmin: false,
          input: { type: 'Multiple Days', startDate: '2027-01-01', endDate: '2027-02-05', reason: '' },
        },
        leaveCtx,
      ),
    ).rejects.toThrow('One leave entry can cover at most 31 calendar days (27 working days).');
  });

  it('recordLeave accepts the longest leave: 26 working days in one entry', async () => {
    const id = await recordLeave(
      {
        employeeUid: 'empA',
        actorUid: 'empA',
        byAdmin: false,
        input: { type: 'Multiple Days', startDate: '2027-01-01', endDate: '2027-01-30', reason: 'Long trip' },
      },
      leaveCtx,
    );
    const rec = (await admin().db.doc(`leaveRecords/${id}`).get()).data();
    expect(rec?.duration).toBe(26);
    expect(rec?.dates).toHaveLength(26);
    expect((await admin().db.doc(`leaveTransactions/${id}_used`).get()).get('amount')).toBe(-26);
  });

  it('cancelLeave is refused for an employee (rules) and for a short reason (app)', async () => {
    await expect(cancelLeave(leaveId, 'I changed my mind about it', 'empA', '')).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await signIn('admin');
    await expect(cancelLeave(leaveId, 'oops', USERS.admin.uid, '')).rejects.toThrow(/at least 10 characters/);
  });

  // ---------------------------------------------------------------------------------------------
  it('cancelLeave (admin): cancelled, calendar days released, exact reversal, audit log', async () => {
    await cancelLeave(leaveId, 'Employee worked on these days after all', USERS.admin.uid, '');
    const { db } = admin();
    expect((await db.doc(`leaveRecords/${leaveId}`).get()).data()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Employee worked on these days after all',
      updatedBy: USERS.admin.uid,
    });
    const days = (await db.doc('leaveCalendars/empA').get()).get('days') as Record<string, string>;
    expect(Object.keys(days).filter((d) => d.startsWith(MONTH))).toEqual([]);
    expect((await db.doc(`leaveTransactions/${leaveId}_reversal`).get()).data()).toMatchObject({
      type: 'reversal',
      amount: 3,
      refId: leaveId,
    });
    const audit = await db.collection('auditLogs').where('action', '==', 'leave.cancel').get();
    expect(audit.docs[0].data()).toMatchObject({ actorUid: USERS.admin.uid, targetEmployeeUid: 'empA' });
  });

  it('cancelLeave a second time is refused', async () => {
    await expect(cancelLeave(leaveId, 'Cancelling the same leave again', USERS.admin.uid, '')).rejects.toThrow(
      /already cancelled/,
    );
  });

  it('recordLeave (admin for an employee): a released day can be recorded again, audited', async () => {
    const id = await recordLeave(
      {
        employeeUid: 'empA',
        actorUid: USERS.admin.uid,
        byAdmin: true,
        input: {
          type: 'Full Day',
          startDate: '2026-11-17',
          endDate: '2026-11-17',
          reason: 'Sick leave reported by phone',
        },
      },
      leaveCtx,
    );
    const { db } = admin();
    expect((await db.doc(`leaveTransactions/${id}_used`).get()).get('amount')).toBe(-1);
    expect(await auditActions()).toContain('leave.create');
  });

  // ---------------------------------------------------------------------------------------------
  it('correctAttendance: fixes an existing day, appends the correction, audits', async () => {
    await correctAttendance(
      {
        employee: { uid: 'empA', employeeId: 'E-empA' },
        attendanceDate: '2026-11-05',
        clockInAt: istInstant('2026-11-05', '10:05'),
        clockOutAt: istInstant('2026-11-05', '19:00'),
        reason: 'Badge reader was down; arrival confirmed by manager',
      },
      USERS.admin.uid,
    );
    const snap = await admin().db.doc('attendance/empA_2026-11-05').get();
    expect((snap.get('clockInAt') as Timestamp).toDate()).toEqual(istInstant('2026-11-05', '10:05'));
    expect(snap.get('corrections')).toHaveLength(1);
    expect(snap.get('corrections')[0]).toMatchObject({
      by: USERS.admin.uid,
      reason: 'Badge reader was down; arrival confirmed by manager',
    });
  });

  it('correctAttendance: creates a missing day; refuses a short reason or clock-out before clock-in', async () => {
    await correctAttendance(
      {
        employee: { uid: 'empA', employeeId: 'E-empA' },
        attendanceDate: '2026-11-06',
        clockInAt: istInstant('2026-11-06', '10:00'),
        clockOutAt: istInstant('2026-11-06', '19:00'),
        reason: 'Forgot to clock in; present all day',
      },
      USERS.admin.uid,
    );
    expect((await admin().db.doc('attendance/empA_2026-11-06').get()).exists).toBe(true);
    const base = {
      employee: { uid: 'empA', employeeId: 'E-empA' },
      attendanceDate: '2026-11-07',
      clockInAt: istInstant('2026-11-07', '10:00'),
      clockOutAt: istInstant('2026-11-07', '15:00'),
    };
    await expect(correctAttendance({ ...base, reason: 'short' }, USERS.admin.uid)).rejects.toThrow(/10 characters/);
    await expect(
      correctAttendance(
        { ...base, clockOutAt: istInstant('2026-11-07', '09:00'), reason: 'Reason long enough' },
        USERS.admin.uid,
      ),
    ).rejects.toThrow(/after clock-in/);
    expect((await auditActions()).filter((a) => a === 'attendance.correct')).toHaveLength(2);
  });

  // ---------------------------------------------------------------------------------------------
  it('addAdjustment: writes a signed entry with reason and audit; validates input', async () => {
    await addAdjustment(
      { employeeUid: 'empA', month: MONTH, amount: 1.5, reason: 'Compensatory leave for weekend work' },
      USERS.admin.uid,
    );
    const { db } = admin();
    const adj = await db.collection('leaveTransactions').where('type', '==', 'adjustment').get();
    expect(adj.docs.map((d) => d.data())).toEqual([
      expect.objectContaining({ employeeUid: 'empA', month: MONTH, amount: 1.5, createdBy: USERS.admin.uid }),
    ]);
    expect(await auditActions()).toContain('balance.adjust');
    const bad = { employeeUid: 'empA', month: MONTH, reason: 'Compensatory leave again' };
    await expect(addAdjustment({ ...bad, amount: 0.3 }, USERS.admin.uid)).rejects.toThrow(/half-day steps/);
    await expect(addAdjustment({ ...bad, amount: 0 }, USERS.admin.uid)).rejects.toThrow(/non-zero/);
    await expect(addAdjustment({ ...bad, amount: 1, reason: 'short' }, USERS.admin.uid)).rejects.toThrow(
      /10 characters/,
    );
  });

  it('addAdjustment is refused for an employee by the rules', async () => {
    await signIn('empA');
    await expect(
      addAdjustment({ employeeUid: 'empA', month: MONTH, amount: 5, reason: 'Giving myself extra leave' }, 'empA'),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await signIn('admin');
  });

  // ---------------------------------------------------------------------------------------------
  it('closeMonth refuses while an employee has no leave policy, and writes nothing', async () => {
    const before = await ledgerIds();
    await expect(closeMonth(MONTH, USERS.admin.uid, closeCtx())).rejects.toThrow(
      /No leave policy applies to: Name empB/,
    );
    expect(await ledgerIds()).toEqual(before);
    expect((await admin().db.doc('officeSettings/active').get()).get('lastClosedMonth')).toBe('');
  });

  it('closeMonth refuses to start after the earliest joining month', async () => {
    await expect(closeMonth('2026-12', USERS.admin.uid, closeCtx())).rejects.toThrow(/Only a past month/);
    await admin().db.doc('users/empB').update({ joiningDate: '2026-10-15' });
    await expect(closeMonth(MONTH, USERS.admin.uid, closeCtx())).rejects.toThrow(/Close 2026-10 first/);
    await admin().db.doc('users/empB').update({ joiningDate: '2026-11-20' });
  });

  it('closeMonth refuses the current month', async () => {
    await expect(closeMonth(istDateKey(new Date()).slice(0, 7), USERS.admin.uid, closeCtx())).rejects.toThrow(
      /Only a past month/,
    );
  });

  it('closeMonth: accrual, late deduction, summaries and lastClosedMonth, with exact figures', async () => {
    const trainee = policy('Trainee', 'Trainee', { monthlyLeaveCredit: 1, allowedLateCount: 0, lateDeduction: 0.5 });
    await admin().db.doc('leavePolicies/trainee').set(trainee.header);
    await admin().db.doc('leavePolicies/trainee/versions/v1').set(trainee.version);

    const result = await closeMonth(MONTH, USERS.admin.uid, closeCtx());
    expect(result).toEqual({ month: MONTH, closed: 2, alreadyClosed: 0, skipped: [] });

    const { db } = admin();
    const amount = async (id: string) => (await db.doc(`leaveTransactions/${id}`).get()).get('amount');
    // empA: 2 late days after the correction (11-03, 11-04), 1 free → 0.5 deducted.
    expect(await amount('empA_2026-11_accrual')).toBe(2);
    expect(await amount('empA_2026-11_late')).toBe(-0.5);
    // empB joined 2026-11-20 (no proration by default): full credit, no lates.
    expect(await amount('empB_2026-11_accrual')).toBe(1);
    expect(await amount('empB_2026-11_late')).toBe(0);

    // Opening 0 + accrual 2 − late 0.5 + (leave −3, reversal +3, leave −1, adjustment +1.5) = 2.
    expect((await db.doc('monthlySummaries/empA_2026-11').get()).data()).toMatchObject({
      late: 2,
      leaveUsed: 1,
      accrual: 2,
      lateDeduction: 0.5,
      openingBalance: 0,
      closingBalance: 2,
      policyId: 'perm',
      version: 'v1',
      closedBy: USERS.admin.uid,
    });
    expect((await db.doc('monthlySummaries/empB_2026-11').get()).get('closingBalance')).toBe(1);
    expect((await db.doc('officeSettings/active').get()).get('lastClosedMonth')).toBe(MONTH);
    expect(await auditActions()).toContain('month.close');
  });

  it('closeMonth RE-RUN with a stale settings snapshot: clear refusal, nothing written', async () => {
    const before = await ledgerIds();
    const summaries = (await admin().db.collection('monthlySummaries').get()).size;
    await expect(closeMonth(MONTH, USERS.admin.uid, closeCtx())).rejects.toThrow(`${MONTH} is already closed.`);
    expect(await ledgerIds()).toEqual(before);
    expect((await admin().db.collection('monthlySummaries').get()).size).toBe(summaries);
  });

  it('closeMonth RE-RUN after an interrupted close (employee batches landed, final step did not)', async () => {
    // Simulate the final batch never landing: lastClosedMonth still points at the previous month.
    await admin().db.doc('officeSettings/active').update({ lastClosedMonth: '' });
    const before = await ledgerIds();
    const result = await closeMonth(MONTH, USERS.admin.uid, closeCtx());
    expect(result).toEqual({ month: MONTH, closed: 0, alreadyClosed: 2, skipped: [] });
    expect(await ledgerIds()).toEqual(before); // no duplicate accrual or late entries
    expect((await admin().db.doc('officeSettings/active').get()).get('lastClosedMonth')).toBe(MONTH);
  });

  it('after closing: leave in the closed month cannot be cancelled; adjustments still work', async () => {
    const rec = await admin().db.collection('leaveRecords').where('status', '==', 'recorded').get();
    const nov = rec.docs.find((d) => d.get('startDate') === '2026-11-17')!;
    await expect(cancelLeave(nov.id, 'Trying to change a closed month', USERS.admin.uid, MONTH)).rejects.toThrow(
      /2026-11 is closed/,
    );
    await addAdjustment(
      { employeeUid: 'empA', month: MONTH, amount: -0.5, reason: 'Late day found after month close' },
      USERS.admin.uid,
    );
    await signOut(requireAuth());
  });
});
