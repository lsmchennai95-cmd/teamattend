import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_BOOTSTRAP_EMAIL,
  assertStagingBootstrapEnv,
  bootstrapStagingSuperAdmin,
  STAGING_ORIGIN,
} from '../../scripts/dev/bootstrap-staging-super-admin.mjs';

interface MockUserRow {
  id: string;
  email?: string;
}

interface MockSuperRow {
  user_id: string;
}

function createMockAdmin({
  existingUsers = [],
  existingSupers = [],
  hasOfficeSettings = true,
  failAt = '',
}: {
  existingUsers?: MockUserRow[];
  existingSupers?: MockSuperRow[];
  hasOfficeSettings?: boolean;
  failAt?: string;
} = {}) {
  const deletedUsers: string[] = [];
  const upserts: Array<{ table: string; row: unknown }> = [];
  const inserts: Array<{ table: string; row: unknown }> = [];

  const admin = {
    auth: {
      admin: {
        listUsers: vi.fn(async () => ({ data: { users: existingUsers }, error: null })),
        createUser: vi.fn(async ({ email }: { email: string }) => ({
          data: { user: { id: 'uid-new-1', email } },
          error: null,
        })),
        deleteUser: vi.fn(async (id: string) => {
          deletedUsers.push(id);
          return { error: null };
        }),
      },
    },
    rpc: vi.fn(async (fn: string) => {
      if (fn === 'next_employee_code') return { data: 'TA-0001', error: null };
      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      const state = { filterCol: '', filterVal: '' };
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        eq: vi.fn((col: string, val: string) => {
          state.filterCol = col;
          state.filterVal = val;
          if (table === 'user_roles' && col === 'role' && val === 'super_admin') {
            return Promise.resolve({ data: existingSupers, error: null });
          }
          return chain;
        }),
        maybeSingle: vi.fn(async () => {
          if (table === 'office_settings') {
            return { data: hasOfficeSettings ? { id: 'active' } : null, error: null };
          }
          if (table === 'profiles') {
            const match = existingUsers.find((u) => u.id === state.filterVal);
            return { data: match ? { id: match.id, full_name: 'Existing Admin' } : null, error: null };
          }
          if (table === 'employees') {
            const match = existingUsers.find((u) => u.id === state.filterVal);
            return {
              data: match ? { id: 'emp-existing', employee_code: 'TA-0009', joining_date: '2026-12-01' } : null,
              error: null,
            };
          }
          return { data: null, error: null };
        }),
        upsert: vi.fn(async (row: unknown) => {
          upserts.push({ table, row });
          if (failAt === table) return { error: new Error(`Injected failure at ${table}`) };
          return { error: null };
        }),
        insert: vi.fn((row: unknown) => {
          inserts.push({ table, row });
          if (failAt === table) {
            return {
              error: new Error(`Injected failure at ${table}`),
              select: () => ({ single: async () => ({ data: null, error: new Error(`Injected failure at ${table}`) }) }),
            };
          }
          return {
            error: null,
            select: () => ({ single: async () => ({ data: { id: 'emp-new-1' }, error: null }) }),
          };
        }),
      };
      return chain;
    }),
    _state: { deletedUsers, upserts, inserts },
  };
  return admin;
}

describe('Staging Super Admin bootstrap safety', () => {
  it('enforces explicit staging mode and exact tdehjttjaweplncqnynx project ref', () => {
    expect(() => assertStagingBootstrapEnv({})).toThrow(/SUPABASE_TEST_MODE=staging/);
    expect(() =>
      assertStagingBootstrapEnv({
        SUPABASE_TEST_MODE: 'staging',
        ALLOW_HOSTED_STAGING_TESTS: 'true',
        SUPABASE_STAGING_URL: 'https://prod-other-project.supabase.co',
        SUPABASE_STAGING_SERVICE_KEY: 'key',
      }),
    ).toThrow(/tdehjttjaweplncqnynx/);

    const ok = assertStagingBootstrapEnv({
      SUPABASE_TEST_MODE: 'staging',
      ALLOW_HOSTED_STAGING_TESTS: 'true',
      SUPABASE_STAGING_URL: STAGING_ORIGIN,
      SUPABASE_STAGING_SERVICE_KEY: 'service-placeholder',
    });
    expect(ok.url).toBe(STAGING_ORIGIN);
  });

  it('rejects mismatched --email and prevents creating a duplicate Super Admin', async () => {
    const admin = createMockAdmin();
    await expect(
      bootstrapStagingSuperAdmin({
        admin,
        email: 'wrong@gmail.com',
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(/does not match approved staging bootstrap account/);

    const withExistingSuper = createMockAdmin({
      existingSupers: [{ user_id: 'other-super-uid' }],
    });
    await expect(
      bootstrapStagingSuperAdmin({
        admin: withExistingSuper,
        email: ALLOWED_BOOTSTRAP_EMAIL,
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(/A Super Admin already exists/);
  });

  it('provisions auth, profile, user_roles, employee record, balance, and audit log cleanly, and rolls back Auth user on DB failure', async () => {
    const okAdmin = createMockAdmin();
    const res = await bootstrapStagingSuperAdmin({
      admin: okAdmin,
      email: ALLOWED_BOOTSTRAP_EMAIL,
      fullName: 'Bubloo Super Admin',
      joiningDate: '2026-12-11',
      password: 'StrongPassword123!',
    });
    expect(res).toMatchObject({
      email: ALLOWED_BOOTSTRAP_EMAIL,
      role: 'super_admin',
      employeeCode: 'TA-0001',
    });
    expect(okAdmin._state.deletedUsers).toEqual([]);

    const failAdmin = createMockAdmin({ failAt: 'user_roles' });
    await expect(
      bootstrapStagingSuperAdmin({
        admin: failAdmin,
        email: ALLOWED_BOOTSTRAP_EMAIL,
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(/user_roles upsert failed/);
    expect(failAdmin._state.deletedUsers).toEqual(['uid-new-1']);
  });
});
