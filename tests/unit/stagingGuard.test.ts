import { describe, expect, it } from 'vitest';
import {
  assertDedicatedTestEmails,
  resolveSupabaseTestTarget,
  STAGING_ORIGIN,
  STAGING_PROJECT_REF,
} from '../integration/supabaseTargetGuard';

describe('Supabase integration target safety guard', () => {
  it('preserves localhost-only restriction by default (local mode rejects remote & staging URLs)', () => {
    const local = resolveSupabaseTestTarget({});
    expect(local.mode).toBe('local');
    expect(local.url).toBe('http://127.0.0.1:54321');

    expect(() =>
      resolveSupabaseTestTarget({ SUPABASE_LOCAL_URL: STAGING_ORIGIN }),
    ).toThrow(/default local test mode only targets 127\.0\.0\.1\/localhost/i);

    expect(() =>
      resolveSupabaseTestTarget({ SUPABASE_LOCAL_URL: 'https://prodprojectref1234.supabase.co' }),
    ).toThrow(/default local test mode only targets 127\.0\.0\.1\/localhost/i);
  });

  it('requires explicit dual opt-in for hosted staging mode', () => {
    expect(() =>
      resolveSupabaseTestTarget({
        SUPABASE_TEST_MODE: 'staging',
        SUPABASE_STAGING_URL: STAGING_ORIGIN,
      }),
    ).toThrow(/ALLOW_HOSTED_STAGING_TESTS=true/);
  });

  it(`accepts ONLY exact staging project ref "${STAGING_PROJECT_REF}" and rejects all other remote URLs`, () => {
    const target = resolveSupabaseTestTarget({
      SUPABASE_TEST_MODE: 'staging',
      ALLOW_HOSTED_STAGING_TESTS: 'true',
      SUPABASE_STAGING_URL: `${STAGING_ORIGIN}/`,
      SUPABASE_STAGING_ANON_KEY: 'anon-placeholder',
      SUPABASE_STAGING_SERVICE_KEY: 'service-placeholder',
      SUPABASE_STAGING_TEST_PASSWORD: 'Staging-Only-Test-Pass!',
      SUPABASE_STAGING_EDGE_DEPLOYED: 'true',
    });
    expect(target.mode).toBe('staging');
    expect(target.url).toBe(STAGING_ORIGIN);
    expect(target.edgeDeployed).toBe(true);

    // Reject production project ref, non-HTTPS, custom port, or subdomain spoofing
    for (const badUrl of [
      'https://abcdefproductionref.supabase.co',
      'https://teamattend-d5487.supabase.co',
      `http://${STAGING_PROJECT_REF}.supabase.co`,
      `https://${STAGING_PROJECT_REF}.supabase.co.evil.com`,
      `https://${STAGING_PROJECT_REF}.supabase.co:8443`,
    ]) {
      expect(() =>
        resolveSupabaseTestTarget({
          SUPABASE_TEST_MODE: 'staging',
          ALLOW_HOSTED_STAGING_TESTS: 'true',
          SUPABASE_STAGING_URL: badUrl,
        }),
      ).toThrow(/Safety refusal/i);
    }
  });

  it('rejects real employee email domains and allows only dedicated synthetic test emails', () => {
    expect(() =>
      assertDedicatedTestEmails({ trainee: 'employee@company.com' }),
    ).toThrow(/dedicated synthetic test address/i);

    expect(() =>
      assertDedicatedTestEmails({
        superAdmin: 'staging-superadmin@teamattend.test',
        admin: 'qa+staging-test@company.org',
      }),
    ).not.toThrow();
  });
});
