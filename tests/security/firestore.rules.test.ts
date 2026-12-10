import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  getDocs,
  collection,
  serverTimestamp,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { istDateKey, istWeekday } from '@/lib/time';

let env: RulesTestEnvironment;

const ADMIN = { uid: 'admin1', token: { admin: true, role: 'super_admin', email: 'admin@example.com' } };
const EMP = { uid: 'emp1', token: { email: 'emp1@example.com' } };
const OTHER = { uid: 'emp2', token: { email: 'emp2@example.com' } };

const employeeProfile = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  employeeId: `E-${uid}`,
  name: 'Test Employee',
  email: `${uid}@example.com`,
  role: 'employee',
  employmentType: 'Trainee',
  joiningDate: '2026-12-01',
  assignedPolicyId: '',
  accountStatus: 'active',
  ...extra,
});

const asAdmin = () => env.authenticatedContext(ADMIN.uid, ADMIN.token).firestore();
const asEmp = () => env.authenticatedContext(EMP.uid, EMP.token).firestore();
const asAnon = () => env.unauthenticatedContext().firestore();

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-teamattend',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', ADMIN.uid), { ...employeeProfile(ADMIN.uid), role: 'super_admin' });
    await setDoc(doc(db, 'users', EMP.uid), employeeProfile(EMP.uid));
    await setDoc(doc(db, 'users', OTHER.uid), employeeProfile(OTHER.uid));
  });
});

describe('users/{uid} — reads', () => {
  it('denies unauthenticated reads', () => assertFails(getDoc(doc(asAnon(), 'users', EMP.uid))));
  it('lets an employee read their own profile', () => assertSucceeds(getDoc(doc(asEmp(), 'users', EMP.uid))));
  it("denies reading another employee's profile", () => assertFails(getDoc(doc(asEmp(), 'users', OTHER.uid))));
  it('denies an employee listing all users', () => assertFails(getDocs(collection(asEmp(), 'users'))));
  it('lets an admin (claim) list all users', () => assertSucceeds(getDocs(collection(asAdmin(), 'users'))));
  it('does not treat a profile role of admin as authority without the claim', async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), 'users', 'fakeadmin'), { ...employeeProfile('fakeadmin'), role: 'admin' }),
    );
    const db = env.authenticatedContext('fakeadmin', { email: 'fakeadmin@example.com' }).firestore();
    await assertFails(getDocs(collection(db, 'users')));
  });
});

describe('users/{uid} — writes', () => {
  const create = (db: ReturnType<typeof asAdmin>, uid: string, extra: Record<string, unknown> = {}) =>
    setDoc(doc(db, 'users', uid), {
      ...employeeProfile(uid),
      createdAt: serverTimestamp(),
      createdBy: ADMIN.uid,
      ...extra,
    });

  it('lets an admin create a valid employee profile', () => assertSucceeds(create(asAdmin(), 'new1')));
  it('denies an admin creating an admin profile', () => assertFails(create(asAdmin(), 'new2', { role: 'admin' })));
  it('denies an admin creating a super_admin profile', () =>
    assertFails(create(asAdmin(), 'new3', { role: 'super_admin' })));
  it('denies unknown fields', () => assertFails(create(asAdmin(), 'new4', { isAdmin: true })));
  it('denies a uid field that does not match the document id', () =>
    assertFails(create(asAdmin(), 'new5', { uid: 'someoneelse' })));
  it('denies a spoofed createdBy', () => assertFails(create(asAdmin(), 'new6', { createdBy: 'other' })));
  it('denies an invalid joining date', () => assertFails(create(asAdmin(), 'new7', { joiningDate: '01/12/2026' })));
  it('denies a user creating their own profile', () =>
    assertFails(
      setDoc(doc(env.authenticatedContext('self1').firestore(), 'users', 'self1'), {
        ...employeeProfile('self1'),
        createdAt: serverTimestamp(),
        createdBy: 'self1',
      }),
    ));
  it('denies an employee escalating their own role', () =>
    assertFails(updateDoc(doc(asEmp(), 'users', EMP.uid), { role: 'admin' })));

  const update = (data: Record<string, unknown>, uid = EMP.uid) =>
    updateDoc(doc(asAdmin(), 'users', uid), { ...data, updatedAt: serverTimestamp(), updatedBy: ADMIN.uid });
  it('lets an admin deactivate an employee', () => assertSucceeds(update({ accountStatus: 'inactive' })));
  it('denies an admin promoting an employee', () => assertFails(update({ role: 'admin' })));
  it('denies an admin changing email or employee id', () => assertFails(update({ email: 'x@example.com' })));
  it('denies an admin editing a super_admin profile from the client', () =>
    assertFails(update({ accountStatus: 'inactive' }, ADMIN.uid)));
  it('denies deleting profiles', () => assertFails(deleteDoc(doc(asAdmin(), 'users', EMP.uid))));
});

