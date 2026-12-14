// Supabase Edge Function: admin-provision
// Privileged employee/role management executed server-side using SUPABASE_SERVICE_ROLE_KEY.
// Caller authorization is verified on every request via the caller's JWT and `public.user_roles`.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

interface ProvisionPayload {
  action: 'create_employee' | 'approve_request' | 'set_role';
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

const CORS_ALLOW_HEADERS = 'authorization, x-client-info, apikey, content-type';
const CORS_ALLOW_METHODS = 'POST, OPTIONS';

/**
 * Parses explicit allowed frontend origins from `ALLOWED_ORIGIN` (comma-separated).
 * Rejects wildcard `*` and invalid URLs; never reflects untrusted request origins.
 */
function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const allowed = new Set<string>();
  for (const token of (raw ?? '').split(',')) {
    const trimmed = token.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return allowed;
}

function resolveInviteSiteUrl(corsOrigin: string | undefined): string | null {
  const configured = (Deno.env.get('SITE_URL') ?? '').trim();
  if (configured && configured !== '*') {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      return null;
    }
  }
  return corsOrigin ?? null;
}

function resolveCors(req: Request): { allowed: boolean; origin?: string; headers: Record<string, string> } {
  const requestOrigin = req.headers.get('Origin')?.trim() ?? '';
  const allowedOrigins = parseAllowedOrigins(Deno.env.get('ALLOWED_ORIGIN'));
  const baseHeaders: Record<string, string> = { Vary: 'Origin' };

  if (!requestOrigin) {
    // Non-browser caller (no Origin header): disallow preflight, allow POST to proceed through JWT checks without AC-Allow-Origin
    return { allowed: req.method !== 'OPTIONS', headers: baseHeaders };
  }

  let normalizedOrigin = '';
  try {
    normalizedOrigin = new URL(requestOrigin).origin;
  } catch {
    return { allowed: false, headers: baseHeaders };
  }

  if (!allowedOrigins.has(normalizedOrigin)) {
    return { allowed: false, headers: baseHeaders };
  }

  return {
    allowed: true,
    origin: normalizedOrigin,
    headers: {
      ...baseHeaders,
      'Access-Control-Allow-Origin': normalizedOrigin,
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    },
  };
}

Deno.serve(async (req) => {
  const cors = resolveCors(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors.headers, 'Content-Type': 'application/json' },
    });

  if (!cors.allowed) {
    return json(403, { error: 'Origin not allowed.' });
  }
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors.headers });
  }
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return json(500, { error: 'Missing Supabase server environment configuration.' });
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json(401, { error: 'Missing Authorization header' });

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userRes, error: authErr } = await userClient.auth.getUser();
  if (authErr || !userRes.user) return json(401, { error: 'Invalid or expired session.' });

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Verify caller role directly from database (never trust client claims alone)
  const { data: callerRole } = await adminClient
    .from('user_roles')
    .select('role')
    .eq('user_id', userRes.user.id)
    .maybeSingle();

  const { data: callerEmp } = await adminClient
    .from('employees')
    .select('account_status')
    .eq('profile_id', userRes.user.id)
    .maybeSingle();

  const callerIsActive = !callerEmp || callerEmp.account_status === 'active';
  const callerIsAdmin = callerIsActive && (callerRole?.role === 'admin' || callerRole?.role === 'super_admin');
  const callerIsSuperAdmin = callerIsActive && callerRole?.role === 'super_admin';

  if (!callerIsAdmin) return json(403, { error: 'Administrator privileges required.' });

  const payload = (await req.json()) as ProvisionPayload;

  if (payload.action === 'set_role') {
    if (!callerIsSuperAdmin) return json(403, { error: 'Only Super Admin can modify roles.' });
    if (!payload.targetUserId || !payload.role) return json(400, { error: 'targetUserId and role are required.' });
    if (payload.targetUserId === userRes.user.id) return json(400, { error: 'Cannot change your own role.' });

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
        granted_by: userRes.user.id,
      },
      { onConflict: 'user_id' },
    );
    if (roleErr) return json(400, { error: roleErr.message });

    await adminClient.from('audit_logs').insert({
      action: 'role.change',
      actor_user_id: userRes.user.id,
      before_data: before,
      after_data: { targetUserId: payload.targetUserId, role: payload.role, permissions: perms },
    });
    return json(200, { ok: true });
  }

  if (payload.action === 'create_employee' || payload.action === 'approve_request') {
    let targetUid = payload.targetUserId ?? '';
    const email = (payload.email ?? '').trim().toLowerCase();
    const fullName = (payload.fullName ?? '').trim();
    if (!email || !fullName || !payload.joiningDate || !payload.employmentType) {
      return json(400, { error: 'email, fullName, employmentType, and joiningDate are required.' });
    }

    if (payload.action === 'create_employee') {
      const siteUrl = resolveInviteSiteUrl(cors.origin);
      if (!siteUrl) {
        return json(500, { error: 'SITE_URL is not configured for invite redirects.' });
      }
      const { data: invited, error: invErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
        data: { full_name: fullName },
        redirectTo: `${siteUrl}/reset-password?type=invite`,
      });
      if (invErr || !invited.user) return json(400, { error: invErr?.message ?? 'Could not invite user.' });
      targetUid = invited.user.id;
    }

    if (!targetUid) return json(400, { error: 'Missing targetUserId.' });

    let code = (payload.employeeCode ?? '').trim();
    if (!code) {
      const { data: seqData, error: seqErr } = await adminClient.rpc('next_employee_code');
      if (seqErr || !seqData) return json(500, { error: seqErr?.message ?? 'Could not generate employee code.' });
      code = String(seqData);
    }

    const { error: profErr } = await adminClient.from('profiles').upsert({
      id: targetUid,
      email,
      full_name: fullName,
    });
    if (profErr) return json(400, { error: profErr.message });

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
        created_by: userRes.user.id,
      })
      .select()
      .single();
    if (empErr) return json(400, { error: empErr.message });

    await adminClient.from('user_roles').upsert(
      { user_id: targetUid, role: 'employee', permissions: [], granted_by: userRes.user.id },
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
        assigned_by: userRes.user.id,
      });
    }

    if (payload.action === 'approve_request' && payload.requestId) {
      await adminClient
        .from('registration_requests')
        .update({ status: 'approved', reviewed_by: userRes.user.id, reviewed_at: new Date().toISOString() })
        .eq('id', payload.requestId);
    }

    await adminClient.from('audit_logs').insert({
      action: payload.action === 'approve_request' ? 'employee.approve_request' : 'employee.create',
      actor_user_id: userRes.user.id,
      target_employee_id: empRow.id,
      after_data: empRow,
    });

    return json(200, { ok: true, employee: empRow });
  }

  return json(400, { error: 'Unsupported action.' });
});
