import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COLLECTIONS } from '@/lib/firebase/firestore';
import { addDays, addMonths, istDateKey, istInstant, istWeekday, monthFirst, monthLast, monthOfKey } from '@/lib/time';
import { buildTestRules } from '../../scripts/test/build-test-rules.mjs';

let env: RulesTestEnvironment;

const REAL_TODAY = istDateKey(new Date());
const TODAY = addDays(REAL_TODAY, istWeekday(new Date()) === 0 ? 1 : 0);
const YESTERDAY = addDays(TODAY, -1);
const THIS_MONTH = monthOfKey(TODAY);
const LAST_MONTH = addMonths(THIS_MONTH, -1);
const FIRST = monthFirst(THIS_MONTH);
const LAST = monthLast(THIS_MONTH);

const SUPER = { uid: 'super1', token: { admin: true, role: 'super_admin', email: 'super@example.test' } };
const ADMIN = { uid: 'admin1', token: { admin: true, role: 'admin', perms: [], email: 'admin@example.test' } };
const TRAINEE = { uid: 'trainee1', token: { email: 'trainee1@example.test' } };
const PERMANENT = { uid: 'perm1', token: { email: 'perm1@example.test' } };
const INACTIVE = { uid: 'inactive1', token: { email: 'inactive1@example.test' } };

const as = (u: { uid: string; token: Record<string, unknown> }): Firestore =>
  env.authenticatedContext(u.uid, u.token).firestore() as unknown as Firestore;

const profile = (uid: string, overrides: Record<string, unknown> = {}) => ({
  uid,
  employeeId: `TA-${uid.toUpperCase()}`,
  name: `User ${uid}`,
  email: `${uid}@example.test`,
  role: 'employee',
  employmentType: 'Permanent',
  joiningDate: '2026-01-01',
  assignedPolicyId: '',
  accountStatus: 'active',
  ...overrides,
});

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...collectSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

beforeAll(async () => {
  const rules = buildTestRules(readFileSync('firestore.rules', 'utf8'));
  env = await initializeTestEnvironment({ projectId: 'demo-teamattend-reads', firestore: { rules } });
});

afterAll(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore() as unknown as Firestore;
    const { setDoc } = await import('firebase/firestore');

    await setDoc(doc(db, 'users', SUPER.uid), profile(SUPER.uid, { role: 'super_admin' }));
    await setDoc(doc(db, 'users', ADMIN.uid), profile(ADMIN.uid, { role: 'admin' }));
    await setDoc(doc(db, 'users', TRAINEE.uid), profile(TRAINEE.uid, { employmentType: 'Trainee' }));
    await setDoc(doc(db, 'users', PERMANENT.uid), profile(PERMANENT.uid, { employmentType: 'Permanent' }));
    await setDoc(doc(db, 'users', INACTIVE.uid), profile(INACTIVE.uid, { accountStatus: 'inactive' }));

    await setDoc(doc(db, 'officeSettings', 'active'), {
      timezone: 'Asia/Kolkata',
      employeesCanRecordOwnLeave: true,
      lastClosedMonth: '',
    });
    await setDoc(doc(db, 'holidays', '2026-12-25'), {
      date: '2026-12-25',
      name: 'Christmas',
      active: true,
    });
    await setDoc(doc(db, 'leavePolicies', 'trainee'), {
      name: 'Trainee',
      employmentType: 'Trainee',
      status: 'active',
      latestVersion: 'v1',
    });
    await setDoc(doc(db, 'leavePolicies/trainee/versions', 'v1'), {
      monthlyLeaveCredit: 1,
      allowedLateCount: 2,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      maximumCarryForward: null,
      excludeHolidaysFromLeave: true,
      effectiveFrom: '2026-01-01',
    });
    await setDoc(doc(db, 'leavePolicies', 'permanent'), {
      name: 'Permanent',
      employmentType: 'Permanent',
      status: 'active',
      latestVersion: 'v1',
    });
    await setDoc(doc(db, 'leavePolicies/permanent/versions', 'v1'), {
      monthlyLeaveCredit: 2,
      allowedLateCount: 4,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      maximumCarryForward: null,
      excludeHolidaysFromLeave: true,
      effectiveFrom: '2026-01-01',
    });

    for (const u of [TRAINEE, PERMANENT]) {
      await setDoc(doc(db, 'attendance', `${u.uid}_${YESTERDAY}`), {
        employeeUid: u.uid,
        employeeId: `TA-${u.uid.toUpperCase()}`,
        attendanceDate: YESTERDAY,
        clockInAt: Timestamp.now(),
        createdAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'leaveRecords', `leave-${u.uid}`), {
        employeeUid: u.uid,
        startDate: YESTERDAY,
        endDate: YESTERDAY,
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Personal',
        status: 'recorded',
        dates: [YESTERDAY],
      });
      await setDoc(doc(db, 'leaveTransactions', `leave-${u.uid}_used`), {
        employeeUid: u.uid,
        month: LAST_MONTH,
        type: 'leave_used',
        amount: -1,
        refId: `leave-${u.uid}`,
      });
      await setDoc(doc(db, 'monthlySummaries', `${u.uid}_${LAST_MONTH}`), {
        employeeUid: u.uid,
        month: LAST_MONTH,
        present: 10,
        late: 0,
        absent: 0,
        leaveUsed: 1,
        lateDeduction: 0,
        accrual: 1,
        openingBalance: 0,
        closingBalance: 0,
      });
    }
    // Seed leaveCalendars only for PERMANENT so TRAINEE tests the missing-doc case too.
    await setDoc(doc(db, 'leaveCalendars', PERMANENT.uid), {
      employeeUid: PERMANENT.uid,
      lastRecordId: `leave-${PERMANENT.uid}`,
      days: { [YESTERDAY]: `leave-${PERMANENT.uid}` },
    });

    await setDoc(doc(db, 'registrationRequests', 'pending1'), {
      uid: 'pending1',
      name: 'Pending User',
      email: 'pending1@example.test',
      status: 'pending',
    });
    await setDoc(doc(db, 'counters', 'employeeId'), { next: 2 });
    await setDoc(doc(db, 'auditLogs', 'log1'), {
      action: 'settings.update',
      actorUid: SUPER.uid,
      targetEmployeeUid: null,
      timestamp: Timestamp.now(),
    });
  });
});