describe('registrationRequests', () => {
  const req = (uid: string, extra: Record<string, unknown> = {}) => ({
    uid,
    name: 'New Person',
    email: `${uid}@example.com`,
    createdAt: serverTimestamp(),
    status: 'pending',
    ...extra,
  });
  const ctx = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
  it('lets a new user file their own pending request', () =>
    assertSucceeds(setDoc(doc(ctx('r1'), 'registrationRequests', 'r1'), req('r1'))));
  it('denies self-approval', () =>
    assertFails(setDoc(doc(ctx('r2'), 'registrationRequests', 'r2'), req('r2', { status: 'approved' }))));
  it('denies smuggling a role into the request', () =>
    assertFails(setDoc(doc(ctx('r3'), 'registrationRequests', 'r3'), req('r3', { role: 'admin' }))));
  it('denies an email that differs from the signed-in account', () =>
    assertFails(setDoc(doc(ctx('r4'), 'registrationRequests', 'r4'), req('r4', { email: 'boss@example.com' }))));
});

describe('auditLogs', () => {
  const entry = (actorUid: string) => ({ action: 'employee.create', actorUid, timestamp: serverTimestamp() });
  it('lets an admin append an entry as themselves', () =>
    assertSucceeds(addDoc(collection(asAdmin(), 'auditLogs'), entry(ADMIN.uid))));
  it('denies an admin attributing an entry to someone else', () =>
    assertFails(addDoc(collection(asAdmin(), 'auditLogs'), entry('someoneelse'))));
  it('denies employees writing audit entries', () =>
    assertFails(addDoc(collection(asEmp(), 'auditLogs'), entry(EMP.uid))));
  it('denies employees reading audit entries', () => assertFails(getDocs(collection(asEmp(), 'auditLogs'))));
});

describe('configuration collections (Admin SDK only)', () => {
  for (const name of ['leavePolicies', 'officeSettings', 'holidays']) {
    it(`lets signed-in users read ${name}`, () => assertSucceeds(getDocs(collection(asEmp(), name))));
    it(`denies even admins writing ${name} from the client`, () =>
      assertFails(setDoc(doc(asAdmin(), name, 'x'), { name: 'x' })));
    it(`denies anonymous reads of ${name}`, () => assertFails(getDocs(collection(asAnon(), name))));
  }
});

// v2 change: the rules only accept a clock-in for TODAY's IST date (it was a fixed '2026-12-09' before,
// which the new "date must be today" rule correctly refuses). On an IST Sunday no clock-in is allowed at all,
// so the positive case is skipped then; tests/security/v2.rules.test.ts covers Sunday explicitly.
const IST_TODAY = istDateKey(new Date());
const IST_IS_SUNDAY = istWeekday(new Date()) === 0;

describe('attendance (pre-v2 client shape still accepted)', () => {
  const clockIn = (db: ReturnType<typeof asEmp>, uid: string, date = IST_TODAY) =>
    setDoc(doc(db, 'attendance', `${uid}_${date}`), {
      employeeUid: uid,
      employeeId: `E-${uid}`,
      attendanceDate: date,
      clockInAt: serverTimestamp(),
      status: 'Present',
      isLate: false,
      lateMinutes: 0,
      workingMinutes: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  it.skipIf(IST_IS_SUNDAY)('lets an active employee clock in', () => assertSucceeds(clockIn(asEmp(), EMP.uid)));
  it('denies clocking in for someone else', () => assertFails(clockIn(asEmp(), OTHER.uid)));
  it('denies an inactive employee', async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      updateDoc(doc(ctx.firestore(), 'users', EMP.uid), { accountStatus: 'inactive' }),
    );
    await assertFails(clockIn(asEmp(), EMP.uid));
  });
});
