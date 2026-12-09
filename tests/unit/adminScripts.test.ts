import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminScriptError,
  assertCredentialsOutsideRepo,
  buildAuditEntry,
  isValidIsoDate,
  parseArgs,
  readBooleanFlag,
} from '../../scripts/admin/_admin.mjs';
import { bootstrapSuperAdmin } from '../../scripts/admin/bootstrap-super-admin.mjs';
import { seedConfig, validateSeedConfig } from '../../scripts/admin/seed-config.mjs';

interface MockUser {
  uid: string;
  email: string;
  displayName?: string;
  customClaims?: Record<string, unknown> | null;
}

function createMockEnv(initial?: {
  users?: MockUser[];
  profiles?: Record<string, Record<string, unknown>>;
  requests?: Record<string, Record<string, unknown>>;
  transactionError?: Error;
  concurrentSuperAdmin?: { id: string; email: string };
}) {
  const authUsers = new Map<string, MockUser>();
  for (const u of initial?.users ?? []) authUsers.set(u.uid, { ...u });

  const profiles = new Map<string, Record<string, unknown>>(
    Object.entries(initial?.profiles ?? {}).map(([k, v]) => [k, { ...v }]),
  );
  const requests = new Map<string, Record<string, unknown>>(
    Object.entries(initial?.requests ?? {}).map(([k, v]) => [k, { ...v }]),
  );
  const auditLogs: Array<Record<string, unknown>> = [];
  const otherCollections = new Map<string, Map<string, Record<string, unknown>>>();

  const getStore = (name: string) => {
    if (name === 'users') return profiles;
    if (name === 'registrationRequests') return requests;
    let store = otherCollections.get(name);
    if (!store) {
      store = new Map();
      otherCollections.set(name, store);
    }
    return store;
  };

  let nextUid = 1;
  let nextAuditId = 1;

  const setCustomUserClaims = vi.fn(async (uid: string, claims: Record<string, unknown> | null) => {
    const user = authUsers.get(uid);
    if (!user) throw new Error(`Auth user ${uid} not found`);
    user.customClaims = claims ? { ...claims } : null;
  });

  const createUser = vi.fn(async (opts: { email: string; displayName?: string }) => {
    const uid = `created-uid-${nextUid++}`;
    const user: MockUser = { uid, email: opts.email, displayName: opts.displayName, customClaims: undefined };
    authUsers.set(uid, user);
    return { ...user };
  });

  const auth = {
    getUserByEmail: vi.fn(async (email: string) => {
      for (const user of authUsers.values()) {
        if (user.email.toLowerCase() === email.toLowerCase()) return { ...user };
      }
      const err = new Error('User not found') as Error & { code: string };
      err.code = 'auth/user-not-found';
      throw err;
    }),
    createUser,
    setCustomUserClaims,
    generatePasswordResetLink: vi.fn(async (email: string) => `https://example.test/reset?email=${email}`),
  };

  const makeSnap = (id: string, data: Record<string, unknown> | undefined) => ({
    id,
    exists: data !== undefined,
    data: () => (data ? { ...data } : undefined),
    get: (field: string) => (data ? data[field] : undefined),
  });

  const db = {
    collection: (name: string) => {
      const store = getStore(name);
      return {
        doc: (id?: string) => {
          const docId = id ?? `auto-${nextAuditId++}`;
          return {
            _collection: name,
            _id: docId,
            get: async () => makeSnap(docId, store.get(docId)),
            create: async (payload: Record<string, unknown>) => {
              if (store.has(docId)) {
                const err = new Error(`ALREADY_EXISTS: ${name}/${docId}`) as Error & { code: number };
                err.code = 6;
                throw err;
              }
              store.set(docId, { ...payload });
            },
            set: async (payload: Record<string, unknown>) => {
              store.set(docId, { ...payload });
            },
          };
        },
        add: async (payload: Record<string, unknown>) => {
          if (name === 'auditLogs') auditLogs.push({ ...payload });
          else store.set(`auto-${nextAuditId++}`, { ...payload });
        },
        where: (field: string, _op: string, value: unknown) => ({
          _isQuery: true,
          _collection: name,
          _field: field,
          _value: value,
          get: async () => {
            const docs = [...store.entries()]
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => makeSnap(id, data));
            return { docs, size: docs.length };
          },
        }),
      };
    },
    runTransaction: async (fn: (tx: unknown) => Promise<void>) => {
      if (initial?.transactionError) throw initial.transactionError;
      const pendingOps: Array<() => void> = [];
      const tx = {
        get: async (refOrQuery: {
          _isQuery?: boolean;
          _collection?: string;
          _id?: string;
          _field?: string;
          _value?: unknown;
        }) => {
          if (refOrQuery._isQuery) {
            const store = getStore(refOrQuery._collection!);
            const docs = [...store.entries()]
              .filter(([, data]) => data[refOrQuery._field!] === refOrQuery._value)
              .map(([id, data]) => makeSnap(id, data));
            if (initial?.concurrentSuperAdmin) {
              docs.push(
                makeSnap(initial.concurrentSuperAdmin.id, {
                  uid: initial.concurrentSuperAdmin.id,
                  email: initial.concurrentSuperAdmin.email,
                  role: 'super_admin',
                }),
              );
            }
            return { docs, size: docs.length };
          }
          const store = getStore(refOrQuery._collection!);
          return makeSnap(refOrQuery._id!, store.get(refOrQuery._id!));
        },
        set: (ref: { _collection: string; _id: string }, data: Record<string, unknown>) => {
          pendingOps.push(() => {
            if (ref._collection === 'auditLogs') auditLogs.push({ ...data });
            else getStore(ref._collection).set(ref._id, { ...data });
          });
        },
        update: (ref: { _collection: string; _id: string }, data: Record<string, unknown>) => {
          pendingOps.push(() => {
            const store = getStore(ref._collection);
            const cur = store.get(ref._id);
            if (!cur) throw new Error(`Missing doc ${ref._collection}/${ref._id}`);
            store.set(ref._id, { ...cur, ...data });
          });
        },
      };
      await fn(tx);
      for (const op of pendingOps) op();
    },
  };

  return { auth, db, authUsers, profiles, requests, auditLogs, getStore };
}

