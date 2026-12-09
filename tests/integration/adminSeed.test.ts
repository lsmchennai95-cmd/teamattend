/**
 * Emulator-backed integration tests for scripts/admin/seed-config.mjs against demo-teamattend.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getApps as getAdminApps, initializeApp as initAdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminDb } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const PROJECT = 'demo-teamattend';

const runSeed = (extraArgs: string[] = []) =>
  run(process.execPath, ['scripts/admin/seed-config.mjs', '--project', PROJECT, ...extraArgs], {
    env: process.env,
  });

async function resetFirestore() {
  const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
  await fetch(`http://${fsHost}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}

const adminDb = () => {
  if (!getAdminApps().length) initAdminApp({ projectId: PROJECT });
  return getAdminDb();
};

describe('seed-config script (emulator)', () => {
  beforeAll(async () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST, 'run via npm run test:emulator').toBeTruthy();
    await resetFirestore();
  });

  it('seeds officeSettings and leavePolicies and logs a standardized audit entry', async () => {
    const { stdout } = await runSeed();
    expect(stdout).toContain('Configuration seeded: 3 written, 0 kept.');

    const db = adminDb();
    const office = (await db.doc('officeSettings/active').get()).data();
    expect(office).toMatchObject({ timezone: 'Asia/Kolkata', lateAfter: '10:15' });

    const trainee = (await db.doc('leavePolicies/trainee-default').get()).data();
    expect(trainee).toMatchObject({
      employmentType: 'Trainee',
      monthlyLeaveCredit: 1,
      allowedLateCount: 2,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      effectiveFrom: '2026-12-01',
      status: 'active',
    });

    const permanent = (await db.doc('leavePolicies/permanent-default').get()).data();
    expect(permanent).toMatchObject({
      employmentType: 'Permanent',
      monthlyLeaveCredit: 2,
      allowedLateCount: 4,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      effectiveFrom: '2026-12-01',
      status: 'active',
    });

    const audits = await db.collection('auditLogs').where('action', '==', 'config.seed').get();
    expect(audits.size).toBe(1);
    expect(audits.docs[0].data()).toMatchObject({
      action: 'config.seed',
      actorUid: 'system:seed',
      targetEmployeeUid: null,
      before: null,
      after: { created: 3, skipped: 0, overwrite: false },
    });
  });

  it('preserves existing documents by default and when --overwrite=false is passed', async () => {
    const db = adminDb();
    await db.doc('officeSettings/active').set({ timezone: 'UTC', lateAfter: '09:00' });

    const defaultRun = await runSeed();
    expect(defaultRun.stdout).toContain('0 written, 3 kept.');
    expect((await db.doc('officeSettings/active').get()).data()).toEqual({ timezone: 'UTC', lateAfter: '09:00' });

    const falseFlagRun = await runSeed(['--overwrite=false']);
    expect(falseFlagRun.stdout).toContain('0 written, 3 kept.');
    expect((await db.doc('officeSettings/active').get()).data()).toEqual({ timezone: 'UTC', lateAfter: '09:00' });
  });

  it('rejects invalid boolean flag values without touching Firestore', async () => {
    await expect(runSeed(['--overwrite=maybe'])).rejects.toThrow(/does not accept value "maybe"/);
  });

  it('overwrites existing documents only when --overwrite is explicitly passed and records prior values in auditLogs', async () => {
    const db = adminDb();
    const { stdout } = await runSeed(['--overwrite']);
    expect(stdout).toContain('3 written, 0 kept.');

    expect((await db.doc('officeSettings/active').get()).data()).toMatchObject({
      timezone: 'Asia/Kolkata',
      lateAfter: '10:15',
    });

    const audits = await db.collection('auditLogs').where('action', '==', 'config.seed').get();
    const overwriteAudit = audits.docs.map((d) => d.data()).find((d) => d.after?.overwrite === true);
    expect(overwriteAudit).toMatchObject({
      action: 'config.seed',
      actorUid: 'system:seed',
      targetEmployeeUid: null,
      before: {
        'officeSettings/active': { timezone: 'UTC', lateAfter: '09:00' },
      },
      after: { created: 3, skipped: 0, overwrite: true },
    });
  });
});
