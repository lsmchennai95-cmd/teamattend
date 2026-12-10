#!/usr/bin/env node
// Promotes an existing employee to administrator, sets an admin's permissions, or demotes an admin,
// using the Firebase Admin SDK. Only trusted code may set custom claims; the browser never can.
//
//   npm run admin:set-role -- --project <projectId> --email <email> --role admin [--perms policies] --yes
//   npm run admin:set-role -- --project <projectId> --email <email> --role employee --yes
//
// Claims written: { admin: true, role: 'admin', perms: [...] } for admins; admin/role/perms removed for
// employees. Unrelated claims are preserved. users/{uid}.role is updated as a DISPLAY MIRROR only.
// The Super Admin account is never changed here (see bootstrap-super-admin.mjs).
// After a change the person must sign out and back in (the app also refreshes claims on demand).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FieldValue } from 'firebase-admin/firestore';
import { buildAuditEntry, fail, initAdmin, parseArgs, runCli } from './_admin.mjs';

export const KNOWN_PERMS = ['policies'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function parseRoleOptions(raw) {
  const email = typeof raw?.email === 'string' ? raw.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) fail('Provide a valid --email.');
  const role = raw?.role;
  if (role !== 'admin' && role !== 'employee') fail('Provide --role admin or --role employee.');
  let perms = [];
  if (raw?.perms !== undefined) {
    if (role !== 'admin') fail('--perms applies to --role admin only.');
    if (typeof raw.perms !== 'string') fail('Provide --perms as a comma-separated list, e.g. --perms policies.');
    perms = [
      ...new Set(
        raw.perms
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      ),
    ];
    const unknown = perms.filter((p) => !KNOWN_PERMS.includes(p));
    if (unknown.length) fail(`Unknown permission(s): ${unknown.join(', ')}. Known: ${KNOWN_PERMS.join(', ')}.`);
  }
  return { email, role, perms };
}

/** Pure: the claims to write, preserving unrelated claims. */
export function nextClaims(current, role, perms) {
  const rest = { ...(current ?? {}) };
  delete rest.admin;
  delete rest.role;
  delete rest.perms;
  return role === 'admin' ? { ...rest, admin: true, role: 'admin', perms } : rest;
}

export async function setRole(options, deps) {
  const { auth, db } = deps;
  const { email, role, perms } = parseRoleOptions(options);

  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (error) {
    if (error?.code === 'auth/user-not-found')
      fail(`No Firebase Auth account for ${email}. Create the employee first.`);
    throw error;
  }
  const uid = user.uid;
  const previousClaims = user.customClaims ?? {};
  if (previousClaims.role === 'super_admin') fail('This is the Super Admin account; set-role never changes it.');

  const profileRef = db.collection('users').doc(uid);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) fail(`users/${uid} does not exist. Create the employee profile first.`);
  if (profileSnap.get('role') === 'super_admin') fail('This is the Super Admin profile; set-role never changes it.');

  const claims = nextClaims(previousClaims, role, perms);
  await auth.setCustomUserClaims(uid, claims);
  try {
    await db.runTransaction(async (tx) => {
      tx.update(profileRef, { role, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'system:set-role' });
      tx.set(
        db.collection('auditLogs').doc(),
        buildAuditEntry({
          action: 'role.change',
          actorUid: 'system:set-role',
          targetEmployeeUid: uid,
          before: { role: profileSnap.get('role') ?? null, perms: previousClaims.perms ?? [] },
          after: { role, perms },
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
  return { uid, email, role, perms, claims };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { booleanFlags: ['yes'] });
  parseRoleOptions(args); // validate before connecting
  const { auth, db } = initAdmin(args);
  const result = await setRole(args, { auth, db });
  console.log(
    `✔ ${result.email} (uid ${result.uid}) is now ${result.role}${result.perms.length ? ` with perms [${result.perms.join(', ')}]` : ''}.`,
  );
  console.log('  They must sign out and back in for the new claims to apply.');
  process.exit(0);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  runCli(main);
}
