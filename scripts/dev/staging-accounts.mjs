import { createClient } from '@supabase/supabase-js';

const STAGING_PROJECT_REF = 'tdehjttjaweplncqnynx';
const STAGING_ORIGIN = `https://${STAGING_PROJECT_REF}.supabase.co`;

const STAGING_FIXTURES = [
  { key: 'superAdmin', email: 'staging-superadmin@teamattend.test', name: 'Staging Super Admin', role: 'super_admin', perms: ['policies'], code: null, type: 'Permanent', status: 'active' },
  { key: 'admin', email: 'staging-admin@teamattend.test', name: 'Staging Admin', role: 'admin', perms: [], code: null, type: 'Permanent', status: 'active' },
  { key: 'trainee', email: 'staging-trainee@teamattend.test', name: 'Staging Trainee', role: 'employee', perms: [], code: 'TA-STG1', type: 'Trainee', status: 'active', policySlug: 'trainee-default' },
  { key: 'permanent', email: 'staging-permanent@teamattend.test', name: 'Staging Permanent', role: 'employee', perms: [], code: 'TA-STG2', type: 'Permanent', status: 'active', policySlug: 'permanent-default' },
  { key: 'inactive', email: 'staging-inactive@teamattend.test', name: 'Staging Inactive', role: 'employee', perms: [], code: 'TA-STG3', type: 'Trainee', status: 'inactive', policySlug: 'trainee-default' },
];

function assertStagingTarget() {
  if ((process.env.SUPABASE_TEST_MODE ?? '').trim().toLowerCase() !== 'staging') {
    throw new Error('Refusing to run: set SUPABASE_TEST_MODE=staging explicitly.');
  }
  if ((process.env.ALLOW_HOSTED_STAGING_TESTS ?? '').trim().toLowerCase() !== 'true') {
    throw new Error('Refusing to run: set ALLOW_HOSTED_STAGING_TESTS=true explicitly.');
  }
  const url = (process.env.SUPABASE_STAGING_URL ?? process.env.VITE_SUPABASE_URL ?? '').trim();
  const parsed = new URL(url);
  if (parsed.origin !== STAGING_ORIGIN) {
    throw new Error(`Refusing non-staging URL "${parsed.origin}". Only ${STAGING_ORIGIN} is permitted.`);
  }
  const serviceKey = (process.env.SUPABASE_STAGING_SERVICE_KEY ?? '').trim();
  if (!serviceKey) {
    throw new Error('Missing SUPABASE_STAGING_SERVICE_KEY in environment.');
  }
  return { url: STAGING_ORIGIN, serviceKey };
}

async function verifyMigrationsApplied(admin) {
  const checks = await Promise.all([
    admin.from('office_settings').select('id, last_closed_month').eq('id', 'active').maybeSingle(),
    admin.from('leave_policies').select('id, slug').in('slug', ['trainee-default', 'permanent-default']),
    admin.from('leave_types').select('id, code').limit(4),
  ]);
  for (const res of checks) {
    if (res.error) throw new Error(`Migration preflight failed: ${res.error.message}. Apply migrations 0001-0005 first.`);
  }
  if (!checks[0].data) throw new Error('office_settings/active is missing. Apply migration 0004_seed_defaults.sql.');
  if ((checks[1].data ?? []).length < 2) throw new Error('Default leave policies are missing. Apply migration 0004_seed_defaults.sql.');
  if ((checks[2].data ?? []).length < 1) throw new Error('Default leave types are missing. Apply migration 0004_seed_defaults.sql.');
  return checks[1].data;
}

