import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adjustmentOps,
  attendanceCorrectionOps,
  clockInOps,
  clockOutOps,
  commitOps,
  createPolicyOps,
  holidayOps,
  leaveCancelOps,
  leaveCreateOps,
  monthCloseEmployeeOps,
  monthCloseFinishOps,
  officeSettingsOps,
  policyVersionOps,
  type WriteOp,
} from '@/lib/firestoreWrites';
import { planLeave, type LeaveRequest } from '@/lib/leaveRules';
import { planMonthClose } from '@/lib/ledger';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { normalizeVersion } from '@/lib/policies';
import { addDays, addMonths, istDateKey, istInstant, istWeekday, monthOfKey, weekdayOfKey } from '@/lib/time';
import type { LeaveType } from '@/types';
import { buildTestRules } from '../../scripts/test/build-test-rules.mjs';

/**
 * v2 rules tests. Writes go through the same write plans the app commits (src/lib/firestoreWrites.ts).
 *
 * The rules under test are a copy GENERATED from firestore.rules on every run by
 * scripts/test/build-test-rules.mjs (it cannot drift). The copy differs only in a test clock: istNow()
 * adds `__testClock/offset.days`, so the real clock-in / clock-out rules run on a simulated Sunday or
 * holiday on any weekday. It also adds probe paths that call the real helper functions.
 */

let env: RulesTestEnvironment;

