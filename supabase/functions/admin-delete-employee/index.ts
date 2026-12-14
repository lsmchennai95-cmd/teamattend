// Supabase Edge Function: admin-delete-employee
// Permanently deletes an employee's database records (transactionally) and Supabase Auth account.
// Strictly restricted to authenticated, active Super Admins verified from public.user_roles.
import { resolveCors, verifyCaller } from '../_shared/adminCors.ts';

interface DeleteEmployeePayload {
  targetUserId?: string;
}

Deno.serve(async (req) => {
  const cors = resolveCors(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors.headers, 'Content-Type': 'application/json' },
    });

  if (!cors.allowed) return json(403, { error: 'Origin not allowed.' });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors.headers });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });

  const verified = await verifyCaller(req);
  if (!verified.ok) return json(verified.status, { error: verified.error });

  const { user, adminClient, isSuperAdmin } = verified.caller;
  if (!isSuperAdmin) {
    return json(403, { error: 'Only Super Admin can permanently delete employees.' });
  }

  let payload: DeleteEmployeePayload = {};
  try {
    payload = (await req.json()) as DeleteEmployeePayload;
  } catch {
    return json(400, { error: 'Invalid JSON payload.' });
  }

  const targetUserId = (payload.targetUserId ?? '').trim();
  if (!targetUserId) {
    return json(400, { error: 'targetUserId is required.' });
  }

  if (targetUserId === user.id) {
    return json(400, { error: 'You cannot permanently delete your own Super Admin account.' });
  }

  // Verify target exists (either in employees, profiles, or auth) and guard against deleting Super Admin
  const { data: targetRole } = await adminClient
    .from('user_roles')
    .select('role')
    .eq('user_id', targetUserId)
    .maybeSingle();

  if (targetRole?.role === 'super_admin') {
    const { data: superAdmins } = await adminClient
      .from('user_roles')
      .select('user_id, employees(account_status)')
      .eq('role', 'super_admin');

    const remainingActive = (superAdmins ?? []).filter((r) => {
      if (r.user_id === targetUserId) return false;
      const emp = r.employees as unknown as { account_status?: string } | null;
      return !emp || emp.account_status === 'active';
    }).length;

    if (remainingActive < 1) {
      return json(400, { error: 'Cannot delete the last active Super Admin.' });
    }
    return json(403, { error: 'Super Admin accounts must be demoted before permanent employee deletion.' });
  }

  // Atomically purge DB records and audit-anonymize FKs before removing the Supabase Auth identity
  const { data: purgeRes, error: purgeErr } = await adminClient.rpc('admin_purge_employee_data', {
    p_target_user_id: targetUserId,
    p_actor_user_id: user.id,
  });

  if (purgeErr) {
    return json(400, { error: purgeErr.message });
  }

  const { error: authDelErr } = await adminClient.auth.admin.deleteUser(targetUserId);
  if (authDelErr && authDelErr.status !== 404) {
    return json(500, {
      error: `Employee records were purged, but Auth user deletion failed: ${authDelErr.message}`,
    });
  }

  return json(200, {
    ok: true,
    deletedUserId: targetUserId,
    employeeCode: (purgeRes as { employeeCode?: string } | null)?.employeeCode ?? '',
  });
});