async function findAuthUserIdByEmail(admin, email) {
  let page = 1;
  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Unable to list staging auth users: ${error.message}`);
    const match = (data?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === email.toLowerCase());
    if (match) return match.id;
    if (!data?.users || data.users.length < 200) return null;
    page += 1;
  }
}

async function ensureAuthUser(admin, fixture, password) {
  const existingId = await findAuthUserIdByEmail(admin, fixture.email);
  if (existingId) {
    const { error } = await admin.auth.admin.updateUserById(existingId, {
      password,
      email_confirm: true,
      user_metadata: { full_name: fixture.name },
    });
    if (error) throw new Error(`Could not update test account ${fixture.email}: ${error.message}`);
    return existingId;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email: fixture.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fixture.name },
  });
  if (error || !data.user) throw new Error(`Could not create test account ${fixture.email}: ${error?.message}`);
  return data.user.id;
}

async function cleanupFixtures(admin) {
  const { data: profiles } = await admin
    .from('profiles')
    .select('id, email')
    .in('email', STAGING_FIXTURES.map((f) => f.email));
  const profileIds = (profiles ?? []).map((p) => p.id);
  if (!profileIds.length) {
    console.log('No dedicated staging fixture profiles found to clean.');
    return;
  }

  const { data: employees } = await admin.from('employees').select('id').in('profile_id', profileIds);
  const empIds = (employees ?? []).map((e) => e.id);

  if (empIds.length) {
    await admin.from('leave_request_days').delete().in('employee_id', empIds);
    await admin.from('leave_transactions').delete().in('employee_id', empIds);
    await admin.from('leave_requests').delete().in('employee_id', empIds);
    await admin.from('attendance').delete().in('employee_id', empIds);
    await admin.from('monthly_summaries').delete().in('employee_id', empIds);
    await admin.from('employee_leave_balances').upsert(
      empIds.map((id) => ({ employee_id: id, available_days: 0, used_days: 0 })),
      { onConflict: 'employee_id' },
    );
    await admin.from('audit_logs').delete().in('target_employee_id', empIds);
  }
  await admin.from('audit_logs').delete().in('actor_user_id', profileIds);
  await admin.from('registration_requests').delete().in('user_id', profileIds);
  console.log(`Cleaned isolated test records for ${empIds.length} staging test employee(s).`);
}

async function main() {
  const { url, serviceKey } = assertStagingTarget();
  const isCleanup = process.argv.includes('--cleanup');
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  const policies = await verifyMigrationsApplied(admin);

  if (isCleanup) {
    await cleanupFixtures(admin);
    return;
  }

  const password = (process.env.SUPABASE_STAGING_TEST_PASSWORD ?? '').trim();
  if (password.length < 12) {
    throw new Error('Set SUPABASE_STAGING_TEST_PASSWORD (>= 12 chars) before creating staging test accounts.');
  }

  const policyBySlug = new Map(policies.map((p) => [p.slug, p.id]));
  for (const fixture of STAGING_FIXTURES) {
    const uid = await ensureAuthUser(admin, fixture, password);
    const { error: profErr } = await admin.from('profiles').upsert({
      id: uid,
      email: fixture.email,
      full_name: fixture.name,
    });
    if (profErr) throw new Error(`Failed profile upsert for ${fixture.email}: ${profErr.message}`);

    const { error: roleErr } = await admin
      .from('user_roles')
      .upsert({ user_id: uid, role: fixture.role, permissions: fixture.perms }, { onConflict: 'user_id' });
    if (roleErr) throw new Error(`Failed user_roles upsert for ${fixture.email}: ${roleErr.message}`);

    if (fixture.code) {
      const policyId = policyBySlug.get(fixture.policySlug) ?? null;
      const { data: empRow, error: empErr } = await admin
        .from('employees')
        .upsert(
          {
            profile_id: uid,
            employee_code: fixture.code,
            employment_type: fixture.type,
            department: 'Staging QA',
            joining_date: '2026-11-01',
            account_status: fixture.status,
            assigned_policy_id: policyId,
          },
          { onConflict: 'profile_id' },
        )
        .select('id')
        .single();
      if (empErr) throw new Error(`Failed employee upsert for ${fixture.email}: ${empErr.message}`);

      if (policyId) {
        await admin.from('employee_policy_assignments').upsert(
          { employee_id: empRow.id, policy_id: policyId, effective_from: '2026-11-01' },
          { onConflict: 'employee_id,effective_from' },
        );
      }
      await admin
        .from('employee_leave_balances')
        .upsert({ employee_id: empRow.id, available_days: 0, used_days: 0 }, { onConflict: 'employee_id' });
    }
    console.log(`Configured staging test account: ${fixture.email} (${fixture.role})`);
  }

  await cleanupFixtures(admin);
  console.log('Staging test accounts and isolated clean slate ready.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