const REAL_TODAY = istDateKey(new Date());
/** The suite's "today": the real IST date, moved to Monday when it is a Sunday, so no test is skipped. */
const BASE_OFFSET = istWeekday(new Date()) === 0 ? 1 : 0;
const TODAY = addDays(REAL_TODAY, BASE_OFFSET);
const YESTERDAY = addDays(TODAY, -1);
const THIS_MONTH = monthOfKey(TODAY);
const setClock = (date: string) =>
  seed((db) =>
    setDoc(doc(db, '__testClock', 'offset'), {
      days: Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${REAL_TODAY}T00:00:00Z`)) / 86_400_000),
    }),
  );
/** First date on or after `from` that falls on `weekday` (0 = Sunday). */
const nextWeekday = (from: string, weekday: number) => {
  let d = from;
  while (weekdayOfKey(d) !== weekday) d = addDays(d, 1);
  return d;
};
const LAST_MONTH = addMonths(THIS_MONTH, -1);

const SUPER = { uid: 'super1', token: { admin: true, role: 'super_admin', email: 'super@example.com' } };
const ADMIN = { uid: 'admin1', token: { admin: true, role: 'admin', email: 'admin@example.com' } };
const POLICY_ADMIN = {
  uid: 'padmin',
  token: { admin: true, role: 'admin', perms: ['policies'], email: 'p@example.com' },
};
const EMP = { uid: 'emp1', token: { email: 'emp1@example.com' } };
const OTHER = { uid: 'emp2', token: { email: 'emp2@example.com' } };

const profile = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  employeeId: `E-${uid}`,
  name: `User ${uid}`,
  email: `${uid}@example.com`,
  role: 'employee',
  employmentType: 'Trainee',
  joiningDate: '2026-01-01',
  assignedPolicyId: '',
  accountStatus: 'active',
  ...extra,
});

const as = (u: { uid: string; token: Record<string, unknown> }): Firestore =>
  env.authenticatedContext(u.uid, u.token).firestore() as unknown as Firestore;
const seed = (fn: (db: Firestore) => Promise<unknown>) =>
  env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore() as unknown as Firestore).then(() => undefined));
const commit = (db: Firestore, ops: WriteOp[]) => commitOps(db, ops);
const without = (ops: WriteOp[], prefix: string) => ops.filter((o) => !o.path.startsWith(prefix));

beforeAll(async () => {
  const rules = buildTestRules(readFileSync('firestore.rules', 'utf8'));
  env = await initializeTestEnvironment({ projectId: 'demo-teamattend-v2', firestore: { rules } });
});
afterAll(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await setClock(TODAY);
  await seed(async (db) => {
    for (const u of [SUPER, ADMIN, POLICY_ADMIN])
      await setDoc(doc(db, 'users', u.uid), profile(u.uid, { role: u.token.role }));
    await setDoc(doc(db, 'users', EMP.uid), profile(EMP.uid));
    await setDoc(doc(db, 'users', OTHER.uid), profile(OTHER.uid));
  });
});

// -------------------------------------------------------------------------------------------------
describe('date helpers inside the rules (probes)', () => {
  it('isSunday: 2026-12-13 is a Sunday', () => assertSucceeds(getDoc(doc(as(EMP), '__probeSunday', '2026-12-13'))));
  it('isSunday: Saturday 2026-12-12 and Monday 2026-12-14 are not', async () => {
    await assertFails(getDoc(doc(as(EMP), '__probeSunday', '2026-12-12')));
    await assertFails(getDoc(doc(as(EMP), '__probeSunday', '2026-12-14')));
  });
  it('isSunday: across a year boundary (2028-01-02 is a Sunday)', () =>
    assertSucceeds(getDoc(doc(as(EMP), '__probeSunday', '2028-01-02'))));
  it('istToday matches the IST date computed by src/lib/time', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), '__probeToday', TODAY)));
    await assertFails(getDoc(doc(as(EMP), '__probeToday', YESTERDAY)));
  });
  it('isHoliday: active holiday yes, inactive or missing no, legacy doc without `active` yes', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'holidays', '2026-12-25'), { date: '2026-12-25', name: 'Christmas', active: true });
      await setDoc(doc(db, 'holidays', '2026-12-26'), { date: '2026-12-26', name: 'Off', active: false });
      await setDoc(doc(db, 'holidays', '2026-12-31'), { date: '2026-12-31', name: 'Legacy' });
    });
    await assertSucceeds(getDoc(doc(as(EMP), '__probeHoliday', '2026-12-25')));
    await assertFails(getDoc(doc(as(EMP), '__probeHoliday', '2026-12-26')));
    await assertFails(getDoc(doc(as(EMP), '__probeHoliday', '2026-12-27')));
    await assertSucceeds(getDoc(doc(as(EMP), '__probeHoliday', '2026-12-31')));
  });
});

// -------------------------------------------------------------------------------------------------
describe('real clock-in / clock-out rules at a simulated date (generated test copy)', () => {
  const me = { uid: EMP.uid, employeeId: `E-${EMP.uid}` };
  const SUNDAY = nextWeekday(addDays(TODAY, 1), 0);
  const SATURDAY = addDays(SUNDAY, -1);
  const MONDAY = addDays(SUNDAY, 1);

  it('the test clock works: on a simulated Saturday, clock-in for that Saturday succeeds', async () => {
    await setClock(SATURDAY);
    await assertSucceeds(commit(as(EMP), clockInOps(me, SATURDAY)));
  });
  it('refuses clock-in on a Sunday (the real isClockIn rule)', async () => {
    await setClock(SUNDAY);
    await assertFails(commit(as(EMP), clockInOps(me, SUNDAY)));
  });
  it('refuses clock-in on an active holiday; allows it once the holiday is retired', async () => {
    await setClock(MONDAY);
    await seed((db) => setDoc(doc(db, 'holidays', MONDAY), { date: MONDAY, name: 'Test holiday', active: true }));
    await assertFails(commit(as(EMP), clockInOps(me, MONDAY)));
    await seed((db) => updateDoc(doc(db, 'holidays', MONDAY), { active: false }));
    await assertSucceeds(commit(as(EMP), clockInOps(me, MONDAY)));
  });
  it('refuses backdating: on Monday, clock-in for Saturday', async () => {
    await setClock(MONDAY);
    await assertFails(commit(as(EMP), clockInOps(me, SATURDAY)));
  });
  it('clock-out is refused the next day and allowed on the same day', async () => {
    await setClock(SATURDAY);
    await commit(as(EMP), clockInOps(me, SATURDAY));
    await setClock(MONDAY);
    await assertFails(commit(as(EMP), clockOutOps(EMP.uid, SATURDAY)));
    await setClock(SATURDAY);
    await assertSucceeds(commit(as(EMP), clockOutOps(EMP.uid, SATURDAY)));
  });
  it('isSunday agrees with src/lib/time for 60 consecutive days', async () => {
    for (let i = 0; i < 60; i++) {
      const d = addDays(TODAY, i);
      const read = getDoc(doc(as(EMP), '__probeSunday', d));
      await (weekdayOfKey(d) === 0 ? assertSucceeds(read) : assertFails(read));
    }
  });
  it('isOpenDate follows lastClosedMonth', async () => {
    await seed((db) => setDoc(doc(db, 'officeSettings', 'active'), { lastClosedMonth: '2026-11' }));
    await assertFails(getDoc(doc(as(EMP), '__probeOpenDate', '2026-11-30')));
    await assertSucceeds(getDoc(doc(as(EMP), '__probeOpenDate', '2026-12-01')));
  });
});

// -------------------------------------------------------------------------------------------------
describe('clock-in (trusted time, raw facts)', () => {
  const me = { uid: EMP.uid, employeeId: `E-${EMP.uid}` };

  it('lets an active employee clock in today with server time', () =>
    assertSucceeds(commit(as(EMP), clockInOps(me, TODAY))));
  it('lets an admin clock in for themselves', () =>
    assertSucceeds(commit(as(ADMIN), clockInOps({ uid: ADMIN.uid, employeeId: `E-${ADMIN.uid}` }, TODAY))));
  it('refuses a second clock-in the same day', async () => {
    await commit(as(EMP), clockInOps(me, TODAY));
    await assertFails(commit(as(EMP), clockInOps(me, TODAY)));
  });
  it('refuses clock-in on an active holiday', async () => {
    await seed((db) => setDoc(doc(db, 'holidays', TODAY), { date: TODAY, name: 'Test holiday', active: true }));
    await assertFails(commit(as(EMP), clockInOps(me, TODAY)));
  });
  it('allows clock-in when the holiday was retired (active: false)', async () => {
    await seed((db) => setDoc(doc(db, 'holidays', TODAY), { date: TODAY, name: 'Retired', active: false }));
    await assertSucceeds(commit(as(EMP), clockInOps(me, TODAY)));
  });
  it('refuses yesterday and tomorrow', async () => {
    await assertFails(commit(as(EMP), clockInOps(me, YESTERDAY)));
    await assertFails(commit(as(EMP), clockInOps(me, addDays(TODAY, 1))));
  });
  it('refuses a client-supplied clock-in time', () =>
    assertFails(
      setDoc(doc(as(EMP), 'attendance', `${EMP.uid}_${TODAY}`), {
        employeeUid: EMP.uid,
        employeeId: me.employeeId,
        attendanceDate: TODAY,
        clockInAt: Timestamp.now(),
        createdAt: serverTimestamp(),
      }),
    ));
  it('refuses a mismatched employeeId, an extra field, or another employee', async () => {
    const [op] = clockInOps(me, TODAY) as [Extract<WriteOp, { op: 'set' }>];
    await assertFails(setDoc(doc(as(EMP), op.path), { ...op.data, employeeId: 'E-someone' }));
    await assertFails(setDoc(doc(as(EMP), op.path), { ...op.data, clockInSource: 'mobile' }));
    await assertFails(commit(as(EMP), clockInOps({ uid: OTHER.uid, employeeId: `E-${OTHER.uid}` }, TODAY)));
  });
  it('refuses a stored derived value that is out of range (legacy fields are shape-checked)', async () => {
    const [op] = clockInOps(me, TODAY) as [Extract<WriteOp, { op: 'set' }>];
    await assertFails(setDoc(doc(as(EMP), op.path), { ...op.data, workingMinutes: 480 }));
  });
  it('refuses inactive employees and accounts without a profile', async () => {
    await seed((db) => updateDoc(doc(db, 'users', EMP.uid), { accountStatus: 'inactive' }));
    await assertFails(commit(as(EMP), clockInOps(me, TODAY)));
    await assertFails(commit(as({ uid: 'ghost', token: {} }), clockInOps({ uid: 'ghost', employeeId: 'X' }, TODAY)));
  });
});

// -------------------------------------------------------------------------------------------------
describe('clock-out', () => {
  const me = { uid: EMP.uid, employeeId: `E-${EMP.uid}` };
  const seedOpenDay = (date: string, uid = EMP.uid) =>
    seed((db) =>
      setDoc(doc(db, 'attendance', `${uid}_${date}`), {
        employeeUid: uid,
        employeeId: `E-${uid}`,
        attendanceDate: date,
        clockInAt: Timestamp.fromDate(istInstant(date, '10:05')),
        createdAt: Timestamp.fromDate(istInstant(date, '10:05')),
      }),
    );

  it('lets the owner clock out once on the same IST day', async () => {
    await seedOpenDay(TODAY);
    await assertSucceeds(commit(as(EMP), clockOutOps(EMP.uid, TODAY)));
    await assertFails(commit(as(EMP), clockOutOps(EMP.uid, TODAY)));
  });
  it('refuses clock-out before clock-in (no record)', () => assertFails(commit(as(EMP), clockOutOps(EMP.uid, TODAY))));
  it('refuses clock-out on a later day (record from yesterday)', async () => {
    await seedOpenDay(YESTERDAY);
    await assertFails(commit(as(EMP), clockOutOps(EMP.uid, YESTERDAY)));
  });
  it('refuses a client-supplied clock-out time', async () => {
    await seedOpenDay(TODAY);
    await assertFails(updateDoc(doc(as(EMP), 'attendance', `${EMP.uid}_${TODAY}`), { clockOutAt: Timestamp.now() }));
  });
  it('refuses an employee editing clock-in after submission, or uid/date', async () => {
    await seedOpenDay(TODAY);
    const ref = doc(as(EMP), 'attendance', `${EMP.uid}_${TODAY}`);
    await assertFails(updateDoc(ref, { clockInAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { employeeUid: OTHER.uid }));
    await assertFails(updateDoc(ref, { attendanceDate: YESTERDAY }));
  });
  it("refuses clocking out someone else's day", async () => {
    await seedOpenDay(TODAY, OTHER.uid);
    await assertFails(commit(as(EMP), clockOutOps(OTHER.uid, TODAY)));
  });
  it('full flow with the app plans: in, out', async () => {
    await assertSucceeds(commit(as(EMP), clockInOps(me, TODAY)));
    await assertSucceeds(commit(as(EMP), clockOutOps(EMP.uid, TODAY)));
  });
});

// -------------------------------------------------------------------------------------------------
describe('attendance corrections (admin, reason + audit in the same batch)', () => {
  const existing = {
    clockInAt: Timestamp.fromDate(istInstant(YESTERDAY, '10:40')),
    clockOutAt: null,
    corrections: [] as unknown[],
  };
  beforeEach(() =>
    seed((db) =>
      setDoc(doc(db, 'attendance', `${EMP.uid}_${YESTERDAY}`), {
        employeeUid: EMP.uid,
        employeeId: `E-${EMP.uid}`,
        attendanceDate: YESTERDAY,
        clockInAt: existing.clockInAt,
        createdAt: existing.clockInAt,
      }),
    ),
  );
  const ops = (
    actor: string,
    reason = 'Forgot to clock out; confirmed by manager',
    overrides: Partial<Parameters<typeof attendanceCorrectionOps>[0]> = {},
  ) =>
    attendanceCorrectionOps({
      employeeUid: EMP.uid,
      employeeId: `E-${EMP.uid}`,
      attendanceDate: YESTERDAY,
      existing,
      clockInAt: istInstant(YESTERDAY, '10:00'),
      clockOutAt: istInstant(YESTERDAY, '19:00'),
      actorUid: actor,
      reason,
      ...overrides,
    });

  it('lets an admin correct with a reason and an audit log', () => assertSucceeds(commit(as(ADMIN), ops(ADMIN.uid))));
  it('refuses a correction without the audit log in the batch', () =>
    assertFails(commit(as(ADMIN), without(ops(ADMIN.uid), 'auditLogs/'))));
  it('refuses a reason shorter than 10 characters', () => assertFails(commit(as(ADMIN), ops(ADMIN.uid, 'late'))));
  it('refuses clock-out before clock-in', () =>
    assertFails(commit(as(ADMIN), ops(ADMIN.uid, undefined, { clockOutAt: istInstant(YESTERDAY, '09:00') }))));
  it('refuses changing uid or date in a correction', async () => {
    const [write, audit] = ops(ADMIN.uid) as [Extract<WriteOp, { op: 'update' }>, WriteOp];
    await assertFails(commit(as(ADMIN), [{ ...write, data: { ...write.data, attendanceDate: TODAY } }, audit]));
  });
  it('refuses an employee correcting their own record', () => assertFails(commit(as(EMP), ops(EMP.uid))));
  it('lets an admin create a missing day with reason + audit', () =>
    assertSucceeds(
      commit(as(ADMIN), ops(ADMIN.uid, undefined, { attendanceDate: addDays(YESTERDAY, -1), existing: null })),
    ));
  it('refuses rewriting an earlier correction entry', async () => {
    await commit(as(ADMIN), ops(ADMIN.uid));
    const current = (await getDoc(doc(as(ADMIN), 'attendance', `${EMP.uid}_${YESTERDAY}`))).data() as typeof existing;
    const tampered = {
      ...current,
      corrections: [{ ...(current.corrections[0] as object), reason: 'Rewritten history entry' }],
    };
    const [write, audit] = ops(ADMIN.uid, 'Second fix after HR review', { existing: tampered }) as [
      Extract<WriteOp, { op: 'update' }>,
      WriteOp,
    ];
    await assertFails(commit(as(ADMIN), [write, audit]));
  });
  it('keeps earlier corrections: a second correction appends', async () => {
    await commit(as(ADMIN), ops(ADMIN.uid));
    const snap = await getDoc(doc(as(ADMIN), 'attendance', `${EMP.uid}_${YESTERDAY}`));
    const current = snap.data() as typeof existing;
    await assertSucceeds(
      commit(
        as(ADMIN),
        ops(ADMIN.uid, 'Second fix after HR review', { existing: current, clockOutAt: istInstant(YESTERDAY, '18:30') }),
      ),
    );
  });
});

// -------------------------------------------------------------------------------------------------
describe('leave: records, leave calendar, ledger (both paths)', () => {
  const plan = (type: LeaveType, startDate: string, endDate?: string) =>
    planLeave({ type, startDate, endDate, excludeHolidays: true } as LeaveRequest, DEFAULT_OFFICE_CONFIG, new Map());
  let seq = 0;
  const leaveOps = (actor: string, employeeUid: string, type: LeaveType, start: string, end?: string, reason = '') =>
    leaveCreateOps({
      recordId: `rec${++seq}`,
      employeeUid,
      actorUid: actor,
      byAdmin: actor !== employeeUid,
      type,
      plan: plan(type, start, end),
      reason,
    });
  const ADMIN_REASON = 'Medical leave reported by phone';

  it('lets an employee record a full day (setting defaults to on)', () =>
    assertSucceeds(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05'))));
  it('lets an employee record a half day', () =>
    assertSucceeds(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Half Day', '2027-01-05'))));
  it('LONGEST LEAVE: a full month, 26 working days in one entry (employee path)', async () => {
    // 2027-01-01 (Fri) .. 2027-01-30 (Sat): 30 calendar days, 4 Sundays skipped = 26 leave days.
    const ops = leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-01', '2027-01-30');
    expect(ops[0].op === 'set' && ops[0].data.duration).toBe(26);
    expect(ops).toHaveLength(3); // record + calendar + ledger entry, whatever the length
    await assertSucceeds(commit(as(EMP), ops));
  });
  it('LONGEST LEAVE: 27 leave days over 31 calendar days, admin path with audit', async () => {
    // 2027-03-01 (Mon) .. 2027-03-31 (Wed): 4 Sundays skipped = 27 leave days.
    const ops = leaveOps(ADMIN.uid, EMP.uid, 'Multiple Days', '2027-03-01', '2027-03-31', ADMIN_REASON);
    expect(ops[0].op === 'set' && ops[0].data.duration).toBe(27);
    await assertSucceeds(commit(as(ADMIN), ops));
  });
  it('refuses a span over 31 calendar days even if the client skips its own check', async () => {
    const ops = leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-01', '2027-01-30').map((o) =>
      o.op === 'set' && o.path.startsWith('leaveRecords/') ? { ...o, data: { ...o.data, endDate: '2027-02-02' } } : o,
    );
    await assertFails(commit(as(EMP), ops));
  });
  it('refuses a duplicate day', async () => {
    await commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05'));
    await assertFails(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05')));
  });
  it('refuses an overlapping range (employee and admin)', async () => {
    await commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-04', '2027-01-08'));
    await assertFails(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-07', '2027-01-12')));
    await assertFails(
      commit(as(ADMIN), leaveOps(ADMIN.uid, EMP.uid, 'Full Day', '2027-01-06', undefined, ADMIN_REASON)),
    );
  });
  it('allows non-overlapping leave next to existing leave (calendar merges)', async () => {
    await commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-04', '2027-01-06'));
    await assertSucceeds(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-07', '2027-01-09')));
  });
  it('refuses leave for another employee', () =>
    assertFails(commit(as(EMP), leaveOps(EMP.uid, OTHER.uid, 'Full Day', '2027-01-05'))));
  it('refuses a record without its calendar days, or without the ledger entry', async () => {
    await assertFails(
      commit(as(EMP), without(leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05'), 'leaveCalendars/')),
    );
    await assertFails(
      commit(as(EMP), without(leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-06'), 'leaveTransactions/')),
    );
  });
  it('refuses calendar days on their own (no new record in the batch)', () =>
    assertFails(
      setDoc(doc(as(EMP), 'leaveCalendars', EMP.uid), {
        employeeUid: EMP.uid,
        lastRecordId: 'x',
        days: { '2027-01-05': 'x' },
      }),
    ));
  it('refuses employee entry when employeesCanRecordOwnLeave is false; admins still can', async () => {
    await seed((db) => setDoc(doc(db, 'officeSettings', 'active'), { employeesCanRecordOwnLeave: false }));
    await assertFails(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05')));
    await assertSucceeds(
      commit(as(ADMIN), leaveOps(ADMIN.uid, EMP.uid, 'Full Day', '2027-01-05', undefined, ADMIN_REASON)),
    );
  });
  it('refuses admin entry without an audit log or with a short reason', async () => {
    await assertFails(
      commit(
        as(ADMIN),
        without(leaveOps(ADMIN.uid, EMP.uid, 'Full Day', '2027-01-05', undefined, ADMIN_REASON), 'auditLogs/'),
      ),
    );
    await assertFails(commit(as(ADMIN), leaveOps(ADMIN.uid, EMP.uid, 'Full Day', '2027-01-06', undefined, 'sick')));
  });
  it('refuses leave in a closed month', async () => {
    await seed((db) => setDoc(doc(db, 'officeSettings', 'active'), { lastClosedMonth: '2027-01' }));
    await assertFails(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05')));
  });
  it('refuses employees editing or deleting leave, or releasing their own calendar days', async () => {
    const ops = leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05');
    await commit(as(EMP), ops);
    const recordId = ops[0].path.split('/')[1];
    await assertFails(updateDoc(doc(as(EMP), 'leaveRecords', recordId), { reason: 'changed' }));
    await assertFails(deleteDoc(doc(as(EMP), 'leaveRecords', recordId)));
    await assertFails(deleteDoc(doc(as(EMP), 'leaveCalendars', EMP.uid)));
    await assertFails(
      setDoc(doc(as(EMP), 'leaveCalendars', EMP.uid), { employeeUid: EMP.uid, lastRecordId: recordId, days: {} }),
    );
  });
  it('lets an admin cancel with a reason (days released, charge reversed) and re-enter the day', async () => {
    const ops = leaveOps(EMP.uid, EMP.uid, 'Multiple Days', '2027-01-04', '2027-01-05');
    await commit(as(EMP), ops);
    const recordId = ops[0].path.split('/')[1];
    const cancel = (dates: string[]) =>
      leaveCancelOps({
        recordId,
        record: { employeeUid: EMP.uid, startDate: '2027-01-04', endDate: '2027-01-05', duration: 2 },
        dates,
        usedAmount: -2,
        actorUid: ADMIN.uid,
        reason: 'Entered by mistake; employee was present',
      });
    await assertFails(commit(as(ADMIN), without(cancel(['2027-01-04', '2027-01-05']), 'auditLogs/')));
    await assertFails(commit(as(ADMIN), cancel(['2027-01-04']))); // must release every day of the record
    await assertSucceeds(commit(as(ADMIN), cancel(['2027-01-04', '2027-01-05'])));
    await assertSucceeds(commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-04')));
  });
  it('refuses an admin releasing calendar days of a record that is not being cancelled', async () => {
    const ops = leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05');
    await commit(as(EMP), ops);
    const recordId = ops[0].path.split('/')[1];
    await assertFails(updateDoc(doc(as(ADMIN), 'leaveCalendars', EMP.uid), { lastRecordId: recordId, days: {} }));
  });
  it('lets the owner read own calendar and records; not another employee', async () => {
    await commit(as(OTHER), leaveOps(OTHER.uid, OTHER.uid, 'Full Day', '2027-01-05'));
    await commit(as(EMP), leaveOps(EMP.uid, EMP.uid, 'Full Day', '2027-01-05'));
    await assertSucceeds(getDoc(doc(as(EMP), 'leaveCalendars', EMP.uid)));
    await assertFails(getDoc(doc(as(EMP), 'leaveCalendars', OTHER.uid)));
    await assertFails(getDocs(query(collection(as(EMP), 'leaveRecords'), where('employeeUid', '==', OTHER.uid))));
  });
});

// -------------------------------------------------------------------------------------------------
describe('forged ledger entries (amount must equal the leave days in the same batch)', () => {
  const ADMIN_REASON = 'Correction approved by HR';
  const plan5 = () =>
    planLeave(
      { type: 'Multiple Days', startDate: '2027-01-04', endDate: '2027-01-08', excludeHolidays: true },
      DEFAULT_OFFICE_CONFIG,
      new Map(),
    );
  const ops5 = (recordId = 'forge1') =>
    leaveCreateOps({
      recordId,
      employeeUid: EMP.uid,
      actorUid: EMP.uid,
      byAdmin: false,
      type: 'Multiple Days',
      plan: plan5(),
      reason: '',
    });
  /** Applies `fn` to the data of the one op whose path starts with `prefix`. */
  const tamper = (ops: WriteOp[], prefix: string, fn: (d: Record<string, unknown>) => Record<string, unknown>) =>
    ops.map((o) => (o.op !== 'delete' && o.path.startsWith(prefix) ? { ...o, data: fn({ ...o.data }) } : o));
  const ledger = (id: string, data: Record<string, unknown>) =>
    setDoc(doc(as(EMP), 'leaveTransactions', id), {
      employeeUid: EMP.uid,
      month: '2027-01',
      createdBy: EMP.uid,
      createdAt: serverTimestamp(),
      ...data,
    });

  it('control: the untampered 5-day batch succeeds', () => assertSucceeds(commit(as(EMP), ops5())));
  it('leave_used amount smaller than the 5 leave days', () =>
    assertFails(
      commit(
        as(EMP),
        tamper(ops5(), 'leaveTransactions/', (d) => ({ ...d, amount: -2 })),
      ),
    ));
  it('leave_used amount of zero or positive', async () => {
    await assertFails(
      commit(
        as(EMP),
        tamper(ops5(), 'leaveTransactions/', (d) => ({ ...d, amount: 0 })),
      ),
    );
    await assertFails(
      commit(
        as(EMP),
        tamper(ops5(), 'leaveTransactions/', (d) => ({ ...d, amount: 5 })),
      ),
    );
  });
  it('record duration AND ledger amount lowered to 2 while 5 days are listed and locked', () =>
    assertFails(
      commit(
        as(EMP),
        tamper(
          tamper(ops5(), 'leaveRecords/', (d) => ({ ...d, duration: 2 })),
          'leaveTransactions/',
          (d) => ({ ...d, amount: -2 }),
        ),
      ),
    ));
  it('record lists 2 dates and charges 2, but the range covers 5 days and 5 are locked', () =>
    assertFails(
      commit(
        as(EMP),
        tamper(
          tamper(ops5(), 'leaveRecords/', (d) => ({ ...d, duration: 2, dates: ['2027-01-04', '2027-01-08'] })),
          'leaveTransactions/',
          (d) => ({ ...d, amount: -2 }),
        ),
      ),
    ));
  it('calendar locks fewer days than the record lists', () =>
    assertFails(
      commit(
        as(EMP),
        tamper(ops5(), 'leaveCalendars/', (d) => ({ ...d, days: { '2027-01-04': 'forge1', '2027-01-08': 'forge1' } })),
      ),
    ));
  it('calendar locks an extra day the record does not charge', () =>
    assertFails(
      commit(
        as(EMP),
        tamper(ops5(), 'leaveCalendars/', (d) => ({
          ...d,
          days: { ...(d.days as Record<string, string>), '2027-01-09': 'forge1' },
        })),
      ),
    ));
  it('a second leave_used entry for an existing record (double charge or refund)', async () => {
    await commit(as(EMP), ops5('forge2'));
    await assertFails(ledger('forge2_used2', { type: 'leave_used', amount: 5, refId: 'forge2' }));
    await assertFails(ledger('forge2_used', { type: 'leave_used', amount: -1, refId: 'forge2' }));
  });
  it('a leave_used entry with no leave record in the batch', () =>
    assertFails(ledger('ghost_used', { type: 'leave_used', amount: 3, refId: 'ghost' })));
  it('employee writes an accrual, a late deduction, an adjustment or a reversal', async () => {
    await assertFails(ledger(`${EMP.uid}_2027-01_accrual`, { type: 'accrual', amount: 10 }));
    await assertFails(ledger(`${EMP.uid}_2027-01_late`, { type: 'late_deduction', amount: 0 }));
    await assertFails(ledger('adj-forged', { type: 'adjustment', amount: 5, reason: 'I deserve more leave days' }));
    await commit(as(EMP), ops5('forge3'));
    await assertFails(ledger('forge3_reversal', { type: 'reversal', amount: 5, refId: 'forge3' }));
  });
  it('admin: accrual must be non-negative and use its deterministic id', async () => {
    const admin = (id: string, data: Record<string, unknown>) =>
      commit(as(ADMIN), [
        {
          op: 'set',
          path: `leaveTransactions/${id}`,
          data: { employeeUid: EMP.uid, month: '2026-11', createdBy: ADMIN.uid, createdAt: serverTimestamp(), ...data },
        },
      ]);
    await assertFails(admin(`${EMP.uid}_2026-11_accrual`, { type: 'accrual', amount: -1 }));
    await assertFails(admin('random-id', { type: 'accrual', amount: 1 }));
    await assertFails(admin(`${EMP.uid}_2026-10_accrual`, { type: 'accrual', amount: 1 }));
    await assertFails(admin(`${EMP.uid}_2026-11_late`, { type: 'late_deduction', amount: 1 }));
    await assertSucceeds(admin(`${EMP.uid}_2026-11_accrual`, { type: 'accrual', amount: 1 }));
    await assertFails(admin(`${EMP.uid}_2026-11_accrual`, { type: 'accrual', amount: 2 })); // never rewritten
  });
  it('admin: adjustment needs a reason of 10+ characters; amount within bounds', async () => {
    const adj = (amount: number, reason: string) =>
      commit(as(ADMIN), adjustmentOps({ employeeUid: EMP.uid, month: '2026-11', amount, reason, actorUid: ADMIN.uid }));
    await assertFails(adj(1, 'short'));
    await assertFails(adj(100, ADMIN_REASON));
    await assertSucceeds(adj(1.5, ADMIN_REASON));
  });
  it('admin: a reversal must refund exactly the leave_used amount', async () => {
    await commit(as(EMP), ops5('forge4'));
    const cancel = leaveCancelOps({
      recordId: 'forge4',
      record: { employeeUid: EMP.uid, startDate: '2027-01-04', endDate: '2027-01-08', duration: 5 },
      dates: plan5().days.map((d) => d.date),
      usedAmount: -5,
      actorUid: ADMIN.uid,
      reason: 'Employee came to work after all',
    });
    await assertFails(
      commit(
        as(ADMIN),
        tamper(cancel, 'leaveTransactions/', (d) => ({ ...d, amount: 9 })),
      ),
    );
    await assertSucceeds(commit(as(ADMIN), cancel));
  });
});

// -------------------------------------------------------------------------------------------------
describe('ledger, month close and summaries', () => {
  const version = normalizeVersion('v1', { monthlyLeaveCredit: 1, allowedLateCount: 2, lateDeduction: 0.5 });
  const summary = {
    present: 20,
    late: 3,
    absent: 0,
    halfDay: 0,
    onLeave: 0,
    holidays: 4,
    lateMinutes: 45,
    workingMinutes: 9000,
  };
  const closePlan = (uid: string) =>
    planMonthClose({
      employeeUid: uid,
      month: LAST_MONTH,
      joiningDate: '2026-01-01',
      policyId: 'trainee-default',
      version,
      prorateFirstMonth: false,
      summary,
      entries: [],
    });
  const finish = (actor: string, month = LAST_MONTH) =>
    monthCloseFinishOps({ month, previous: '', employees: 1, actorUid: actor });
  beforeEach(() => seed((db) => setDoc(doc(db, 'officeSettings', 'active'), { lastClosedMonth: '' })));

  it('lets an admin close the previous month (entries + summary + settings, audited)', async () => {
    await assertSucceeds(
      commit(as(ADMIN), [...monthCloseEmployeeOps(closePlan(EMP.uid), ADMIN.uid), ...finish(ADMIN.uid)]),
    );
    const late = await getDoc(doc(as(ADMIN), 'leaveTransactions', `${EMP.uid}_${LAST_MONTH}_late`));
    expect(late.get('amount')).toBe(-0.5);
  });
  it('refuses writing the same month-close entries or summary twice', async () => {
    await commit(as(ADMIN), monthCloseEmployeeOps(closePlan(EMP.uid), ADMIN.uid));
    await assertFails(commit(as(ADMIN), monthCloseEmployeeOps(closePlan(EMP.uid), ADMIN.uid)));
  });
  it('refuses closing the current month or moving lastClosedMonth backwards', async () => {
    await assertFails(commit(as(ADMIN), finish(ADMIN.uid, THIS_MONTH)));
    await seed((db) => updateDoc(doc(db, 'officeSettings', 'active'), { lastClosedMonth: LAST_MONTH }));
    await assertFails(commit(as(ADMIN), finish(ADMIN.uid, addMonths(LAST_MONTH, -1))));
  });
  it('refuses month close without an audit log', () =>
    assertFails(commit(as(ADMIN), without(finish(ADMIN.uid), 'auditLogs/'))));
  it('refuses employees writing ledger entries or summaries', async () => {
    await assertFails(commit(as(EMP), monthCloseEmployeeOps(closePlan(EMP.uid), EMP.uid)));
    await assertFails(
      commit(
        as(EMP),
        adjustmentOps({
          employeeUid: EMP.uid,
          month: THIS_MONTH,
          amount: 5,
          reason: 'Give myself five days',
          actorUid: EMP.uid,
        }),
      ),
    );
  });
  it('requires a reason of 10+ characters for an adjustment', async () => {
    await assertFails(
      commit(
        as(ADMIN),
        adjustmentOps({ employeeUid: EMP.uid, month: LAST_MONTH, amount: 1, reason: 'fix', actorUid: ADMIN.uid }),
      ),
    );
    await assertSucceeds(
      commit(
        as(ADMIN),
        adjustmentOps({
          employeeUid: EMP.uid,
          month: LAST_MONTH,
          amount: 1,
          reason: 'Correcting a missed accrual',
          actorUid: ADMIN.uid,
        }),
      ),
    );
  });
  it('refuses an accrual with a non-deterministic id', () =>
    assertFails(
      setDoc(doc(as(ADMIN), 'leaveTransactions', 'random-id'), {
        employeeUid: EMP.uid,
        month: LAST_MONTH,
        type: 'accrual',
        amount: 1,
        createdBy: ADMIN.uid,
        createdAt: serverTimestamp(),
      }),
    ));
  it('never lets anyone update or delete ledger entries or summaries from a client', async () => {
    await commit(as(ADMIN), monthCloseEmployeeOps(closePlan(EMP.uid), ADMIN.uid));
    const txn = doc(as(SUPER), 'leaveTransactions', `${EMP.uid}_${LAST_MONTH}_accrual`);
    await assertFails(updateDoc(txn, { amount: 10 }));
    await assertFails(deleteDoc(txn));
    const sum = doc(as(SUPER), 'monthlySummaries', `${EMP.uid}_${LAST_MONTH}`);
    await assertFails(updateDoc(sum, { closingBalance: 99 }));
    await assertFails(deleteDoc(sum));
  });
  it("lets employees read their own ledger and summary, never another's", async () => {
    await commit(as(ADMIN), [
      ...monthCloseEmployeeOps(closePlan(EMP.uid), ADMIN.uid),
      ...monthCloseEmployeeOps(closePlan(OTHER.uid), ADMIN.uid),
    ]);
    await assertSucceeds(getDocs(query(collection(as(EMP), 'leaveTransactions'), where('employeeUid', '==', EMP.uid))));
    await assertFails(getDocs(query(collection(as(EMP), 'leaveTransactions'), where('employeeUid', '==', OTHER.uid))));
    await assertSucceeds(getDoc(doc(as(EMP), 'monthlySummaries', `${EMP.uid}_${LAST_MONTH}`)));
    await assertFails(getDoc(doc(as(EMP), 'monthlySummaries', `${OTHER.uid}_${LAST_MONTH}`)));
  });
});

// -------------------------------------------------------------------------------------------------
describe('office settings, holidays, policies', () => {
  const settings = (actor: string, patch: Partial<typeof DEFAULT_OFFICE_CONFIG> = {}) =>
    officeSettingsOps({ config: { ...DEFAULT_OFFICE_CONFIG, ...patch }, before: null, actorUid: actor });

  it('lets the Super Admin save office settings with an audit log', () =>
    assertSucceeds(commit(as(SUPER), settings(SUPER.uid))));
  it('refuses a regular admin, a missing audit, a working Sunday, or a moved lastClosedMonth', async () => {
    await assertFails(commit(as(ADMIN), settings(ADMIN.uid)));
    await assertFails(commit(as(SUPER), without(settings(SUPER.uid), 'auditLogs/')));
    const sched = DEFAULT_OFFICE_CONFIG.schedule.map((d, i) => (i === 0 ? { ...d, working: true } : d));
    await assertFails(commit(as(SUPER), settings(SUPER.uid, { schedule: sched })));
    await assertFails(commit(as(SUPER), settings(SUPER.uid, { lastClosedMonth: LAST_MONTH })));
  });
  it('refuses employees writing settings, holidays or policies', async () => {
    await assertFails(commit(as(EMP), settings(EMP.uid)));
    await assertFails(
      commit(as(EMP), holidayOps({ date: '2027-01-26', name: 'Republic Day', active: true, actorUid: EMP.uid })),
    );
  });
  it('lets admins add holidays keyed by date; refuses a mismatched id and deletes', async () => {
    await assertSucceeds(
      commit(as(ADMIN), holidayOps({ date: '2027-01-26', name: 'Republic Day', active: true, actorUid: ADMIN.uid })),
    );
    const [op] = holidayOps({ date: '2027-01-27', name: 'x', active: true, actorUid: ADMIN.uid }) as [
      Extract<WriteOp, { op: 'set' }>,
    ];
    await assertFails(setDoc(doc(as(ADMIN), 'holidays', '2027-01-28'), op.data));
    await assertFails(deleteDoc(doc(as(ADMIN), 'holidays', '2027-01-26')));
  });

  const version = {
    monthlyLeaveCredit: 1,
    allowedLateCount: 2,
    lateDeduction: 0.5,
    carryForwardEnabled: true,
    maximumCarryForward: null,
    excludeHolidaysFromLeave: true,
    effectiveFrom: '2027-01-01',
  };
  const create = (actor: string) =>
    createPolicyOps({ policyId: 'p-test', name: 'Test policy', employmentType: 'Trainee', version, actorUid: actor });

  it('lets the Super Admin, or an admin with the policies permission, create a policy', async () => {
    await assertSucceeds(commit(as(SUPER), create(SUPER.uid)));
    await env.clearFirestore();
    await seed((db) => setDoc(doc(db, 'users', POLICY_ADMIN.uid), profile(POLICY_ADMIN.uid, { role: 'admin' })));
    await assertSucceeds(commit(as(POLICY_ADMIN), create(POLICY_ADMIN.uid)));
  });
  it('refuses an admin without the policies permission', () => assertFails(commit(as(ADMIN), create(ADMIN.uid))));
  it('adds a new immutable version; refuses editing a version or a version in a closed month', async () => {
    await commit(as(SUPER), create(SUPER.uid));
    const v2 = policyVersionOps({
      policyId: 'p-test',
      versionId: 'v2',
      version: { ...version, allowedLateCount: 3, effectiveFrom: '2027-02-01' },
      before: null,
      actorUid: SUPER.uid,
    });
    await assertSucceeds(commit(as(SUPER), v2));
    await assertFails(updateDoc(doc(as(SUPER), 'leavePolicies/p-test/versions/v1'), { monthlyLeaveCredit: 5 }));
    await assertFails(deleteDoc(doc(as(SUPER), 'leavePolicies/p-test/versions/v1')));
    await seed((db) => setDoc(doc(db, 'officeSettings', 'active'), { lastClosedMonth: '2027-02' }));
    const v3 = policyVersionOps({
      policyId: 'p-test',
      versionId: 'v3',
      version: { ...version, effectiveFrom: '2027-02-01' },
      before: null,
      actorUid: SUPER.uid,
    });
    await assertFails(commit(as(SUPER), v3));
  });
  it('refuses a version that is not the header’s new latest version (no audited header update)', async () => {
    await commit(as(SUPER), create(SUPER.uid));
    const v2 = policyVersionOps({ policyId: 'p-test', versionId: 'v2', version, before: null, actorUid: SUPER.uid });
    await assertFails(
      commit(
        as(SUPER),
        v2.filter((o) => o.path.includes('/versions/')),
      ),
    );
  });
});

// -------------------------------------------------------------------------------------------------
describe('roles and isolation', () => {
  it('a profile with role "admin" but no admin claim gets no admin access', async () => {
    await seed((db) => setDoc(doc(db, 'users', 'fake'), profile('fake', { role: 'admin' })));
    const fake = as({ uid: 'fake', token: {} });
    await assertFails(getDocs(collection(fake, 'attendance')));
    await assertFails(commit(fake, holidayOps({ date: '2027-01-26', name: 'x', active: true, actorUid: 'fake' })));
  });
  it('only the Super Admin reads audit logs', async () => {
    await assertSucceeds(getDocs(collection(as(SUPER), 'auditLogs')));
    await assertFails(getDocs(collection(as(ADMIN), 'auditLogs')));
    await assertFails(getDocs(collection(as(EMP), 'auditLogs')));
  });
  it('audit logs cannot be updated or deleted, even by the Super Admin', async () => {
    await seed((db) => setDoc(doc(db, 'auditLogs', 'a1'), { action: 'x', actorUid: SUPER.uid }));
    await assertFails(updateDoc(doc(as(SUPER), 'auditLogs', 'a1'), { action: 'y' }));
    await assertFails(deleteDoc(doc(as(SUPER), 'auditLogs', 'a1')));
  });
  it('an Auth user with no profile cannot read configuration or anything else', async () => {
    const ghost = as({ uid: 'ghost', token: {} });
    for (const c of ['holidays', 'officeSettings', 'leavePolicies', 'attendance'])
      await assertFails(getDocs(collection(ghost, c)));
  });
  it("an employee cannot read another employee's attendance or profile", async () => {
    await seed((db) =>
      setDoc(doc(db, 'attendance', `${OTHER.uid}_${YESTERDAY}`), { employeeUid: OTHER.uid, attendanceDate: YESTERDAY }),
    );
    await assertFails(getDoc(doc(as(EMP), 'attendance', `${OTHER.uid}_${YESTERDAY}`)));
    await assertFails(getDocs(query(collection(as(EMP), 'attendance'), where('employeeUid', '==', OTHER.uid))));
    await assertFails(getDoc(doc(as(EMP), 'users', OTHER.uid)));
  });
  it("an employee can get their own attendance doc for a day with no record yet (today before clock-in), nobody else's", async () => {
    // Found in the Phase 3 browser walkthrough: the dashboard listens to today's doc before it exists.
    await assertSucceeds(getDoc(doc(as(EMP), 'attendance', `${EMP.uid}_${TODAY}`)));
    await assertFails(getDoc(doc(as(OTHER), 'attendance', `${EMP.uid}_${TODAY}`)));
    // Prefix look-alikes: emp1 must not match a doc of emp10, nor a bare uid without the underscore.
    await assertFails(getDoc(doc(as(EMP), 'attendance', `emp10_${TODAY}`)));
    await assertFails(getDoc(doc(as(EMP), 'attendance', EMP.uid)));
    await assertFails(getDoc(doc(as({ uid: 'ghost', token: {} }), 'attendance', `ghost_${TODAY}`)));
  });
  it('an employee cannot change their own role, type, ID or active flag', async () => {
    const ref = doc(as(EMP), 'users', EMP.uid);
    for (const patch of [
      { role: 'admin' },
      { employmentType: 'Permanent' },
      { employeeId: 'X' },
      { accountStatus: 'active' },
    ])
      await assertFails(updateDoc(ref, patch));
  });
  it('an admin can assign policies on employee profiles but never edit admin profiles', async () => {
    const data = {
      leavePolicyAssignments: [{ policyId: 'p', effectiveFrom: '2027-01-01' }],
      updatedAt: serverTimestamp(),
      updatedBy: ADMIN.uid,
    };
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'users', EMP.uid), data));
    await assertFails(updateDoc(doc(as(ADMIN), 'users', SUPER.uid), data));
  });
});

// -------------------------------------------------------------------------------------------------
describe('generated employee IDs (counters/employeeId)', () => {
  const create = (
    db: Firestore,
    uid: string,
    employeeId: string,
    counter: { op: 'set' | 'update'; next: number } | null,
  ) => {
    const ops: WriteOp[] = [
      {
        op: 'set',
        path: `users/${uid}`,
        data: { ...profile(uid, { employeeId }), createdAt: serverTimestamp(), createdBy: ADMIN.uid },
      },
    ];
    if (counter) ops.push({ op: counter.op, path: 'counters/employeeId', data: { next: counter.next } });
    return commit(db, ops);
  };
  it('allocates TA-0001 then TA-0002, and refuses reuse, skipping or no counter', async () => {
    await assertSucceeds(create(as(ADMIN), 'n1', 'TA-0001', { op: 'set', next: 2 }));
    await assertFails(create(as(ADMIN), 'n2', 'TA-0001', { op: 'update', next: 3 }));
    await assertFails(create(as(ADMIN), 'n2', 'TA-0005', { op: 'update', next: 3 }));
    await assertFails(create(as(ADMIN), 'n2', 'TA-0002', null));
    await assertSucceeds(create(as(ADMIN), 'n2', 'TA-0002', { op: 'update', next: 3 }));
  });
  it('still accepts hand-typed legacy IDs', () => assertSucceeds(create(as(ADMIN), 'n3', 'E-777', null)));
});
