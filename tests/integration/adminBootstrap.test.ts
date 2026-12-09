/**
 * End-to-end against the Auth + Firestore emulators (demo project, never the live one):
 * Admin SDK bootstrap script → super admin signs in → the app's own profile-loading code
 * (loadSessionDetails, used by SessionProvider) returns the profile by Firebase UID with the
 * admin claim → route resolves to /admin/dashboard → admin provisions an employee through the
 * app's employee service → employee permissions are enforced.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initializeApp as initAdminApp, getApps as getAdminApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminDb } from 'firebase-admin/firestore';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, serverTimestamp, setDoc } from 'firebase/firestore';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadSessionDetails } from '@/features/auth/services/authService';
import { areaForRole, roleHome } from '@/features/auth/roleHome';
import { createEmployee, setEmployeeStatus } from '@/features/employees/services/employeeService';
import { requireAuth, requireDb, useEmulators } from '@/lib/firebase';

const run = promisify(execFile);
const PROJECT = 'demo-teamattend';
const ADMIN_EMAIL = 'super.admin@example.com';
const PASSWORD = 'Emulator-Only-Pa55!';

const bootstrap = (email: string) =>
  run(
    process.execPath,
    ['scripts/admin/bootstrap-super-admin.mjs', '--project', PROJECT, '--email', email, '--name', 'Super Admin'],
    {
      env: process.env,
    },
  );

async function resetEmulators() {
  const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  await fetch(`http://${fsHost}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

const adminSdk = () => {
  if (!getAdminApps().length) initAdminApp({ projectId: PROJECT });
  return { auth: getAdminAuth(), db: getAdminDb() };
};

describe('super admin bootstrap and login (emulator)', () => {
  let adminUid = '';

  beforeAll(async () => {
    expect(useEmulators, 'app must be pointed at the emulators').toBe(true);
    expect(process.env.FIRESTORE_EMULATOR_HOST, 'run via npm run test:emulator').toBeTruthy();
    await resetEmulators();
  });

  it('bootstrap script creates the Auth user, claims and users/{uid} profile', async () => {
    const { stdout } = await bootstrap(ADMIN_EMAIL);
    expect(stdout).toContain('Super admin ready');
    expect(stdout).toContain('set it'); // new account → password-setup link printed
    const { auth, db } = adminSdk();
    const user = await auth.getUserByEmail(ADMIN_EMAIL);
    adminUid = user.uid;
    expect(user.customClaims).toMatchObject({ admin: true, role: 'super_admin' });
    const profile = (await db.doc(`users/${adminUid}`).get()).data();
    expect(profile).toMatchObject({ uid: adminUid, email: ADMIN_EMAIL, role: 'super_admin', accountStatus: 'active' });
    // Stand-in for the user opening the password-setup link (emulator only).
    await auth.updateUser(adminUid, { password: PASSWORD });
  });

  it('is idempotent, preserves unrelated claims/profile data, and refuses a second super admin without creating an Auth account', async () => {
    const { auth, db } = adminSdk();
    await auth.setCustomUserClaims(adminUid, { admin: true, role: 'super_admin', department: 'leadership' });

    await expect(bootstrap(ADMIN_EMAIL)).resolves.toBeTruthy();
    expect((await auth.getUser(adminUid)).customClaims).toMatchObject({
      admin: true,
      role: 'super_admin',
      department: 'leadership',
    });

    await expect(bootstrap('someone.else@example.com')).rejects.toThrow(/Another super_admin already exists/);
    await expect(auth.getUserByEmail('someone.else@example.com')).rejects.toMatchObject({
      code: 'auth/user-not-found',
    });

    const supers = await db.collection('users').where('role', '==', 'super_admin').get();
    expect(supers.size).toBe(1);

    const bootstrapAudits = await db.collection('auditLogs').where('action', '==', 'super_admin.bootstrap').get();
    expect(bootstrapAudits.size).toBe(2);
    expect(bootstrapAudits.docs[0].data()).toMatchObject({
      action: 'super_admin.bootstrap',
      actorUid: 'system:bootstrap',
      targetEmployeeUid: adminUid,
      after: { role: 'super_admin', accountStatus: 'active' },
    });
  });

  it('super admin signs in; the app loads the profile by Firebase UID with the admin claim', async () => {
    const { user } = await signInWithEmailAndPassword(requireAuth(), ADMIN_EMAIL, PASSWORD);
    expect(user.uid).toBe(adminUid);
    const session = await loadSessionDetails(user);
    expect(session.profile).toMatchObject({ uid: adminUid, role: 'super_admin', accountStatus: 'active' });
    expect(session.isAdminClaim).toBe(true);
    // Same decisions RequireRole/PublicOnlyRoute make:
    expect(areaForRole(session.profile!.role)).toBe('admin');
    expect(roleHome(session.profile!.role)).toBe('/admin/dashboard');
  });

  it('super admin can read admin data', async () => {
    await expect(getDocs(collection(requireDb(), 'users'))).resolves.toBeTruthy();
    await expect(getDocs(collection(requireDb(), 'auditLogs'))).resolves.toBeTruthy();
  });

  let employeeUid = '';
  it('admin creates an employee through the app service (Auth account + profile + audit)', async () => {
    employeeUid = await createEmployee(
      {
        employeeId: 'e-001',
        name: '  Asha  Kumar ',
        email: 'Asha.Kumar@Example.com',
        employmentType: 'Trainee',
        joiningDate: '2026-12-09',
        assignedPolicyId: '',
        accountStatus: 'active',
      },
      adminUid,
    );
    // Admin is still signed in on the main app after provisioning.
    expect(requireAuth().currentUser?.uid).toBe(adminUid);
    const { auth, db } = adminSdk();
    expect((await auth.getUser(employeeUid)).email).toBe('asha.kumar@example.com');
    expect((await auth.getUser(employeeUid)).customClaims ?? {}).not.toHaveProperty('admin');
    const profile = (await db.doc(`users/${employeeUid}`).get()).data();
    expect(profile).toMatchObject({ employeeId: 'E-001', name: 'Asha Kumar', role: 'employee', createdBy: adminUid });
    expect((await db.doc(`registrationRequests/${employeeUid}`).get()).get('status')).toBe('approved');
    const audit = await db.collection('auditLogs').where('targetEmployeeUid', '==', employeeUid).get();
    expect(audit.docs.map((d) => d.get('action'))).toContain('employee.create');
  });

  it('admin can deactivate and reactivate the employee', async () => {
    const profile = (await getDoc(doc(requireDb(), 'users', employeeUid))).data() as Parameters<
      typeof setEmployeeStatus
    >[0];
    await setEmployeeStatus(profile, 'inactive', adminUid);
    await setEmployeeStatus({ ...profile, accountStatus: 'inactive' }, 'active', adminUid);
    expect((await adminSdk().db.doc(`users/${employeeUid}`).get()).get('accountStatus')).toBe('active');
    await signOut(requireAuth());
  });

  it('employee signs in to the employee area and cannot reach admin data or escalate', async () => {
    await adminSdk().auth.updateUser(employeeUid, { password: PASSWORD });
    const { user } = await signInWithEmailAndPassword(requireAuth(), 'asha.kumar@example.com', PASSWORD);
    const session = await loadSessionDetails(user);
    expect(session.isAdminClaim).toBe(false);
    expect(roleHome(session.profile!.role)).toBe('/employee/dashboard');
    const db = requireDb();
    await expect(getDocs(collection(db, 'users'))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(getDoc(doc(db, 'users', adminUid))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(getDocs(collection(db, 'auditLogs'))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(
      setDoc(doc(db, 'users', employeeUid), { ...session.profile, role: 'super_admin', updatedAt: serverTimestamp() }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await signOut(requireAuth());
  });
});
