import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { evaluatePasswordStrength, mapAuthCallbackError } from '@/features/auth/utils/authHelpers';
import { getSiteUrl } from '@/lib/siteUrl';
import { EdgeFunctionCallError } from '@/services/supabase/edgeFunctions';
import { resolveFrontendSiteUrl, safeAuthNextPath } from '@/services/supabase/siteUrl';

const { authMock, functionsInvokeMock, clientAuthHolder } = vi.hoisted(() => {
  const holder: { getSession?: ReturnType<typeof vi.fn> } = {};
  return {
    clientAuthHolder: holder,
    authMock: {
      resetPasswordForEmail: vi.fn(),
      updateUser: vi.fn(),
      exchangeCodeForSession: vi.fn(),
      verifyOtp: vi.fn(),
      signUp: vi.fn(),
      signOut: vi.fn(),
      getSession: (...args: unknown[]) => (holder.getSession ? holder.getSession(...args) : undefined),
    },
    functionsInvokeMock: vi.fn(),
  };
});

vi.mock('@/services/supabase/client', () => ({
  supabaseReady: true,
  supabaseConfigError: null,
  SupabaseNotConfiguredError: class extends Error {},
  supabase: {
    auth: {
      ...authMock,
      get getSession() {
        return clientAuthHolder.getSession;
      },
    },
    functions: { invoke: functionsInvokeMock },
  },
  requireSupabase: () => ({
    auth: {
      ...authMock,
      get getSession() {
        return clientAuthHolder.getSession;
      },
    },
    functions: { invoke: functionsInvokeMock },
  }),
}));

import {
  exchangeAuthCode,
  needsPasswordSetup,
  resetPassword,
  updatePassword,
  verifyAuthOtpToken,
} from '@/services/supabase/auth.service';
import { permanentlyDeleteEmployee } from '@/services/supabase/employees.service';

