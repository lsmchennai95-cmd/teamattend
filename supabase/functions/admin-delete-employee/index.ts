// Supabase Edge Function: admin-delete-employee
// Permanently deletes an employee's database records (transactionally) and Supabase Auth account.
// Strictly restricted to authenticated, active Super Admins verified from public.user_roles.
import { corsPreflightResponse, resolveCors, verifyCaller } from '../_shared/adminCors.ts';

interface DeleteEmployeePayload {
  targetUserId?: string;
  targetEmployeeId?: string;
  employeeId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = resolveCors(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors.headers, 'Content-Type': 'application/json' },
    });

  try {
    if (!cors.allowed) {
      return json(403, { code: 'CORS_FORBIDDEN', error: 'Origin not allowed.' });
    }
    if (req.method === 'OPTIONS') {
      return corsPreflightResponse(cors.headers);
    }
    if (req.method !== 'POST') {
      return json(405, { code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
    }

    const verified = await verifyCaller(req);
    if (!verified.ok) {
      return json(verified.status, { code: verified.code, error: verified.error });
    }

    const { user, adminClient, isSuperAdmin } = verified.caller;
    if (!isSuperAdmin) {
      return json(403, {
        code: 'FORBIDDEN',
        error: 'Only Super Admin can permanently delete employees.',
      });
    }

    let payload: DeleteEmployeePayload = {};
    try {
      payload = (await req.json()) as DeleteEmployeePayload;
    } catch {
      return json(400, { code: 'INVALID_JSON', error: 'Invalid request payload.' });
    }

    const rawTarget = (payload.targetUserId ?? payload.targetEmployeeId ?? payload.employeeId ?? '').trim();
    if (!rawTarget) {
      return json(400, { code: 'VALIDATION_ERROR', error: 'Target employee identifier is required.' });
    }

    // Resolve target profile UUID whether caller passed profiles.id, employees.id, or employees.employee_code
    let targetUserId = rawTarget;
    let resolvedEmp: { id: string; profile_id: string; employee_code: string } | null = null;

    if (UUID_RE.test(rawTarget)) {
      const { data: byProfileOrId, error: lookupErr } = await adminClient
        .from('employees')
        .select('id, profile_id, employee_code')
        .or(`profile_id.eq.${rawTarget},id.eq.${rawTarget}`)
        .maybeSingle();
      if (lookupErr) {
        return json(500, { code: 'DATABASE_ERROR', error: lookupErr.message });
      }
      if (byProfileOrId) {
        resolvedEmp = byProfileOrId;
        targetUserId = byProfileOrId.profile_id;
      }
    } else {
      const { data: byCode, error: codeErr } = await adminClient
        .from('employees')
        .select('id, profile_id, employee_code')
        .eq('employee_code', rawTarget)
        .maybeSingle();
      if (codeErr) {
        return json(500, { code: 'DATABASE_ERROR', error: codeErr.message });
      }
      if (!byCode) {
        return json(404, { code: 'EMPLOYEE_NOT_FOUND', error: 'Employee record not found.' });
      }
      resolvedEmp = byCode;
      targetUserId = byCode.profile_id;
    }

    if (targetUserId === user.id) {
      return json(400, {
        code: 'SELF_DELETE_FORBIDDEN',
        error: 'You cannot permanently delete your own Super Admin account.',
      });
    }

    // Ensure target exists in profiles, employees, or Auth before executing purge
    const { data: targetProfile } = await adminClient
      .from('profiles')
      .select('id')
      .eq('id', targetUserId)
      .maybeSingle();
    const { data: targetAuthRes } = await adminClient.auth.admin.getUserById(targetUserId);

    if (!resolvedEmp && !targetProfile && !targetAuthRes?.user) {
      return json(404, { code: 'EMPLOYEE_NOT_FOUND', error: 'Employee not found.' });
    }

    // Check role & prevent deleting Super Admin or the last active Super Admin (separate queries; no invalid embedded join)
    const { data: targetRole, error: roleErr } = await adminClient
      .from('user_roles')
      .select('role')
      .eq('user_id', targetUserId)
      .maybeSingle();

    if (roleErr) {
      return json(500, { code: 'DATABASE_ERROR', error: roleErr.message });
    }

    if (targetRole?.role === 'super_admin') {
      const { data: superRoles } = await adminClient
        .from('user_roles')
        .select('user_id')
        .eq('role', 'super_admin');

      const otherIds = (superRoles ?? []).map((r) => r.user_id).filter((id) => id !== targetUserId);
      let remainingActive = 0;
      if (otherIds.length > 0) {
        const { data: otherEmps } = await adminClient
          .from('employees')
          .select('profile_id, account_status')
          .in('profile_id', otherIds);
        const statusByUid = new Map((otherEmps ?? []).map((e) => [e.profile_id, e.account_status]));
        remainingActive = otherIds.filter((id) => {
          const st = statusByUid.get(id);
          return !st || st === 'active';
        }).length;
      }

      if (remainingActive < 1) {
        return json(400, {
          code: 'LAST_SUPER_ADMIN',
          error: 'Cannot delete the last active Super Admin.',
        });
      }
      return json(403, {
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Super Admin accounts must be demoted before permanent employee deletion.',
      });
    }

    // Atomically purge DB records and decouple/anonymize FKs before removing the Supabase Auth identity
    const { data: purgeRes, error: purgeErr } = await adminClient.rpc('admin_purge_employee_data', {
      p_target_user_id: targetUserId,
      p_actor_user_id: user.id,
    });

    if (purgeErr) {
      const isConstraint = purgeErr.code === '23503' || /foreign key|constraint/i.test(purgeErr.message);
      return json(isConstraint ? 409 : 400, {
        code: isConstraint ? 'DATABASE_CONSTRAINT' : 'PURGE_FAILED',
        error: purgeErr.message,
      });
    }

    const { error: authDelErr } = await adminClient.auth.admin.deleteUser(targetUserId);
    if (authDelErr && authDelErr.status !== 404) {
      return json(500, {
        code: 'AUTH_DELETE_FAILED',
        error: `Employee records were purged, but Auth user deletion failed: ${authDelErr.message}`,
      });
    }

    return json(200, {
      ok: true,
      deletedUserId: targetUserId,
      employeeCode: (purgeRes as { employeeCode?: string } | null)?.employeeCode ?? resolvedEmp?.employee_code ?? '',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected Edge Function internal error.';
    return json(500, { code: 'INTERNAL_ERROR', error: message });
  }
});
