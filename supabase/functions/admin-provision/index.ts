// Supabase Edge Function: admin-provision
// Privileged employee/role management executed server-side using SUPABASE_SERVICE_ROLE_KEY.
// Caller authorization is verified on every request via caller JWT + public.user_roles.
import { corsPreflightResponse, resolveConfiguredSiteUrl, resolveCors, verifyCaller } from '../_shared/adminCors.ts';

interface ProvisionPayload {
  action:
    | 'create_employee'
    | 'approve_request'
    | 'set_role'
    | 'resend_invite'
    | 'remove_employee_access'
    | 'list_invite_statuses';
  email?: string;
  fullName?: string;
  employeeCode?: string;
  employmentType?: 'Trainee' | 'Permanent';
  department?: string;
  joiningDate?: string;
  assignedPolicyId?: string | null;
  accountStatus?: 'active' | 'inactive';
  requestId?: string;
  targetUserId?: string;
  role?: 'super_admin' | 'admin' | 'employee';
  permissions?: string[];
}

Deno.serve(async (req) => {
  const cors = resolveCors(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors.headers, 'Content-Type': 'application/json' },
    });

  if (!cors.allowed) return json(403, { error: 'Origin not allowed.' });
  if (req.method === 'OPTIONS') return corsPreflightResponse(cors.headers);
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });

  const verified = await verifyCaller(req);
  if (!verified.ok) return json(verified.status, { error: verified.error });

  const { user, adminClient, supabaseUrl, isAdmin, isSuperAdmin } = verified.caller;
  if (!isAdmin) return json(403, { error: 'Administrator privileges required.' });

  const payload = (await req.json()) as ProvisionPayload;

  if (payload.action === 'set_role') {
    if (!isSuperAdmin) return json(403, { error: 'Only Super Admin can modify roles.' });
    if (!payload.targetUserId || !payload.role) return json(400, { error: 'targetUserId and role are required.' });
    if (payload.targetUserId === user.id) return json(400, { error: 'Cannot change your own role.' });

    const { data: before } = await adminClient
      .from('user_roles')
      .select('role, permissions')
      .eq('user_id', payload.targetUserId)
      .maybeSingle();

    const perms = payload.role === 'admin' ? (payload.permissions ?? []) : [];
    const { error: roleErr } = await adminClient.from('user_roles').upsert(
      {
        user_id: payload.targetUserId,
        role: payload.role,
        permissions: perms,
        granted_by: user.id,
      },
      { onConflict: 'user_id' },
    );
    if (roleErr) return json(400, { error: roleErr.message });

    await adminClient.from('audit_logs').insert({
      action: 'role.change',
      actor_user_id: user.id,
      before_data: before,
      after_data: { targetUserId: payload.targetUserId, role: payload.role, permissions: perms },
    });
    return json(200, { ok: true });
  }

  if (payload.action === 'create_employee' || payload.action === 'approve_request') {
    if (payload.action === 'create_employee' && !isSuperAdmin) {
      return json(403, { error: 'Only Super Admin can create and invite new employees.' });
    }

    let targetUid = payload.targetUserId ?? '';
    const email = (payload.email ?? '').trim().toLowerCase();
    const fullName = (payload.fullName ?? '').trim();
    if (!email || !fullName || !payload.joiningDate || !payload.employmentType) {
      return json(400, { error: 'email, fullName, employmentType, and joiningDate are required.' });
    }

    // Prevent duplicate profiles/employees for the same email
    const { data: existingProfile } = await adminClient
      .from('profiles')
      .select('id')
      .ilike('email', email)
      .maybeSingle();
    if (payload.action === 'create_employee' && existingProfile) {
      return json(409, { error: 'An employee or user account with this email already exists.' });
    }

    let code = (payload.employeeCode ?? '').trim();
    if (!code) {
      const { data: seqData, error: seqErr } = await adminClient.rpc('next_employee_code');
      if (seqErr || !seqData) return json(500, { error: seqErr?.message ?? 'Could not generate employee code.' });
      code = String(seqData);
    }

    let createdAuthUserId: string | null = null;
    if (payload.action === 'create_employee') {
      let siteUrl: string;
      try {
        siteUrl = resolveConfiguredSiteUrl(supabaseUrl);
      } catch (cfgErr) {
        return json(500, { error: cfgErr instanceof Error ? cfgErr.message : 'SITE_URL is not configured.' });
      }
      const redirectTo = `${siteUrl}/auth/reset-password`;
      const { data: invited, error: invErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
        data: { employee_id: code, full_name: fullName, password_set: false },
        redirectTo,
      });
      if (invErr || !invited.user) return json(400, { error: invErr?.message ?? 'Could not invite user.' });
      targetUid = invited.user.id;
      createdAuthUserId = invited.user.id;
    }

    if (!targetUid) return json(400, { error: 'Missing targetUserId.' });

    const { error: profErr } = await adminClient.from('profiles').upsert({
      id: targetUid,
      email,
      full_name: fullName,
    });
    if (profErr) {
      if (createdAuthUserId) await adminClient.auth.admin.deleteUser(createdAuthUserId);
      return json(400, { error: profErr.message });
    }

    const { data: empRow, error: empErr } = await adminClient
      .from('employees')
      .insert({
        profile_id: targetUid,
        employee_code: code,
        employment_type: payload.employmentType,
        department: (payload.department ?? '').trim(),
        joining_date: payload.joiningDate,
        account_status: payload.accountStatus ?? 'active',
        assigned_policy_id: payload.assignedPolicyId || null,
        created_by: user.id,
      })
      .select()
      .single();
    if (empErr) {
      if (createdAuthUserId) {
        await adminClient.from('profiles').delete().eq('id', createdAuthUserId);
        await adminClient.auth.admin.deleteUser(createdAuthUserId);
      }
      return json(400, { error: empErr.message });
    }

    await adminClient.from('user_roles').upsert(
      { user_id: targetUid, role: 'employee', permissions: [], granted_by: user.id },
      { onConflict: 'user_id' },
    );
    await adminClient.from('employee_leave_balances').upsert(
      { employee_id: empRow.id, available_days: 0, used_days: 0 },
      { onConflict: 'employee_id' },
    );

    if (payload.assignedPolicyId) {
      await adminClient.from('employee_policy_assignments').insert({
        employee_id: empRow.id,
        policy_id: payload.assignedPolicyId,
        effective_from: payload.joiningDate,
        assigned_by: user.id,
      });
    }

    if (payload.action === 'approve_request' && payload.requestId) {
      await adminClient
        .from('registration_requests')
        .update({ status: 'approved', reviewed_by: user.id, reviewed_at: new Date().toISOString() })
        .eq('id', payload.requestId);
    }

    await adminClient.from('audit_logs').insert({
      action: payload.action === 'approve_request' ? 'employee.approve_request' : 'employee.create',
      actor_user_id: user.id,
      target_employee_id: empRow.id,
      after_data: empRow,
    });

    return json(200, { ok: true, employee: empRow });
  }

  if (payload.action === 'list_invite_statuses') {
    const { data: listed, error: listErr } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (listErr) return json(500, { error: listErr.message });
    const pendingUsers = (listed?.users ?? []).filter((u) => !u.last_sign_in_at && Boolean(u.invited_at));
    const pendingUserIds = pendingUsers.map((u) => u.id);
    const pendingInvites: Record<string, { invitedAt: string; sentAt: string | null }> = {};
    for (const u of pendingUsers) {
      pendingInvites[u.id] = {
        invitedAt: u.invited_at ?? u.created_at,
        sentAt: (u as { confirmation_sent_at?: string }).confirmation_sent_at ?? u.invited_at ?? null,
      };
    }
    return json(200, { ok: true, pendingUserIds, pendingInvites });
  }

  if (payload.action === 'resend_invite') {
    if (!isSuperAdmin) return json(403, { error: 'Only Super Admin can resend employee invitations.' });
    if (!payload.targetUserId) return json(400, { error: 'targetUserId is required.' });

    let siteUrl: string;
    try {
      siteUrl = resolveConfiguredSiteUrl(supabaseUrl);
    } catch (cfgErr) {
      return json(500, { error: cfgErr instanceof Error ? cfgErr.message : 'SITE_URL is not configured.' });
    }

    const { data: empRow } = await adminClient
      .from('employees')
      .select('id, employee_code, account_status, profile:profiles!employees_profile_id_fkey(email, full_name)')
      .eq('profile_id', payload.targetUserId)
      .maybeSingle();

    if (!empRow) return json(404, { error: 'Employee record not found.' });
    if (empRow.account_status !== 'active') {
      return json(400, { error: 'Activate this employee before resending an invitation.' });
    }

    const { data: authUserRes, error: authLookupErr } = await adminClient.auth.admin.getUserById(payload.targetUserId);
    if (authLookupErr || !authUserRes?.user) {
      return json(404, { error: 'Auth account not found for this employee.' });
    }
    const meta = (authUserRes.user.user_metadata ?? {}) as Record<string, unknown>;
    const onboardingDone =
      meta.password_set === true ||
      Boolean(meta.onboarding_completed) ||
      (meta.password_set !== false && Boolean(authUserRes.user.last_sign_in_at));
    if (onboardingDone) {
      return json(409, {
        error: 'This employee has already activated their account. Ask them to use Forgot password if needed.',
      });
    }

    const profile = empRow.profile as unknown as { email?: string; full_name?: string } | null;
    const email = (profile?.email ?? authUserRes.user.email ?? '').trim().toLowerCase();
    const fullName = (profile?.full_name ?? '').trim();
    if (!email) return json(400, { error: 'Employee email address is missing.' });

    const redirectTo = `${siteUrl}/auth/reset-password`;
    const { error: invErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
      data: {
        employee_id: empRow.employee_code,
        password_set: false,
        ...(fullName ? { full_name: fullName } : {}),
      },
      redirectTo,
    });
    if (invErr) return json(400, { error: invErr.message });

    await adminClient.from('audit_logs').insert({
      action: 'employee.resend_invite',
      actor_user_id: user.id,
      target_employee_id: empRow.id,
      after_data: { targetUserId: payload.targetUserId, email, redirectTo },
    });
    return json(200, { ok: true });
  }

  if (payload.action === 'remove_employee_access') {
    if (!isSuperAdmin) return json(403, { error: 'Only Super Admin can remove employee access.' });
    if (!payload.targetUserId) return json(400, { error: 'targetUserId is required.' });
    if (payload.targetUserId === user.id) {
      return json(400, { error: 'You cannot remove your own access.' });
    }

    const { data: targetRole } = await adminClient
      .from('user_roles')
      .select('role')
      .eq('user_id', payload.targetUserId)
      .maybeSingle();

    if (targetRole?.role === 'super_admin') {
      return json(403, { error: 'Cannot remove access for a Super Admin account.' });
    }

    const { data: empRow, error: empFetchErr } = await adminClient
      .from('employees')
      .select('id, account_status')
      .eq('profile_id', payload.targetUserId)
      .maybeSingle();

    if (empFetchErr) return json(400, { error: empFetchErr.message });
    if (!empRow) return json(404, { error: 'Employee record not found.' });

    const { error: banErr } = await adminClient.auth.admin.updateUserById(payload.targetUserId, {
      ban_duration: '876000h',
    });
    if (banErr) return json(400, { error: banErr.message });

    const { error: empUpdateErr } = await adminClient
      .from('employees')
      .update({ account_status: 'inactive', updated_by: user.id })
      .eq('id', empRow.id);
    if (empUpdateErr) return json(400, { error: empUpdateErr.message });

    await adminClient.from('audit_logs').insert({
      action: 'employee.remove_access',
      actor_user_id: user.id,
      target_employee_id: empRow.id,
      before_data: { account_status: empRow.account_status },
      after_data: { account_status: 'inactive', auth_banned: true },
    });

    return json(200, { ok: true });
  }

  return json(400, { error: 'Unsupported action.' });
});