describe('Authentication Redirects, Callback Mapping & Permanent Deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clientAuthHolder.getSession = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('resolves site URL from VITE_SITE_URL with trailing slashes stripped and falls back to window.location.origin when unset', () => {
    expect(getSiteUrl('https://teamattend.pages.dev///')).toBe('https://teamattend.pages.dev');
    expect(getSiteUrl('http://localhost:5173/')).toBe('http://localhost:5173');
    expect(resolveFrontendSiteUrl('https://teamattend.pages.dev/')).toBe('https://teamattend.pages.dev');

    const prevWindow = globalThis.window;
    vi.stubGlobal('window', { location: { origin: 'https://teamattend.pages.dev/' } });
    try {
      expect(getSiteUrl('')).toBe('https://teamattend.pages.dev');
      expect(getSiteUrl('not-a-valid-url')).toBe('https://teamattend.pages.dev');
    } finally {
      vi.stubGlobal('window', prevWindow);
    }
  });

  it('allows only allowlisted internal paths for auth callback next parameter', () => {
    expect(safeAuthNextPath('/auth/set-password')).toBe('/auth/set-password');
    expect(safeAuthNextPath('/auth/reset-password')).toBe('/auth/reset-password');
    expect(safeAuthNextPath('/auth/login')).toBe('/auth/login');
    expect(safeAuthNextPath('https://evil.example/phish', '/login')).toBe('/login');
    expect(safeAuthNextPath('//evil.example/phish', '/login')).toBe('/login');
    expect(safeAuthNextPath('/unknown-route', '/login')).toBe('/login');
  });

  it('uses getSiteUrl() + /auth/reset-password for recovery and marks password_set metadata after password setup', async () => {
    vi.stubEnv('VITE_SITE_URL', 'https://teamattend.pages.dev/');
    authMock.resetPasswordForEmail.mockResolvedValue({ error: null });
    await resetPassword('USER@Company.com');

    expect(authMock.resetPasswordForEmail).toHaveBeenCalledWith('user@company.com', {
      redirectTo: 'https://teamattend.pages.dev/auth/reset-password',
    });

    authMock.updateUser.mockResolvedValue({ error: null });
    await updatePassword('StrongPass!2026', true);
    expect(authMock.updateUser).toHaveBeenNthCalledWith(1, { password: 'StrongPass!2026' });
    expect(authMock.updateUser).toHaveBeenNthCalledWith(2, {
      data: { password_set: true, onboarding_completed: true },
    });

    expect(needsPasswordSetup(null)).toBe(false);
    expect(
      needsPasswordSetup({
        id: 'u-invited',
        last_sign_in_at: '2026-12-15T10:00:00Z',
        user_metadata: { password_set: false },
      } as never),
    ).toBe(true);
    expect(
      needsPasswordSetup({
        id: 'u-done',
        last_sign_in_at: '2026-12-15T10:00:00Z',
        user_metadata: { password_set: true },
      } as never),
    ).toBe(false);
    expect(
      needsPasswordSetup({
        id: 'u-legacy',
        last_sign_in_at: '2026-12-10T10:00:00Z',
        user_metadata: {},
      } as never),
    ).toBe(false);

    authMock.exchangeCodeForSession.mockResolvedValue({ error: null });
    await exchangeAuthCode('pkce-code-123');
    expect(authMock.exchangeCodeForSession).toHaveBeenCalledWith('pkce-code-123');

    authMock.verifyOtp.mockResolvedValue({ error: null });
    await verifyAuthOtpToken('hash-abc', 'invite');
    expect(authMock.verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash-abc', type: 'invite' });
  });

  it('maps expired, used, denied, and invalid callback errors accurately without exposing raw tokens', () => {
    expect(
      mapAuthCallbackError({ errorCode: 'otp_expired', flowType: 'invite', nextPath: '/auth/set-password' }),
    ).toBe('invite_expired');

    expect(
      mapAuthCallbackError({ errorCode: 'otp_expired', flowType: 'recovery', nextPath: '/auth/reset-password' }),
    ).toBe('recovery_expired');

    expect(
      mapAuthCallbackError({ errorDescription: 'Email link has already been used' }),
    ).toBe('token_already_used');

    expect(
      mapAuthCallbackError({ errorCode: 'access_denied' }),
    ).toBe('access_denied');

    expect(
      mapAuthCallbackError({ errorCode: 'validation_failed', errorDescription: 'Invalid token' }),
    ).toBe('invalid_token');
  });

  it('evaluates password strength accurately for Set Password / Reset Password UX', () => {
    expect(evaluatePasswordStrength('short').label).toBe('Too short');
    expect(evaluatePasswordStrength('lowercaseonly').label).toBe('Fair');
    expect(evaluatePasswordStrength('StrongPass!2026').label).toBe('Strong');
  });

  it('enforces strict server-side Super Admin checks, FK cleanup, and non-PII auditing for permanent deletion', async () => {
    functionsInvokeMock.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await permanentlyDeleteEmployee('emp-uid-99');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-delete-employee', {
      body: { targetUserId: 'emp-uid-99' },
    });

    const deleteFnCode = readFileSync(path.resolve('supabase/functions/admin-delete-employee/index.ts'), 'utf8');
    expect(deleteFnCode).toContain("if (!isSuperAdmin)");
    expect(deleteFnCode).toContain("if (targetUserId === user.id)");
    expect(deleteFnCode).toContain("Cannot delete the last active Super Admin.");
    expect(deleteFnCode).toContain("adminClient.rpc('admin_purge_employee_data'");
    expect(deleteFnCode).toContain('adminClient.auth.admin.deleteUser(targetUserId)');
    expect(deleteFnCode).toContain('corsPreflightResponse(cors.headers)');
    expect(deleteFnCode).not.toContain('employees(account_status)');

    const sharedCorsCode = readFileSync(path.resolve('supabase/functions/_shared/adminCors.ts'), 'utf8');
    expect(sharedCorsCode).not.toContain('corsOrigin ??');
    expect(sharedCorsCode).toContain('SITE_URL must be a public HTTPS URL');
    expect(sharedCorsCode).toContain('x-region, x-supabase-api-version');

    const migrationSql = readFileSync(
      path.resolve('supabase/migrations/202612140001_employee_permanent_delete.sql'),
      'utf8',
    );
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.admin_purge_employee_data');
    expect(migrationSql).toContain("DELETE FROM public.leave_transactions WHERE employee_id = v_emp.id");
    expect(migrationSql).toContain("DELETE FROM public.attendance WHERE employee_id = v_emp.id");
    expect(migrationSql).toContain("DELETE FROM public.monthly_summaries WHERE employee_id = v_emp.id");
    expect(migrationSql).toContain("DELETE FROM public.employees WHERE id = v_emp.id");
    expect(migrationSql).toContain("DELETE FROM public.profiles WHERE id = p_target_user_id");
    expect(migrationSql).toContain("'employee.delete_permanent'");
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.admin_purge_employee_data(UUID, UUID) FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION public.admin_purge_employee_data(UUID, UUID) TO service_role');
  });

  it('maps Edge Function network/CORS, unauthorized, forbidden, not-found, constraint, and 500 errors cleanly', async () => {
    functionsInvokeMock.mockResolvedValueOnce({
      data: null,
      error: new FunctionsFetchError(new TypeError('Failed to fetch')),
    });
    await expect(permanentlyDeleteEmployee('emp-1')).rejects.toThrow(/Network or CORS error calling "admin-delete-employee"/i);

    functionsInvokeMock.mockResolvedValueOnce({
      data: null,
      error: new FunctionsRelayError(new Response(JSON.stringify({ error: 'Relay timeout' }), { status: 502 })),
    });
    await expect(permanentlyDeleteEmployee('emp-1')).rejects.toThrow(/Relay timeout/i);

    const httpCases: Array<{ status: number; body: Record<string, string>; expected: RegExp }> = [
      { status: 401, body: { code: 'UNAUTHORIZED', error: 'Invalid or expired session.' }, expected: /Invalid or expired session/i },
      { status: 403, body: { code: 'FORBIDDEN', error: 'Only Super Admin can permanently delete employees.' }, expected: /Only Super Admin can permanently delete employees/i },
      { status: 404, body: { code: 'EMPLOYEE_NOT_FOUND', error: 'Employee not found.' }, expected: /Employee not found/i },
      { status: 409, body: { code: 'DATABASE_CONSTRAINT', error: 'FK blocked delete' }, expected: /FK blocked delete/i },
      { status: 500, body: { code: 'INTERNAL_ERROR', error: 'Database offline' }, expected: /Edge Function internal error \(500\): Database offline/i },
    ];

    for (const c of httpCases) {
      functionsInvokeMock.mockResolvedValueOnce({
        data: null,
        error: new FunctionsHttpError(new Response(JSON.stringify(c.body), { status: c.status })),
      });
      await expect(permanentlyDeleteEmployee('emp-1')).rejects.toThrow(c.expected);
    }

    functionsInvokeMock.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 })),
    });
    await expect(permanentlyDeleteEmployee('emp-1')).rejects.toBeInstanceOf(EdgeFunctionCallError);
  });

  it('attaches the active user Bearer token when invoking admin-delete-employee and blocks expired sessions', async () => {
    clientAuthHolder.getSession = vi.fn().mockResolvedValueOnce({ data: { session: null }, error: null });
    await expect(permanentlyDeleteEmployee('emp-1')).rejects.toThrow(/Unauthorized request: no active session/i);
    expect(functionsInvokeMock).not.toHaveBeenCalled();

    clientAuthHolder.getSession = vi
      .fn()
      .mockResolvedValueOnce({ data: { session: { access_token: 'jwt-super-123' } }, error: null });
    functionsInvokeMock.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await permanentlyDeleteEmployee('emp-1');
    expect(functionsInvokeMock).toHaveBeenCalledWith('admin-delete-employee', {
      body: { targetUserId: 'emp-1' },
      headers: { Authorization: 'Bearer jwt-super-123' },
    });
  });
});
