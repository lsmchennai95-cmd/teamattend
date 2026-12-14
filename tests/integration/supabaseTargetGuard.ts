export const STAGING_PROJECT_REF = 'tdehjttjaweplncqnynx';
export const STAGING_HOST = `${STAGING_PROJECT_REF}.supabase.co`;
export const STAGING_ORIGIN = `https://${STAGING_HOST}`;

export type SupabaseTestMode = 'local' | 'staging';

export interface SupabaseTestTarget {
  mode: SupabaseTestMode;
  url: string;
  anonKey: string;
  serviceKey: string;
  testPassword: string;
  edgeDeployed: boolean;
  emails: {
    superAdmin: string;
    admin: string;
    trainee: string;
    permanent: string;
    inactive: string;
  };
}

const SAFE_TEST_DOMAIN_SUFFIXES = ['@teamattend.local', '@teamattend.test', '@example.test'];

/**
 * Ensures hosted-staging tests only sign into dedicated synthetic test accounts
 * and never touch real employee accounts.
 */
export function assertDedicatedTestEmails(emails: Record<string, string>): void {
  for (const [role, raw] of Object.entries(emails)) {
    const email = raw.trim().toLowerCase();
    const isSyntheticDomain = SAFE_TEST_DOMAIN_SUFFIXES.some((s) => email.endsWith(s));
    const hasStagingTag = email.startsWith('staging-test-') || email.includes('+staging-test@');
    if (!email || (!isSyntheticDomain && !hasStagingTag)) {
      throw new Error(
        `Safety refusal: "${role}" email must use a dedicated synthetic test address ` +
          `(@teamattend.test, @teamattend.local, @example.test, or +staging-test). Refusing real account "${email}".`,
      );
    }
  }
}

/**
 * Resolves the integration test target.
 * - Default (`local`): strictly localhost / 127.0.0.1 only.
 * - Explicit (`staging`): requires `SUPABASE_TEST_MODE=staging` AND `ALLOW_HOSTED_STAGING_TESTS=true`,
 *   and allows ONLY `https://tdehjttjaweplncqnynx.supabase.co`.
 */
export function resolveSupabaseTestTarget(env: Record<string, string | undefined>): SupabaseTestTarget {
  const modeRaw = (env.SUPABASE_TEST_MODE ?? 'local').trim().toLowerCase();
  if (modeRaw !== 'local' && modeRaw !== 'staging') {
    throw new Error(`Invalid SUPABASE_TEST_MODE="${modeRaw}". Expected "local" or "staging".`);
  }

  if (modeRaw === 'local') {
    const url = (env.SUPABASE_LOCAL_URL ?? 'http://127.0.0.1:54321').trim();
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error(
        `Safety refusal: default local test mode only targets 127.0.0.1/localhost, got host "${parsed.hostname}". ` +
          `To run against the dedicated staging project (${STAGING_PROJECT_REF}), explicitly set SUPABASE_TEST_MODE=staging and ALLOW_HOSTED_STAGING_TESTS=true.`,
      );
    }
    const emails = {
      superAdmin: 'superadmin@teamattend.local',
      admin: 'admin@teamattend.local',
      trainee: 'trainee@teamattend.local',
      permanent: 'permanent@teamattend.local',
      inactive: 'inactive@teamattend.local',
    };
    assertDedicatedTestEmails(emails);
    return {
      mode: 'local',
      url,
      anonKey: (env.SUPABASE_LOCAL_ANON_KEY ?? '').trim(),
      serviceKey: (env.SUPABASE_LOCAL_SERVICE_KEY ?? '').trim(),
      testPassword: (env.SUPABASE_LOCAL_TEST_PASSWORD ?? 'LocalDev-Only-Pa55!').trim(),
      edgeDeployed: env.SUPABASE_LOCAL_EDGE_SERVING === 'true',
      emails,
    };
  }

  if ((env.ALLOW_HOSTED_STAGING_TESTS ?? '').trim().toLowerCase() !== 'true') {
    throw new Error(
      `Safety refusal: hosted staging tests require BOTH SUPABASE_TEST_MODE=staging and ALLOW_HOSTED_STAGING_TESTS=true.`,
    );
  }

  const rawUrl = (env.SUPABASE_STAGING_URL ?? env.VITE_SUPABASE_URL ?? '').trim();
  if (!rawUrl) {
    throw new Error(`Missing SUPABASE_STAGING_URL for staging test mode (expected ${STAGING_ORIGIN}).`);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid staging URL: "${rawUrl}". Expected ${STAGING_ORIGIN}.`);
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== STAGING_HOST ||
    parsed.port !== '' ||
    (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    throw new Error(
      `Safety refusal: hosted staging tests ONLY permit exact Supabase project "${STAGING_PROJECT_REF}" (${STAGING_ORIGIN}). ` +
        `Rejected target "${parsed.origin}" (production or unknown remote projects are forbidden).`,
    );
  }

  const emails = {
    superAdmin: (env.SUPABASE_STAGING_SUPERADMIN_EMAIL ?? 'staging-superadmin@teamattend.test').trim().toLowerCase(),
    admin: (env.SUPABASE_STAGING_ADMIN_EMAIL ?? 'staging-admin@teamattend.test').trim().toLowerCase(),
    trainee: (env.SUPABASE_STAGING_TRAINEE_EMAIL ?? 'staging-trainee@teamattend.test').trim().toLowerCase(),
    permanent: (env.SUPABASE_STAGING_PERMANENT_EMAIL ?? 'staging-permanent@teamattend.test').trim().toLowerCase(),
    inactive: (env.SUPABASE_STAGING_INACTIVE_EMAIL ?? 'staging-inactive@teamattend.test').trim().toLowerCase(),
  };
  assertDedicatedTestEmails(emails);

  return {
    mode: 'staging',
    url: STAGING_ORIGIN,
    anonKey: (env.SUPABASE_STAGING_ANON_KEY ?? env.VITE_SUPABASE_ANON_KEY ?? '').trim(),
    serviceKey: (env.SUPABASE_STAGING_SERVICE_KEY ?? '').trim(),
    testPassword: (env.SUPABASE_STAGING_TEST_PASSWORD ?? '').trim(),
    edgeDeployed: (env.SUPABASE_STAGING_EDGE_DEPLOYED ?? '').trim().toLowerCase() === 'true',
    emails,
  };
}
