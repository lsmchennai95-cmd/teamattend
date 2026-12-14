import type { EmailOtpType, User } from '@supabase/supabase-js';
import { claimsFromToken, type Claims } from '@/lib/permissions';
import type { Role, UserProfile } from '@/types';
import { requireSupabase, supabase } from './client';
import { logSupabaseReadError, toServiceError, type Unsubscribe } from './realtime';
import { resolveFrontendSiteUrl } from './siteUrl';

export async function login(email: string, password: string, _remember: boolean): Promise<void> {
  void _remember;
  const client = requireSupabase();
  const { error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw toServiceError(error, 'Could not sign in.');
}

/**
 * Self-registration: creates Supabase Auth account and files a `pending` registration request,
 * then signs out until an administrator creates and activates the employee record.
 */
export async function requestAccess(name: string, email: string, password: string): Promise<void> {
  const client = requireSupabase();
  const cleanEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  const siteUrl = resolveFrontendSiteUrl();
  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { full_name: cleanName },
      emailRedirectTo: `${siteUrl}/auth/callback?next=/login`,
    },
  });
  if (error) throw toServiceError(error, 'Could not submit registration request.');
  if (!data.user) throw new Error('Account created, please confirm your email before signing in.');

  try {
    const { error: reqErr } = await client.from('registration_requests').insert({
      user_id: data.user.id,
      full_name: cleanName,
      email: (data.user.email ?? cleanEmail).toLowerCase(),
      status: 'pending',
    });
    if (reqErr) throw toServiceError(reqErr, 'Could not save registration request.');
  } finally {
    await client.auth.signOut();
  }
}

export async function resetPassword(email: string): Promise<void> {
  const client = requireSupabase();
  const siteUrl = resolveFrontendSiteUrl();
  const redirectTo = `${siteUrl}/auth/callback?next=/auth/reset-password`;
  const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo });
  if (error) throw toServiceError(error, 'Could not send password reset email.');
}

export async function updatePassword(password: string, markOnboardingCompleted = false): Promise<void> {
  const client = requireSupabase();
  const attrs = markOnboardingCompleted
    ? { password, data: { onboarding_completed: true } }
    : { password };
  const { error } = await client.auth.updateUser(attrs);
  if (error) throw toServiceError(error, 'Could not update password.');
}

export async function exchangeAuthCode(code: string) {
  const client = requireSupabase();
  return client.auth.exchangeCodeForSession(code);
}

export async function verifyAuthOtpToken(tokenHash: string, type: EmailOtpType) {
  const client = requireSupabase();
  return client.auth.verifyOtp({ token_hash: tokenHash, type });
}

export function subscribePasswordRecoverySession(
  onSession: (hasSession: boolean) => void,
): Unsubscribe {
  if (!supabase) {
    onSession(false);
    return () => undefined;
  }

  let active = true;
  void supabase.auth.getSession().then(({ data }) => {
    if (active && data.session?.user) onSession(true);
  });

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (!active) return;
    if ((event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user) {
      onSession(true);
    }
  });

  return () => {
    active = false;
    data.subscription.unsubscribe();
  };
}

export async function signOut(): Promise<void> {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export function subscribeToAuth(listener: (user: User | null) => void): Unsubscribe {
  if (!supabase) {
    listener(null);
    return () => undefined;
  }

  let active = true;
  void supabase.auth.getSession().then(({ data }) => {
    if (active) listener(data.session?.user ?? null);
  });

  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    if (active) listener(session?.user ?? null);
  });

  return () => {
    active = false;
    data.subscription.unsubscribe();
  };
}

export async function loadSessionDetails(
  user: User,
): Promise<{ profile: UserProfile | null; isAdminClaim: boolean; claims: Claims }> {
  const client = requireSupabase();

  const [profRes, empRes, roleRes] = await Promise.all([
    client.from('profiles').select('id, email, full_name, created_at, updated_at').eq('id', user.id).maybeSingle(),
    client
      .from('employees')
      .select(
        'id, profile_id, employee_code, employment_type, department, joining_date, account_status, assigned_policy_id, created_at, updated_at',
      )
      .eq('profile_id', user.id)
      .maybeSingle(),
    client.from('user_roles').select('role, permissions').eq('user_id', user.id).maybeSingle(),
  ]);

  if (profRes.error) {
    logSupabaseReadError(`profiles/${user.id}`, profRes.error);
    throw toServiceError(profRes.error);
  }
  if (empRes.error) {
    logSupabaseReadError(`employees?profile_id=${user.id}`, empRes.error);
    throw toServiceError(empRes.error);
  }
  if (roleRes.error) {
    logSupabaseReadError(`user_roles?user_id=${user.id}`, roleRes.error);
    throw toServiceError(roleRes.error);
  }

  const dbRole = (roleRes.data?.role as Role | undefined) ?? 'employee';
  const dbPerms = Array.isArray(roleRes.data?.permissions) ? (roleRes.data.permissions as string[]) : [];
  const isAdminRole = dbRole === 'admin' || dbRole === 'super_admin';
  const claims = claimsFromToken({
    admin: isAdminRole,
    role: dbRole,
    perms: dbPerms,
  });

  if (!profRes.data || !empRes.data) {
    return { profile: null, isAdminClaim: claims.isAdmin, claims };
  }

  const assignRes = await client
    .from('employee_policy_assignments')
    .select('policy_id, effective_from')
    .eq('employee_id', empRes.data.id)
    .order('effective_from', { ascending: true });

  if (assignRes.error) {
    logSupabaseReadError(`employee_policy_assignments?employee_id=${empRes.data.id}`, assignRes.error);
  }

  const assignments = (assignRes.data ?? []).map((a) => ({
    policyId: String(a.policy_id),
    effectiveFrom: String(a.effective_from),
  }));

  const profile: UserProfile = {
    uid: profRes.data.id,
    employeeRecordId: empRes.data.id,
    employeeId: empRes.data.employee_code,
    name: profRes.data.full_name,
    email: profRes.data.email,
    role: dbRole,
    employmentType: empRes.data.employment_type,
    joiningDate: empRes.data.joining_date,
    assignedPolicyId: empRes.data.assigned_policy_id ?? '',
    accountStatus: empRes.data.account_status,
    leavePolicyAssignments: assignments.length
      ? assignments
      : empRes.data.assigned_policy_id
        ? [{ policyId: empRes.data.assigned_policy_id, effectiveFrom: empRes.data.joining_date }]
        : [],
    department: empRes.data.department ?? '',
    createdAt: empRes.data.created_at,
    updatedAt: empRes.data.updated_at,
  };

  return { profile, isAdminClaim: claims.isAdmin, claims };
}
