/**
 * Emulator integration tests for scripts/admin/set-role.mjs and scripts/admin/migrate-v2.mjs.
 * Run with `npm run test:emulator`. Never touches a live project (demo-* id, emulator hosts).
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getApps as getAdminApps, initializeApp as initAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminDb, Timestamp } from 'firebase-admin/firestore';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, getDocs } from 'firebase/firestore';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadSessionDetails } from '@/features/auth/services/authService';
import { createEmployee } from '@/features/employees/services/employeeService';
import { requireAuth, requireDb } from '@/lib/firebase';

const run = promisify(execFile);
const PROJECT = 'demo-teamattend';
const PASSWORD = 'Emulator-Only-Pa55!';

const script = (name: string, args: string[]) =>
  run(process.execPath, [`scripts/admin/${name}`, '--project', PROJECT, ...args], { env: process.env });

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

const employeeProfile = (uid: string, email: string) => ({
  uid,
  employeeId: 'TA-0042',
  name: 'Ravi Menon',
  email,
  role: 'employee',
  employmentType: 'Permanent',
  joiningDate: '2026-01-05',
  assignedPolicyId: '',
  accountStatus: 'active',
});

describe('set-role script (emulator)', () => {
  const email = 'ravi@example.com';
  let uid = '';

  beforeAll(async () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST, 'run via npm run test:emulator').toBeTruthy();
    await reset();
    const { auth, db } = admin();
    uid = (await auth.createUser({ email, password: PASSWORD })).uid;
    await auth.setCustomUserClaims(uid, { department: 'ops' });
    await db.doc(`users/${uid}`).set(employeeProfile(uid, email));
  });

  it('promotes to admin with perms, mirrors the role, audits, keeps unrelated claims', async () => {
    const { stdout } = await script('set-role.mjs', ['--email', email, '--role', 'admin', '--perms', 'policies']);
    expect(stdout).toContain('is now admin with perms [policies]');
    const { auth, db } = admin();
    expect((await auth.getUser(uid)).customClaims).toEqual({
      department: 'ops',
      admin: true,
      role: 'admin',
      perms: ['policies'],
    });
    expect((await db.doc(`users/${uid}`).get()).get('role')).toBe('admin');
    const audits = await db.collection('auditLogs').where('action', '==', 'role.change').get();
    expect(audits.docs[0].data()).toMatchObject({
      targetEmployeeUid: uid,
      after: { role: 'admin', perms: ['policies'] },
    });
  });

  it('the client sees the new claims after a forced token refresh, and the rules honour them', async () => {
    const { user } = await signInWithEmailAndPassword(requireAuth(), email, PASSWORD);
    const session = await loadSessionDetails(user, true);
    expect(session.claims).toEqual({ isAdmin: true, isSuperAdmin: false, perms: ['policies'] });
    await expect(getDocs(collection(requireDb(), 'users'))).resolves.toBeTruthy();
    await expect(getDocs(collection(requireDb(), 'auditLogs'))).rejects.toMatchObject({ code: 'permission-denied' });
    await signOut(requireAuth());
  });

  it('an admin creating employees with a blank ID gets generated TA-0001, TA-0002 (app transaction + rules)', async () => {
    const { user } = await signInWithEmailAndPassword(requireAuth(), email, PASSWORD);
    await user.getIdToken(true);
    const input = {
      employeeId: '',
      employmentType: 'Trainee' as const,
      joiningDate: '2026-12-10',
      assignedPolicyId: '',
      accountStatus: 'active' as const,
    };
    const a = await createEmployee({ ...input, name: 'Asha One', email: 'asha.one@example.com' }, uid);
    const b = await createEmployee({ ...input, name: 'Asha Two', email: 'asha.two@example.com' }, uid);
    const { db } = admin();
    expect((await db.doc(`users/${a}`).get()).get('employeeId')).toBe('TA-0001');
    expect((await db.doc(`users/${b}`).get()).get('employeeId')).toBe('TA-0002');
    expect((await db.doc('counters/employeeId').get()).get('next')).toBe(3);
    await signOut(requireAuth());
  });

  it('demotes back to employee and removes admin claims only', async () => {
    await script('set-role.mjs', ['--email', email, '--role', 'employee']);
    const { auth, db } = admin();
    expect((await auth.getUser(uid)).customClaims).toEqual({ department: 'ops' });
    expect((await db.doc(`users/${uid}`).get()).get('role')).toBe('employee');
  });

  it('refuses the Super Admin, unknown permissions and missing accounts', async () => {
    const { auth, db } = admin();
    const sa = await auth.createUser({ email: 'sa@example.com' });
    await auth.setCustomUserClaims(sa.uid, { admin: true, role: 'super_admin' });
    await db.doc(`users/${sa.uid}`).set({ ...employeeProfile(sa.uid, 'sa@example.com'), role: 'super_admin' });
    await expect(script('set-role.mjs', ['--email', 'sa@example.com', '--role', 'employee'])).rejects.toThrow(
      /Super Admin/,
    );
    await expect(
      script('set-role.mjs', ['--email', email, '--role', 'admin', '--perms', 'everything']),
    ).rejects.toThrow(/Unknown permission/);
    await expect(script('set-role.mjs', ['--email', 'nobody@example.com', '--role', 'admin'])).rejects.toThrow(
      /No Firebase Auth account/,
    );
  });
});

describe('migrate-v2 script (emulator)', () => {
  const backupDir = mkdtempSync(path.join(tmpdir(), 'teamattend-migrate-'));
  const rec = (leaveType: string, startDate: string, endDate: string, duration: number) => ({
    employeeUid: 'u1',
    startDate,
    endDate,
    leaveType,
    duration,
    reason: '',
    status: 'recorded',
    createdAt: Timestamp.now(),
  });

  beforeAll(async () => {
    await reset();
    const { db } = admin();
    await db.doc('leavePolicies/trainee-default').set({
      name: 'Trainee leave policy',
      employmentType: 'Trainee',
      monthlyLeaveCredit: 1,
      allowedLateCount: 2,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      effectiveFrom: '2026-12-01',
      status: 'active',
    });
    await db.doc('holidays/2026-12-25').set({ date: '2026-12-25', name: 'Christmas', active: true });
    await db.doc('users/legacy1').set({ ...employeeProfile('legacy1', 'l1@example.com'), employeeId: 'TA-0007' });
    await db.doc('leaveRecords/r1').set(rec('Multiple Days', '2026-12-07', '2026-12-14', 8));
    await db.doc('leaveRecords/r3').set(rec('Full Day', '2026-12-08', '2026-12-08', 1)); // overlaps r1
    await db.doc('leaveRecords/r2').set(rec('Full Day', '2026-12-21', '2026-12-21', 1));
    await db.doc('leaveRecords/r4').set(rec('Half Day', '2026-12-22', '2026-12-22', 0.5));
    await db.doc('leaveRecords/r5').set(rec('Multiple Days', '2026-12-24', '2026-12-28', 5)); // holiday + Sunday inside
    await db.doc('leaveRecords/r6').set(rec('Full Day', '2026-12-27', '2026-12-27', 1)); // a Sunday
  });

  it('dry run (the default) reports the plan and writes nothing', async () => {
    const { stdout } = await script('migrate-v2.mjs', ['--backup-dir', backupDir]);
    expect(stdout).toContain('DRY RUN');
    expect(stdout).toMatch(/"overlappingRecordsLeftUnchanged": 2/);
    expect(stdout).toMatch(/"writes": 10/);
    expect(stdout).toMatch(/"employeeIdCounterNext": 8/);
    expect(stdout).toContain('duration differs (record kept as is): r5 stored 5, working days 3');
    const { db } = admin();
    expect((await db.collection('leaveCalendars').get()).size).toBe(0);
    expect((await db.doc('leaveRecords/r2').get()).get('dates')).toBeUndefined();
    expect((await db.collection('leavePolicies/trainee-default/versions').get()).size).toBe(0);
    expect(readdirSync(backupDir)).toHaveLength(0);
  });

  it('--apply writes the JSON backup first, then calendar days, record dates, ledger entries and policy v1', async () => {
    const { stdout } = await script('migrate-v2.mjs', ['--apply', '--backup-dir', backupDir]);
    expect(stdout).toContain('Backup written');
    const files = readdirSync(backupDir);
    expect(files).toHaveLength(1);
    const backup = JSON.parse(readFileSync(path.join(backupDir, files[0]), 'utf8'));
    expect(backup.sources['leaveRecords/r5']).toMatchObject({ duration: 5 });
    expect(backup.writes).toHaveLength(10);
    expect((await admin().db.doc('counters/employeeId').get()).get('next')).toBe(8);

    const { db } = admin();
    expect((await db.doc('leaveCalendars/u1').get()).get('days')).toEqual({
      '2026-12-21': 'r2',
      '2026-12-22': 'r4',
      '2026-12-24': 'r5',
      '2026-12-26': 'r5',
      '2026-12-28': 'r5',
    });
    expect((await db.doc('leaveRecords/r5').get()).get('dates')).toEqual(['2026-12-24', '2026-12-26', '2026-12-28']);
    expect((await db.doc('leaveRecords/r4').get()).get('dates')).toEqual(['2026-12-22']);
    expect((await db.doc('leaveTransactions/r5_used').get()).get('amount')).toBe(-3);
    expect((await db.doc('leaveTransactions/r4_used').get()).get('amount')).toBe(-0.5);
    expect((await db.doc('leavePolicies/trainee-default/versions/v1').get()).data()).toMatchObject({
      monthlyLeaveCredit: 1,
      allowedLateCount: 2,
      maximumCarryForward: null,
      effectiveFrom: '2026-12-01',
    });
    expect((await db.doc('leavePolicies/trainee-default').get()).get('latestVersion')).toBe('v1');
  });

  it('leaves overlapping and no-working-day records untouched', async () => {
    const { db } = admin();
    expect((await db.doc('leaveRecords/r1').get()).data()).toMatchObject({ duration: 8, status: 'recorded' });
    expect((await db.doc('leaveRecords/r1').get()).get('dates')).toBeUndefined();
    expect((await db.doc('leaveTransactions/r1_used').get()).exists).toBe(false);
    expect((await db.doc('leaveTransactions/r3_used').get()).exists).toBe(false);
    expect((await db.doc('leaveTransactions/r6_used').get()).exists).toBe(false);
    expect((await db.doc('leaveRecords/r5').get()).get('duration')).toBe(5);
  });

  it('is idempotent: a second --apply writes nothing', async () => {
    const { stdout } = await script('migrate-v2.mjs', ['--apply', '--backup-dir', backupDir]);
    expect(stdout).toMatch(/"writes": 0/);
    expect(stdout).toContain('Nothing to migrate');
    expect(readdirSync(backupDir)).toHaveLength(1);
    expect(existsSync(backupDir)).toBe(true);
  });
});