describe('admin CLI helpers (_admin.mjs)', () => {
  it('parses boolean flags strictly without coercing false strings to true', () => {
    expect(parseArgs(['--overwrite'], { booleanFlags: ['overwrite'] })).toEqual({ overwrite: true });
    expect(parseArgs(['--no-overwrite'], { booleanFlags: ['overwrite'] })).toEqual({ overwrite: false });
    expect(parseArgs(['--overwrite=false'], { booleanFlags: ['overwrite'] })).toEqual({ overwrite: false });
    expect(parseArgs(['--overwrite', 'false'], { booleanFlags: ['overwrite'] })).toEqual({ overwrite: false });
    expect(parseArgs(['--overwrite=true'], { booleanFlags: ['overwrite'] })).toEqual({ overwrite: true });

    expect(() => parseArgs(['--overwrite=maybe'], { booleanFlags: ['overwrite'] })).toThrow(AdminScriptError);
    expect(() => parseArgs(['--yes', 'nope'], { booleanFlags: ['yes'] })).toThrow(AdminScriptError);
    expect(readBooleanFlag({ overwrite: undefined }, 'overwrite')).toBe(false);
    expect(readBooleanFlag({ overwrite: false }, 'overwrite')).toBe(false);
    expect(readBooleanFlag({ overwrite: true }, 'overwrite')).toBe(true);
    expect(() => readBooleanFlag({ overwrite: 'false' }, 'overwrite')).toThrow(AdminScriptError);
  });

  it('rejects service-account paths inside the repository and accepts external paths', () => {
    expect(() => assertCredentialsOutsideRepo(path.resolve('package.json'))).toThrow(/inside the repository/);

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'teamattend-test-'));
    const fakeKeyFile = path.join(tmpDir, 'dummy.json');
    writeFileSync(fakeKeyFile, '{}', 'utf8');
    try {
      expect(() => assertCredentialsOutsideRepo(fakeKeyFile)).not.toThrow();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates real ISO calendar dates', () => {
    expect(isValidIsoDate('2026-12-01')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
  });

  it('builds consistent audit log entries matching firestore.rules schema', () => {
    const entry = buildAuditEntry({ action: 'config.seed', actorUid: 'system:seed', after: { created: 3 } });
    expect(Object.keys(entry).sort()).toEqual([
      'action',
      'actorUid',
      'after',
      'before',
      'targetEmployeeUid',
      'timestamp',
    ]);
    expect(entry.targetEmployeeUid).toBeNull();
    expect(entry.before).toBeNull();
    expect(() => buildAuditEntry({ action: 'a'.repeat(61), actorUid: 'system:seed' })).toThrow(AdminScriptError);
  });
});

