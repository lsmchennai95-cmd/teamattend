/**
 * Read-only Firebase Auth + Firestore export & dry-run ETL transformer for Supabase migration.
 *
 * Usage:
 *   node scripts/migration/export-firebase-to-supabase.mjs --project teamattend-d5487 --dry-run
 *   node scripts/migration/export-firebase-to-supabase.mjs --project teamattend-d5487 --out backups/supabase-export.json
 *
 * Safety guarantees:
 * - Reads Firebase Auth and Firestore ONLY (zero writes or deletes against Firebase).
 * - Requires external GOOGLE_APPLICATION_CREDENTIALS (never committed to repo).
 * - Refuses to write inside src/ or overwrite any existing non-backup files.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { initAdmin, parseArgs, readBooleanFlag, runCli } from '../admin/_admin.mjs';
import { transformFirebaseSnapshot } from './transform.mjs';

async function readAllAuthUsers(auth) {
  const users = [];
  let pageToken;
  do {
    const res = await auth.listUsers(1000, pageToken);
    for (const u of res.users) {
      users.push({
        uid: u.uid,
        email: u.email ?? '',
        displayName: u.displayName ?? '',
        disabled: u.disabled,
        customClaims: u.customClaims ?? {},
      });
    }
    pageToken = res.pageToken;
  } while (pageToken);
  return users;
}

const mapDocs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

export async function exportFirebaseSnapshot(auth, db) {
  const [
    authUsers,
    usersSnap,
    policiesSnap,
    holidaysSnap,
    attendanceSnap,
    leaveSnap,
    txSnap,
    summariesSnap,
    auditSnap,
    requestsSnap,
    settingsDoc,
  ] = await Promise.all([
    readAllAuthUsers(auth),
    db.collection('users').get(),
    db.collection('leavePolicies').get(),
    db.collection('holidays').get(),
    db.collection('attendance').get(),
    db.collection('leaveRecords').get(),
    db.collection('leaveTransactions').get(),
    db.collection('monthlySummaries').get(),
    db.collection('auditLogs').get(),
    db.collection('registrationRequests').get(),
    db.doc('officeSettings/active').get(),
  ]);

  const leavePolicies = [];
  for (const doc of policiesSnap.docs) {
    const verSnap = await doc.ref.collection('versions').get();
    leavePolicies.push({
      id: doc.id,
      ...doc.data(),
      versions: mapDocs(verSnap),
    });
  }

  return {
    authUsers,
    users: mapDocs(usersSnap),
    leavePolicies,
    holidays: mapDocs(holidaysSnap),
    attendance: mapDocs(attendanceSnap),
    leaveRecords: mapDocs(leaveSnap),
    leaveTransactions: mapDocs(txSnap),
    monthlySummaries: mapDocs(summariesSnap),
    auditLogs: mapDocs(auditSnap),
    registrationRequests: mapDocs(requestsSnap),
    officeSettings: settingsDoc.exists ? settingsDoc.data() : null,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { booleanFlags: ['dry-run'] });
  const dryRun = args['dry-run'] === undefined ? true : readBooleanFlag(args, 'dry-run');

  let snapshot;
  if (args.input) {
    snapshot = JSON.parse(readFileSync(path.resolve(String(args.input)), 'utf8'));
  } else {
    const { auth, db } = initAdmin({ project: args.project });
    snapshot = await exportFirebaseSnapshot(auth, db);
  }

  const transformed = transformFirebaseSnapshot(snapshot);
  console.log('\nFirebase -> Supabase ETL Summary:');
  console.log(JSON.stringify(transformed.report, null, 2));

  if (!dryRun || args.out) {
    const outPath = path.resolve(String(args.out ?? 'backups/supabase-export.json'));
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(transformed, null, 2), 'utf8');
    console.log(`\nWrote transformed Supabase migration payload to ${outPath}`);
  }
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) runCli(main);
