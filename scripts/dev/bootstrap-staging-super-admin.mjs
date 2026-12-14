import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

export const STAGING_PROJECT_REF = 'tdehjttjaweplncqnynx';
export const STAGING_ORIGIN = `https://${STAGING_PROJECT_REF}.supabase.co`;
export const ALLOWED_BOOTSTRAP_EMAIL = 'bubloo.world2026@gmail.com';

export function parseBootstrapArgs(argv = process.argv.slice(2)) {
  let email = '';
  let name = 'Super Admin';
  let joiningDate = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' && argv[i + 1]) {
      email = argv[++i].trim().toLowerCase();
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length).trim().toLowerCase();
    } else if (arg === '--name' && argv[i + 1]) {
      name = argv[++i].trim();
    } else if (arg.startsWith('--name=')) {
      name = arg.slice('--name='.length).trim();
    } else if (arg === '--joining-date' && argv[i + 1]) {
      joiningDate = argv[++i].trim();
    } else if (arg.startsWith('--joining-date=')) {
      joiningDate = arg.slice('--joining-date='.length).trim();
    }
  }
  return { email, name, joiningDate };
}

export function assertStagingBootstrapEnv(env = process.env) {
  if ((env.SUPABASE_TEST_MODE ?? '').trim().toLowerCase() !== 'staging') {
    throw new Error('Safety refusal: set SUPABASE_TEST_MODE=staging explicitly.');
  }
  if ((env.ALLOW_HOSTED_STAGING_TESTS ?? '').trim().toLowerCase() !== 'true') {
    throw new Error('Safety refusal: set ALLOW_HOSTED_STAGING_TESTS=true explicitly.');
  }
  const rawUrl = (env.SUPABASE_STAGING_URL ?? env.VITE_SUPABASE_URL ?? '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid SUPABASE_STAGING_URL. Expected ${STAGING_ORIGIN}.`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== `${STAGING_PROJECT_REF}.supabase.co` || parsed.port !== '') {
    throw new Error(`Safety refusal: bootstrap allows ONLY staging project ${STAGING_PROJECT_REF} (${STAGING_ORIGIN}).`);
  }
  const serviceKey = (env.SUPABASE_STAGING_SERVICE_KEY ?? '').trim();
  if (!serviceKey) {
    throw new Error('Missing SUPABASE_STAGING_SERVICE_KEY in environment.');
  }
  return { url: STAGING_ORIGIN, serviceKey };
}