async function runEmployeePageQueries(db: Firestore, uid: string) {
  // SessionProvider
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.users, uid)));
  // OfficeConfigProvider
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.officeSettings, 'active')));
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.holidays), orderBy('date'))));
  // EmployeeDashboardPage: today's doc (missing before clock-in) + existing doc
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.attendance, `${uid}_${TODAY}`)));
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.attendance, `${uid}_${YESTERDAY}`)));
  // EmployeeDashboardPage, MyAttendancePage, MySummaryPage, CalendarPage
  await assertSucceeds(
    getDocs(
      query(
        collection(db, COLLECTIONS.attendance),
        where('employeeUid', '==', uid),
        where('attendanceDate', '>=', FIRST),
        where('attendanceDate', '<=', LAST),
      ),
    ),
  );
  // EmployeeDashboardPage, RecordLeavePage, LeaveHistoryPage, MySummaryPage, CalendarPage
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.leaveRecords), where('employeeUid', '==', uid))));
  // RecordLeavePage (fetchLeaveCalendarDates)
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.leaveCalendars, uid)));
  // CalendarPage range query
  await assertSucceeds(
    getDocs(
      query(
        collection(db, COLLECTIONS.holidays),
        where('date', '>=', FIRST),
        where('date', '<=', LAST),
      ),
    ),
  );
  // useLeaveBalance: loadAllPolicies (headers + every versions subcollection) & subscribeLedger
  const policies = await assertSucceeds(getDocs(collection(db, COLLECTIONS.leavePolicies)));
  for (const p of policies.docs) {
    await assertSucceeds(getDocs(collection(db, COLLECTIONS.leavePolicies, p.id, 'versions')));
  }
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.leaveTransactions), where('employeeUid', '==', uid))));
  // Monthly summaries (employee read rule)
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.monthlySummaries), where('employeeUid', '==', uid))));
}

async function runAdminPageQueries(db: Firestore) {
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.officeSettings, 'active')));
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.holidays), orderBy('date'))));
  await assertSucceeds(getDocs(collection(db, COLLECTIONS.users)));
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.registrationRequests), where('status', '==', 'pending'))));
  await assertSucceeds(
    getDocs(
      query(
        collection(db, COLLECTIONS.attendance),
        where('attendanceDate', '>=', FIRST),
        where('attendanceDate', '<=', LAST),
      ),
    ),
  );
  await assertSucceeds(
    getDocs(
      query(
        collection(db, COLLECTIONS.attendance),
        where('employeeUid', '==', TRAINEE.uid),
        where('attendanceDate', '>=', FIRST),
        where('attendanceDate', '<=', LAST),
      ),
    ),
  );
  await assertSucceeds(getDocs(collection(db, COLLECTIONS.leaveRecords)));
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.leaveRecords), where('startDate', '<=', TODAY))));
  await assertSucceeds(
    getDocs(
      query(
        collection(db, COLLECTIONS.leaveRecords),
        where('startDate', '>=', addDays(FIRST, -31)),
        where('startDate', '<=', LAST),
      ),
    ),
  );
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.leaveCalendars, PERMANENT.uid)));
  await assertSucceeds(getDocs(collection(db, COLLECTIONS.leaveTransactions)));
  await assertSucceeds(getDocs(query(collection(db, COLLECTIONS.monthlySummaries), where('month', '==', LAST_MONTH))));
  await assertSucceeds(
    getDocs(query(collection(db, COLLECTIONS.monthlySummaries), where('employeeUid', '==', TRAINEE.uid))),
  );
  const policies = await assertSucceeds(getDocs(collection(db, COLLECTIONS.leavePolicies)));
  for (const p of policies.docs) {
    await assertSucceeds(getDocs(collection(db, COLLECTIONS.leavePolicies, p.id, 'versions')));
  }
  await assertSucceeds(getDoc(doc(db, COLLECTIONS.counters, 'employeeId')));
}