describe('bootstrapSuperAdmin safety', () => {
  it('rolls back newly applied admin claims on Firestore failure while preserving unrelated claims', async () => {
    const env = createMockEnv({
      users: [{ uid: 'u1', email: 'boss@example.com', customClaims: { department: 'ops', level: 3 } }],
      transactionError: new Error('Simulated Firestore failure'),
    });

    await expect(
      bootstrapSuperAdmin({ email: 'boss@example.com' }, { auth: env.auth, db: env.db }),
    ).rejects.toThrow('Simulated Firestore failure');

    expect(env.auth.setCustomUserClaims).toHaveBeenNthCalledWith(1, 'u1', {
      department: 'ops',
      level: 3,
      admin: true,
      role: 'super_admin',
    });
    expect(env.auth.setCustomUserClaims).toHaveBeenNthCalledWith(2, 'u1', {
      department: 'ops',
      level: 3,
    });
    expect(env.authUsers.get('u1')?.customClaims).toEqual({ department: 'ops', level: 3 });
  });

  it('rolls back claims to null when the user had no previous claims and a concurrent super_admin fails the transaction', async () => {
    const env = createMockEnv({
      concurrentSuperAdmin: { id: 'other-uid', email: 'other@example.com' },
    });

    await expect(
      bootstrapSuperAdmin({ email: 'new.admin@example.com' }, { auth: env.auth, db: env.db }),
    ).rejects.toThrow(/Another super_admin already exists/);

    const createdUser = [...env.authUsers.values()][0];
    expect(createdUser.customClaims).toBeNull();
  });

  it('prevents duplicate super_admin before creating an Auth user or setting claims', async () => {
    const env = createMockEnv({
      profiles: {
        'existing-sa': { uid: 'existing-sa', email: 'first@example.com', role: 'super_admin', accountStatus: 'active' },
      },
    });

    await expect(
      bootstrapSuperAdmin({ email: 'second@example.com' }, { auth: env.auth, db: env.db }),
    ).rejects.toThrow(/Another super_admin already exists \(first@example\.com\)/);

    expect(env.auth.createUser).not.toHaveBeenCalled();
    expect(env.auth.setCustomUserClaims).not.toHaveBeenCalled();
  });

  it('verifies existing Auth and profile email against --email before making changes', async () => {
    const env = createMockEnv({
      users: [{ uid: 'u-mismatch', email: 'real@example.com', customClaims: { tag: 'x' } }],
      profiles: {
        'u-mismatch': {
          uid: 'u-mismatch',
          email: 'different@example.com',
          role: 'employee',
          accountStatus: 'active',
        },
      },
    });

    await expect(
      bootstrapSuperAdmin({ email: 'real@example.com' }, { auth: env.auth, db: env.db }),
    ).rejects.toThrow(/does not match --email/);

    expect(env.auth.setCustomUserClaims).not.toHaveBeenCalled();
  });

  it('preserves existing employee data and unrelated claims on existing/super_admin accounts', async () => {
    const env = createMockEnv({
      users: [{ uid: 'emp-1', email: 'admin@example.com', customClaims: { department: 'hr' } }],
      profiles: {
        'emp-1': {
          uid: 'emp-1',
          employeeId: 'E-042',
          name: 'Priya Nair',
          email: 'admin@example.com',
          role: 'employee',
          employmentType: 'Permanent',
          joiningDate: '2025-01-15',
          assignedPolicyId: 'permanent-default',
          accountStatus: 'inactive',
          createdBy: 'legacy-import',
        },
      },
    });

    const result = await bootstrapSuperAdmin(
      { email: '  ADMIN@example.com ', name: 'Ignored Override', employeeId: 'SA-999' },
      { auth: env.auth, db: env.db },
    );

    expect(result).toMatchObject({ uid: 'emp-1', email: 'admin@example.com', created: false });
    expect(env.authUsers.get('emp-1')?.customClaims).toEqual({
      department: 'hr',
      admin: true,
      role: 'super_admin',
    });
    expect(env.profiles.get('emp-1')).toMatchObject({
      uid: 'emp-1',
      employeeId: 'E-042',
      name: 'Priya Nair',
      email: 'admin@example.com',
      role: 'super_admin',
      employmentType: 'Permanent',
      joiningDate: '2025-01-15',
      assignedPolicyId: 'permanent-default',
      accountStatus: 'active',
      createdBy: 'legacy-import',
      updatedBy: 'system:bootstrap',
    });
    expect(env.auditLogs).toHaveLength(1);
    expect(env.auditLogs[0]).toMatchObject({
      action: 'super_admin.bootstrap',
      actorUid: 'system:bootstrap',
      targetEmployeeUid: 'emp-1',
      before: { role: 'employee', accountStatus: 'inactive' },
      after: { role: 'super_admin', accountStatus: 'active' },
    });
  });
});