async function findUserByEmail(admin, email) {
  let page = 1;
  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Failed listing Supabase Auth users: ${error.message}`);
    const match = (data?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === email);
    if (match) return match;
    if (!data?.users || data.users.length < 200) return null;
    page += 1;
  }
}

export async function bootstrapStagingSuperAdmin({
  admin,
  email,
  fullName = 'Super Admin',
  joiningDate,
  password,
  expectedEmail = ALLOWED_BOOTSTRAP_EMAIL,
}) {
  const cleanEmail = (email ?? '').trim().toLowerCase();
  const cleanExpected = (expectedEmail ?? '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Pass a valid --email=<address> argument.');
  }
  if (cleanExpected && cleanEmail !== cleanExpected) {
    throw new Error(`Safety refusal: --email "${cleanEmail}" does not match approved staging bootstrap account "${cleanExpected}".`);
  }

  // 1. Verify migrations are applied before provisioning
  const { data: settings, error: settingsErr } = await admin
    .from('office_settings')
    .select('id')
    .eq('id', 'active')
    .maybeSingle();
  if (settingsErr || !settings) {
    throw new Error('Preflight failed: office_settings/active not found. Apply migrations 0001-0005 first.');
  }

  // 2. Prevent privilege escalation / duplicate Super Admins
  const { data: existingSupers, error: roleQueryErr } = await admin
    .from('user_roles')
    .select('user_id')
    .eq('role', 'super_admin');
  if (roleQueryErr) {
    throw new Error(`Failed checking existing super_admin roles: ${roleQueryErr.message}`);
  }

  const existingAuthUser = await findUserByEmail(admin, cleanEmail);
  const otherSupers = (existingSupers ?? []).filter((r) => !existingAuthUser || r.user_id !== existingAuthUser.id);
  if (otherSupers.length > 0) {
    throw new Error('A Super Admin already exists in user_roles. Bootstrap cannot create a second Super Admin.');
  }

  // 3. Create or reuse Supabase Auth user
  let uid = existingAuthUser?.id ?? '';
  let createdAuthUser = false;
  if (!uid) {
    const cleanPass = (password ?? '').trim();
    if (cleanPass.length < 12) {
      throw new Error('Set BOOTSTRAP_SUPER_ADMIN_PASSWORD (>= 12 chars) to create the initial Super Admin auth user.');
    }
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: cleanEmail,
      password: cleanPass,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (createErr || !created?.user) {
      throw new Error(`Could not create Auth user: ${createErr?.message ?? 'unknown error'}`);
    }
    uid = created.user.id;
    createdAuthUser = true;
  }

  // 4. Provision profile, user_roles, employee link, balance, and audit log (with Auth rollback on failure)
  try {
    const { data: existingProfile } = await admin
      .from('profiles')
      .select('id, full_name')
      .eq('id', uid)
      .maybeSingle();

    const effectiveName = existingProfile?.full_name?.trim() || fullName.trim() || 'Super Admin';
    const { error: profErr } = await admin.from('profiles').upsert({
      id: uid,
      email: cleanEmail,
      full_name: effectiveName,
    });
    if (profErr) throw new Error(`profiles upsert failed: ${profErr.message}`);

    const { error: roleErr } = await admin
      .from('user_roles')
      .upsert({ user_id: uid, role: 'super_admin', permissions: ['policies'], granted_by: uid }, { onConflict: 'user_id' });
    if (roleErr) throw new Error(`user_roles upsert failed: ${roleErr.message}`);

    const { data: existingEmp } = await admin
      .from('employees')
      .select('id, employee_code, joining_date, department')
      .eq('profile_id', uid)
      .maybeSingle();

    let empId = existingEmp?.id ?? '';
    let empCode = existingEmp?.employee_code ?? '';
    if (!existingEmp) {
      const { data: seqCode, error: seqErr } = await admin.rpc('next_employee_code');
      if (seqErr || !seqCode) throw new Error(`next_employee_code failed: ${seqErr?.message ?? 'empty'}`);
      empCode = String(seqCode);

      const effectiveJoin =
        joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(joiningDate)
          ? joiningDate
          : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

      const { data: insertedEmp, error: empErr } = await admin
        .from('employees')
        .insert({
          profile_id: uid,
          employee_code: empCode,
          employment_type: 'Permanent',
          department: 'Administration',
          joining_date: effectiveJoin,
          account_status: 'active',
          assigned_policy_id: null,
          created_by: uid,
        })
        .select('id')
        .single();
      if (empErr || !insertedEmp) throw new Error(`employees insert failed: ${empErr?.message ?? 'unknown'}`);
      empId = insertedEmp.id;
    }

    const { error: balErr } = await admin
      .from('employee_leave_balances')
      .upsert({ employee_id: empId, available_days: 0, used_days: 0 }, { onConflict: 'employee_id', ignoreDuplicates: true });
    if (balErr) throw new Error(`employee_leave_balances upsert failed: ${balErr.message}`);

    const { error: auditErr } = await admin.from('audit_logs').insert({
      action: 'bootstrap.super_admin',
      actor_user_id: uid,
      target_employee_id: empId,
      after_data: {
        email: cleanEmail,
        role: 'super_admin',
        permissions: ['policies'],
        employeeCode: empCode,
      },
      reason: 'Initial staging Super Admin bootstrap',
    });
    if (auditErr) throw new Error(`audit_logs insert failed: ${auditErr.message}`);

    return { uid, employeeId: empId, employeeCode: empCode, email: cleanEmail, role: 'super_admin' };
  } catch (err) {
    if (createdAuthUser && uid) {
      await admin.auth.admin.deleteUser(uid).catch(() => {});
    }
    throw err;
  }
}

async function main() {
  const { url, serviceKey } = assertStagingBootstrapEnv(process.env);
  const args = parseBootstrapArgs();
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const res = await bootstrapStagingSuperAdmin({
    admin,
    email: args.email,
    fullName: args.name,
    joiningDate: args.joiningDate,
    password: process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD,
  });
  console.log(`Super Admin ready on staging (${STAGING_PROJECT_REF}): ${res.email} [${res.employeeCode}]`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