describe('per-role page read regression suite', () => {
  it('allows an active Trainee to run every employee page read without permission-denied', async () => {
    await runEmployeePageQueries(as(TRAINEE), TRAINEE.uid);
  });

  it('allows an active Permanent employee to run every employee page read without permission-denied', async () => {
    await runEmployeePageQueries(as(PERMANENT), PERMANENT.uid);
  });

  it('enforces least privilege for employees (cannot read other employees or admin-only collections)', async () => {
    const db = as(TRAINEE);
    await assertFails(getDoc(doc(db, COLLECTIONS.users, PERMANENT.uid)));
    await assertFails(getDocs(collection(db, COLLECTIONS.users)));
    await assertFails(getDoc(doc(db, COLLECTIONS.attendance, `${PERMANENT.uid}_${YESTERDAY}`)));
    await assertFails(getDocs(query(collection(db, COLLECTIONS.leaveRecords), where('employeeUid', '==', PERMANENT.uid))));
    await assertFails(getDoc(doc(db, COLLECTIONS.leaveCalendars, PERMANENT.uid)));
    await assertFails(getDocs(query(collection(db, COLLECTIONS.leaveTransactions), where('employeeUid', '==', PERMANENT.uid))));
    await assertFails(getDocs(query(collection(db, COLLECTIONS.monthlySummaries), where('employeeUid', '==', PERMANENT.uid))));
    await assertFails(getDoc(doc(db, COLLECTIONS.counters, 'employeeId')));
    await assertFails(getDocs(collection(db, COLLECTIONS.auditLogs)));
  });

  it('allows an Admin to run every non-audit admin page read and denies auditLogs', async () => {
    const db = as(ADMIN);
    await runAdminPageQueries(db);
    await assertFails(getDocs(collection(db, COLLECTIONS.auditLogs)));
  });

  it('allows the Super Admin to run every admin page read plus filtered auditLogs queries', async () => {
    const db = as(SUPER);
    await runAdminPageQueries(db);
    await assertSucceeds(
      getDocs(
        query(
          collection(db, COLLECTIONS.auditLogs),
          where('action', '==', 'settings.update'),
          where('timestamp', '>=', Timestamp.fromDate(istInstant('2026-01-01', '00:00'))),
          orderBy('timestamp', 'desc'),
          limit(200),
        ),
      ),
    );
  });

  it('allows an inactive employee to read only their own profile (for status screen) and denies workspace reads', async () => {
    const db = as(INACTIVE);
    await assertSucceeds(getDoc(doc(db, COLLECTIONS.users, INACTIVE.uid)));
    await assertFails(getDoc(doc(db, COLLECTIONS.officeSettings, 'active')));
    await assertFails(getDocs(collection(db, COLLECTIONS.holidays)));
    await assertFails(getDocs(collection(db, COLLECTIONS.leavePolicies)));
    await assertFails(getDoc(doc(db, COLLECTIONS.attendance, `${INACTIVE.uid}_${TODAY}`)));
  });

  it('covers every Firestore collection referenced in src/ so unverified collections fail this check', () => {
    const files = collectSourceFiles(path.resolve('src')).filter((f) => !f.endsWith(path.join('firebase', 'firestore.ts')));
    const used = new Set<string>();
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(/COLLECTIONS\.([a-zA-Z0-9_]+)/g)) {
        used.add(match[1]);
      }
    }
    const covered = new Set<string>(Object.keys(COLLECTIONS));
    expect([...used].filter((k) => !covered.has(k))).toEqual([]);
    // Explicitly assert every defined collection in COLLECTIONS is tested above.
    expect([...covered].sort()).toEqual([
      'attendance',
      'auditLogs',
      'counters',
      'holidays',
      'leaveCalendars',
      'leavePolicies',
      'leaveRecords',
      'leaveTransactions',
      'monthlySummaries',
      'officeSettings',
      'registrationRequests',
      'users',
    ]);
  });
});