describe('seed-config validation and overwrite behavior', () => {
  const validConfig = JSON.parse(readFileSync(path.resolve('scripts/admin/seed-config.json'), 'utf8')) as Record<
    string,
    unknown
  >;

  it('accepts scripts/admin/seed-config.json with expected business policy values', () => {
    expect(() => validateSeedConfig(validConfig)).not.toThrow();
  });

  it('rejects invalid officeSettings timezone and lateAfter', () => {
    expect(() =>
      validateSeedConfig({
        ...validConfig,
        officeSettings: { active: { timezone: 'Mars/Olympus', lateAfter: '10:15' } },
      }),
    ).toThrow(/invalid IANA timezone/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        officeSettings: { active: { timezone: 'Asia/Kolkata', lateAfter: '25:00' } },
      }),
    ).toThrow(/lateAfter/);
  });

  it('rejects invalid leave-policy dates, numbers, status, carry-forward settings, and employment types', () => {
    const policies = validConfig.leavePolicies as Record<string, Record<string, unknown>>;

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: { ...policies, 'trainee-default': { ...policies['trainee-default'], effectiveFrom: '2026-02-30' } },
      }),
    ).toThrow(/effectiveFrom/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: {
          ...policies,
          'trainee-default': { ...policies['trainee-default'], effectiveUntil: '2026-11-30' },
        },
      }),
    ).toThrow(/effectiveUntil/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: { ...policies, 'trainee-default': { ...policies['trainee-default'], monthlyLeaveCredit: 1.25 } },
      }),
    ).toThrow(/monthlyLeaveCredit/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: { ...policies, 'trainee-default': { ...policies['trainee-default'], allowedLateCount: -1 } },
      }),
    ).toThrow(/allowedLateCount/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: { ...policies, 'trainee-default': { ...policies['trainee-default'], lateDeduction: null } },
      }),
    ).toThrow(/lateDeduction/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: { ...policies, 'trainee-default': { ...policies['trainee-default'], status: 'archived' } },
      }),
    ).toThrow(/status/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: {
          ...policies,
          'trainee-default': {
            ...policies['trainee-default'],
            carryForwardEnabled: false,
            maximumCarryForward: 5,
          },
        },
      }),
    ).toThrow(/maximumCarryForward/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: {
          ...policies,
          'trainee-default': { ...policies['trainee-default'], employmentType: 'Permanent' },
        },
      }),
    ).toThrow(/expected employmentType "Trainee"/);

    expect(() =>
      validateSeedConfig({
        ...validConfig,
        leavePolicies: {
          ...policies,
          'permanent-default': { ...policies['permanent-default'], employmentType: 'Trainee' },
        },
      }),
    ).toThrow(/expected employmentType "Permanent"/);
  });

  it('rejects invalid holidays and performs no writes when any entry is invalid', async () => {
    const env = createMockEnv();
    await expect(
      seedConfig(
        {
          ...validConfig,
          holidays: { bad: { name: 'Bad Holiday', date: '2026-02-29' } },
        },
        { db: env.db, overwrite: false },
      ),
    ).rejects.toThrow(/holidays\/bad/);

    expect(env.getStore('officeSettings').size).toBe(0);
    expect(env.getStore('leavePolicies').size).toBe(0);
    expect(env.auditLogs).toHaveLength(0);
  });

  it('preserves existing documents by default and overwrites only when overwrite is true', async () => {
    const env = createMockEnv();
    const first = await seedConfig(validConfig, { db: env.db, overwrite: false });
    expect(first).toMatchObject({ created: 3, skipped: 0, overwrite: false });

    // Simulate manual customization of officeSettings/active
    env.getStore('officeSettings').set('active', { timezone: 'UTC', lateAfter: '09:30' });

    const second = await seedConfig(validConfig, { db: env.db, overwrite: false });
    expect(second).toMatchObject({ created: 0, skipped: 3, overwrite: false });
    expect(env.getStore('officeSettings').get('active')).toEqual({ timezone: 'UTC', lateAfter: '09:30' });
    expect(env.auditLogs[1]).toMatchObject({
      action: 'config.seed',
      actorUid: 'system:seed',
      targetEmployeeUid: null,
      before: null,
      after: { created: 0, skipped: 3, overwrite: false },
    });

    const third = await seedConfig(validConfig, { db: env.db, overwrite: true });
    expect(third).toMatchObject({ created: 3, skipped: 0, overwrite: true });
    expect(env.getStore('officeSettings').get('active')).toMatchObject({ timezone: 'Asia/Kolkata', lateAfter: '10:15' });
    expect(env.auditLogs[2]).toMatchObject({
      action: 'config.seed',
      actorUid: 'system:seed',
      targetEmployeeUid: null,
      before: {
        'officeSettings/active': { timezone: 'UTC', lateAfter: '09:30' },
      },
      after: { created: 3, skipped: 0, overwrite: true },
    });
  });
});
