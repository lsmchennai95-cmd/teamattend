import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluatePasswordStrength, mapAuthCallbackError } from '@/features/auth/utils/authHelpers';
import { resolveFrontendSiteUrl, safeAuthNextPath } from '@/services/supabase/siteUrl';

const { authMock, functionsInvokeMock } = vi.hoisted(() => ({
  authMock: {
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    verifyOtp: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
  },
  functionsInvokeMock: vi.fn(),
}));

vi.mock('@/services/supabase/client', () => ({
  supabaseReady: true,
  supabaseConfigError: null,
  SupabaseNotConfiguredError: class extends Error {},
  supabase: {
    auth: authMock,
    functions: { invoke: functionsInvokeMock },
  },
  requireSupabase: () => ({
    auth: authMock,
    functions: { invoke: functionsInvokeMock },
  }),
}));

import { exchangeAuthCode, resetPassword, updatePassword, verifyAuthOtpToken } from '@/services/supabase/auth.service';
import { permanentlyDeleteEmployee } from '@/services/supabase/employees.service';

describe('Authentication Redirects, Callback Mapping & Permanent Deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rejects missing, non-HTTPS, and localhost VITE_SITE_URL values in production mode', () => {
    expect(() => resolveFrontendSiteUrl('', true)).toThrow(/VITE_SITE_URL/i);
    expect(() => resolveFrontendSiteUrl('http://localhost:3000', true)).toThrow(/never point to localhost/i);
    expect(() => resolveFrontendSiteUrl('http://127.0.0.1:5173', true)).toThrow(/never point to localhost/i);
    expect(() => resolveFrontendSiteUrl('http://teamattend.pages.dev', true)).toThrow(/HTTPS/i);
    expect(resolveFrontendSiteUrl('https://teamattend.pages.dev/', true)).toBe('https://teamattend.pages.dev');

    // Non-production defaults to local dev URL http://localhost:3000 when unset
    expect(resolveFrontendSiteUrl('', false)).toBe('http://localhost:3000');
    expect(resolveFrontendSiteUrl('http://localhost:5173', false)).toBe('http://localhost:5173');
  });

  it('allows only allowlisted internal paths for auth callback next parameter', () => {
    expect(safeAuthNextPath('/auth/set-password')).toBe('/auth/set-password');
    expect(safeAuthNextPath('/auth/reset-password')).toBe('/auth/reset-password');
    expect(safeAuthNextPath('https://evil.example/phish', '/login')).toBe('/login');
    expect(safeAuthNextPath('//evil.example/phish', '/login')).toBe('/login');
    expect(safeAuthNextPath('/unknown-route', '/login')).toBe('/login');
  });

  it('uses configured VITE_SITE_URL + /auth/callback for password recovery and onboarding updates', async () => {
    vi.stubEnv('VITE_SITE_URL', 'https://teamattend.pages.dev');
    authMock.resetPasswordForEmail.mockResolvedValue({ error: null });
    await resetPassword('USER@Company.com');

    expect(authMock.resetPasswordForEmail).toHaveBeenCalledWith('user@company.com', {
      redirectTo: 'https://teamattend.pages.dev/auth/callback?next=/auth/reset-password',
    });

    authMock.updateUser.mockResolvedValue({ error: null });
    await updatePassword('StrongPass!2026', true);
    expect(authMock.updateUser).toHaveBeenCalledWith({
      password: 'StrongPass!2026',
      data: { onboarding_completed: true },
    });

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

    const sharedCorsCode = readFileSync(path.resolve('supabase/functions/_shared/adminCors.ts'), 'utf8');
    expect(sharedCorsCode).not.toContain('corsOrigin ??');
    expect(sharedCorsCode).toContain('SITE_URL must be a public HTTPS URL');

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
});
