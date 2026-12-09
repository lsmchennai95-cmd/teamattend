#!/usr/bin/env node
// Provisions the initial TeamAttend super administrator with the Firebase Admin SDK.
//
//   npm run admin:bootstrap -- --project <projectId> --email <email> [--name "Full Name"] [--employee-id SA-001] --yes
//
// Idempotent: re-running for the same account re-applies claims and role without duplicating data.
// Refuses to run if a DIFFERENT account is already super_admin.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FieldValue } from 'firebase-admin/firestore';
import { buildAuditEntry, fail, initAdmin, officeToday, parseArgs, runCli } from './_admin.mjs';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function normalizeBootstrapEmail(rawEmail) {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) fail('Provide a valid --email for the super administrator.');
  return email;
}

export async function bootstrapSuperAdmin(options, deps) {
  const { auth, db, today = officeToday } = deps;
  const email = normalizeBootstrapEmail(options?.email);

  let employeeId = 'SA-001';
  if (options?.employeeId !== undefined) {
    if (typeof options.employeeId !== 'string' || !options.employeeId.trim() || options.employeeId.trim().length > 40) {
      fail('Provide a valid --employee-id (1-40 characters).');
    }
    employeeId = options.employeeId.trim();
  }

  const rawName = options?.name;
  if (rawName !== undefined && rawName !== true && typeof rawName !== 'string') {
    fail('Provide a valid string for --name.');
  }
  if (rawName === true) {
    fail('Provide a valid string for --name.');
  }

  // 1. Look up any existing Auth account first (without creating yet) and verify its email.
  let user = null;
  let created = false;
  try {
    user = await auth.getUserByEmail(email);
  } catch (error) {
    if (error?.code !== 'auth/user-not-found') throw error;
  }

  if (user) {
    const authEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (authEmail !== email) {
      fail(`Firebase Auth user email (${authEmail || 'missing'}) does not match --email (${email}).`);
    }
  }

  // 2. Refuse to proceed if a DIFFERENT account is already super_admin (before creating Auth user or setting claims).
  const supers = await db.collection('users').where('role', '==', 'super_admin').get();
  const other = supers.docs.find((d) => !user || d.id !== user.uid);
  if (other) fail(`Another super_admin already exists (${other.get('email')}). Refusing to create a second one.`);

  // 3. If Auth user exists and already has a Firestore profile, verify its email before touching claims.
  if (user) {
    const precheckSnap = await db.collection('users').doc(user.uid).get();
    if (precheckSnap.exists) {
      const profileEmail = String(precheckSnap.get('email') ?? '')
        .trim()
        .toLowerCase();
      if (profileEmail !== email) {
        fail(`Existing profile email (${profileEmail || 'missing'}) does not match --email (${email}).`);
      }
      const profileUid = precheckSnap.get('uid');
      if (profileUid && profileUid !== user.uid) {
        fail(`Existing profile uid (${profileUid}) does not match Auth uid (${user.uid}).`);
      }
    }
  }

  // 4. Create the Firebase Auth account only after pre-flight checks pass (no password is ever set).
  if (!user) {
    const displayName = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : undefined;
    user = await auth.createUser({ email, emailVerified: false, displayName });
    created = true;
  }

  const uid = user.uid;
  const name = (typeof rawName === 'string' && rawName.trim()) || user.displayName || email.split('@')[0];

  // 5. Snapshot existing claims and apply admin + super_admin while preserving unrelated claims.
  const previousClaims = user.customClaims ? { ...user.customClaims } : null;
  await auth.setCustomUserClaims(uid, { ...(user.customClaims ?? {}), admin: true, role: 'super_admin' });

  // 6. Provision users/{uid}, approve pending request, and write audit log; roll back claims on failure.
  const profileRef = db.collection('users').doc(uid);
  const requestRef = db.collection('registrationRequests').doc(uid);
  const supersQuery = db.collection('users').where('role', '==', 'super_admin');

  try {
    await db.runTransaction(async (tx) => {
      const [supersSnap, profileSnap, requestSnap] = await Promise.all([
        tx.get(supersQuery),
        tx.get(profileRef),
        tx.get(requestRef),
      ]);

      const conflicting = supersSnap.docs.find((d) => d.id !== uid);
      if (conflicting) {
        fail(`Another super_admin already exists (${conflicting.get('email')}). Refusing to create a second one.`);
      }

      if (profileSnap.exists) {
        const profileEmail = String(profileSnap.get('email') ?? '')
          .trim()
          .toLowerCase();
        if (profileEmail !== email) {
          fail(`Existing profile email (${profileEmail || 'missing'}) does not match --email (${email}).`);
        }
        tx.update(profileRef, {
          role: 'super_admin',
          accountStatus: 'active',
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: 'system:bootstrap',
        });
      } else {
        tx.set(profileRef, {
          uid,
          employeeId,
          name,
          email,
          role: 'super_admin',
          employmentType: 'Permanent',
          joiningDate: today(),
          assignedPolicyId: '',
          accountStatus: 'active',
          createdAt: FieldValue.serverTimestamp(),
          createdBy: 'system:bootstrap',
        });
      }

      if (requestSnap.exists && requestSnap.get('status') === 'pending') {
        tx.update(requestRef, { status: 'approved' });
      }

      tx.set(
        db.collection('auditLogs').doc(),
        buildAuditEntry({
          action: 'super_admin.bootstrap',
          actorUid: 'system:bootstrap',
          targetEmployeeUid: uid,
          before: profileSnap.exists
            ? {
                role: profileSnap.get('role') ?? null,
                accountStatus: profileSnap.get('accountStatus') ?? null,
              }
            : null,
          after: { role: 'super_admin', accountStatus: 'active' },
        }),
      );
    });
  } catch (error) {
    try {
      await auth.setCustomUserClaims(uid, previousClaims);
    } catch (rollbackError) {
      console.error('Failed to roll back custom claims after Firestore failure:', rollbackError);
    }
    throw error;
  }

  const passwordResetLink = created ? await auth.generatePasswordResetLink(email) : null;
  return { uid, email, created, passwordResetLink };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { booleanFlags: ['yes'] });
  const email = normalizeBootstrapEmail(args.email);
  const { auth, db } = initAdmin(args);

  const result = await bootstrapSuperAdmin(
    {
      email,
      name: args.name,
      employeeId: args['employee-id'],
    },
    { auth, db },
  );

  console.log(`✔ Super admin ready: ${result.email} (uid ${result.uid})`);
  console.log('  claims: { admin: true, role: "super_admin" } · users/{uid}: role super_admin, accountStatus active');
  if (result.created) {
    console.log('\n  The account was just created and has no password. Open this one-time link to set it:');
    console.log(`  ${result.passwordResetLink}`);
    console.log('  (Or use "Forgot password?" on the TeamAttend sign-in page.)');
  } else {
    console.log('  Existing account: sign out and back in so the new claims take effect.');
  }
  process.exit(0);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  runCli(main);
}
