import {
  normalizeEmployeeInput,
  validateEmployeeEdit,
  type EmployeeEdit,
  type EmployeeInput,
} from '@/services/employees/employeeValidation';
import type { AccountStatus, RegistrationRequest, Role, UserProfile } from '@/types';
import { requireSupabase } from './client';
import { subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

type OnError = (error: Error) => void;

export const EMPLOYEE_ID_PREFIX = 'TA-';
export const formatEmployeeId = (n: number): string => `${EMPLOYEE_ID_PREFIX}${String(n).padStart(4, '0')}`;

interface EmployeeJoinRow {
  id: string;
  profile_id: string;
  employee_code: string;
  employment_type: 'Trainee' | 'Permanent';
  department: string | null;
  joining_date: string;
  account_status: AccountStatus;
  assigned_policy_id: string | null;
  created_at: string;
  updated_at: string;
  profile: { id: string; email: string; full_name: string } | null;
  assignments?: Array<{ policy_id: string; effective_from: string }>;
}

export async function resolveEmployeeDbId(uidOrEmployeeId: string): Promise<string> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('employees')
    .select('id')
    .or(`id.eq.${uidOrEmployeeId},profile_id.eq.${uidOrEmployeeId}`)
    .maybeSingle();
  if (error) throw toServiceError(error, 'Could not resolve employee record.');
  if (!data) throw new Error('Employee record not found.');
  return data.id;
}

export async function fetchAllEmployees(): Promise<WithId<UserProfile>[]> {
  const client = requireSupabase();
  const [empRes, roleRes] = await Promise.all([
    client
      .from('employees')
      .select(
        `
        id, profile_id, employee_code, employment_type, department, joining_date,
        account_status, assigned_policy_id, created_at, updated_at,
        profile:profiles!employees_profile_id_fkey(id, email, full_name),
        assignments:employee_policy_assignments(policy_id, effective_from)
      `,
      )
      .order('employee_code', { ascending: true }),
    client.from('user_roles').select('user_id, role, permissions'),
  ]);

  if (empRes.error) throw toServiceError(empRes.error, 'Could not load employees.');
  if (roleRes.error) throw toServiceError(roleRes.error, 'Could not load roles.');

  const roleByUser = new Map<string, { role: Role; perms: string[] }>(
    (roleRes.data ?? []).map((r) => [
      String(r.user_id),
      {
        role: r.role as Role,
        perms: Array.isArray(r.permissions) ? r.permissions.filter((p): p is string => typeof p === 'string') : [],
      },
    ]),
  );

  return ((empRes.data ?? []) as unknown as EmployeeJoinRow[]).map((e) => {
    const assignments = (e.assignments ?? [])
      .map((a) => ({ policyId: a.policy_id, effectiveFrom: a.effective_from }))
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

    return {
      id: e.profile_id,
      uid: e.profile_id,
      employeeRecordId: e.id,
      employeeId: e.employee_code,
      name: e.profile?.full_name ?? '',
      email: e.profile?.email ?? '',
      role: roleByUser.get(e.profile_id)?.role ?? 'employee',
      perms: roleByUser.get(e.profile_id)?.perms ?? [],
      employmentType: e.employment_type,
      joiningDate: e.joining_date,
      assignedPolicyId: e.assigned_policy_id ?? '',
      accountStatus: e.account_status,
      leavePolicyAssignments: assignments.length
        ? assignments
        : e.assigned_policy_id
          ? [{ policyId: e.assigned_policy_id, effectiveFrom: e.joining_date }]
          : [],
      department: e.department ?? '',
      createdAt: e.created_at,
      updatedAt: e.updated_at,
    };
  });
}

export function subscribeUsers(onData: (rows: WithId<UserProfile>[]) => void, onError: OnError): Unsubscribe {
  return subscribeTable(
    'employees',
    ['employees', 'profiles', 'user_roles', 'employee_policy_assignments'],
    fetchAllEmployees,
    onData,
    onError,
  );
}

export async function fetchPendingRequests(): Promise<WithId<RegistrationRequest>[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('registration_requests')
    .select('id, user_id, full_name, email, status, created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) throw toServiceError(error, 'Could not load registration requests.');
  return (data ?? []).map((r) => ({
    id: r.id,
    uid: r.user_id,
    name: r.full_name,
    email: r.email,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export function subscribePendingRequests(
  onData: (rows: WithId<RegistrationRequest>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    'registration_requests',
    ['registration_requests'],
    fetchPendingRequests,
    onData,
    onError,
  );
}

export async function createEmployee(input: EmployeeInput, _actorUid: string): Promise<string> {
  void _actorUid;
  const data = normalizeEmployeeInput(input);
  const client = requireSupabase();
  const { data: res, error } = await client.functions.invoke('admin-provision', {
    body: {
      action: 'create_employee',
      email: data.email,
      fullName: data.name,
      employeeCode: data.employeeId || undefined,
      employmentType: data.employmentType,
      department: data.department,
      joiningDate: data.joiningDate,
      assignedPolicyId: data.assignedPolicyId || null,
      accountStatus: data.accountStatus,
    },
  });
  if (error) throw toServiceError(error, 'Could not create employee.');
  if (res && typeof res === 'object' && 'error' in res && res.error) {
    throw new Error(String((res as { error: unknown }).error));
  }
  const emp = (res as { employee?: { profile_id?: string } } | null)?.employee;
  return emp?.profile_id ?? '';
}

export async function approveRegistrationRequest(
  request: RegistrationRequest,
  input: EmployeeInput,
  _actorUid: string,
): Promise<void> {
  void _actorUid;
  const data = normalizeEmployeeInput({ ...input, email: request.email });
  const client = requireSupabase();
  const { data: res, error } = await client.functions.invoke('admin-provision', {
    body: {
      action: 'approve_request',
      requestId: request.id,
      targetUserId: request.uid,
      email: request.email,
      fullName: data.name,
      employeeCode: data.employeeId || undefined,
      employmentType: data.employmentType,
      department: data.department,
      joiningDate: data.joiningDate,
      assignedPolicyId: data.assignedPolicyId || null,
      accountStatus: data.accountStatus,
    },
  });
  if (error) throw toServiceError(error, 'Could not approve registration request.');
  if (res && typeof res === 'object' && 'error' in res && res.error) {
    throw new Error(String((res as { error: unknown }).error));
  }
}

export async function updateEmployee(employee: UserProfile, edit: EmployeeEdit, _actorUid: string): Promise<void> {
  void _actorUid;
  if (employee.role !== 'employee') throw new Error('Administrator accounts are managed with Super Admin tools.');
  const problems = validateEmployeeEdit(edit);
  if (problems.length) throw new Error(problems.join(' '));

  const client = requireSupabase();
  const empId = employee.employeeRecordId ?? (await resolveEmployeeDbId(employee.uid));
  const { error } = await client.rpc('update_employee_profile', {
    p_employee_id: empId,
    p_full_name: edit.name.trim(),
    p_employment_type: edit.employmentType,
    p_joining_date: edit.joiningDate,
    p_department: edit.department.trim(),
  });
  if (error) throw toServiceError(error, 'Could not update the employee.');
}

export async function setEmployeeStatus(
  employee: UserProfile,
  accountStatus: AccountStatus,
  _actorUid: string,
): Promise<void> {
  void _actorUid;
  if (employee.role !== 'employee') throw new Error('Administrator accounts cannot be deactivated here.');
  const client = requireSupabase();
  const empId = employee.employeeRecordId ?? (await resolveEmployeeDbId(employee.uid));
  const { error } = await client.rpc('set_employee_account_status', {
    p_employee_id: empId,
    p_status: accountStatus,
  });
  if (error) throw toServiceError(error, 'Could not update employee status.');
}

export interface PendingInviteInfo {
  invitedAt: string;
  sentAt: string | null;
}

export async function fetchPendingInviteStatuses(): Promise<{
  pendingUserIds: Set<string>;
  pendingInvites: Record<string, PendingInviteInfo>;
}> {
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('admin-provision', {
    body: { action: 'list_invite_statuses' },
  });
  if (error) return { pendingUserIds: new Set(), pendingInvites: {} };
  const res = data as {
    pendingUserIds?: unknown;
    pendingInvites?: Record<string, PendingInviteInfo>;
  } | null;
  const ids = Array.isArray(res?.pendingUserIds)
    ? res.pendingUserIds.filter((id): id is string => typeof id === 'string')
    : [];
  return {
    pendingUserIds: new Set(ids),
    pendingInvites: res?.pendingInvites && typeof res.pendingInvites === 'object' ? res.pendingInvites : {},
  };
}

export async function fetchPendingInviteUserIds(): Promise<Set<string>> {
  const { pendingUserIds } = await fetchPendingInviteStatuses();
  return pendingUserIds;
}

export async function resendEmployeeInvite(targetUserId: string): Promise<void> {
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('admin-provision', {
    body: { action: 'resend_invite', targetUserId },
  });
  if (error) throw toServiceError(error, 'Could not resend invitation.');
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }
}

export async function removeEmployeeAccess(targetUserId: string): Promise<void> {
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('admin-provision', {
    body: { action: 'remove_employee_access', targetUserId },
  });
  if (error) throw toServiceError(error, 'Could not remove employee access.');
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }
}

export async function permanentlyDeleteEmployee(targetUserId: string): Promise<void> {
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('admin-delete-employee', {
    body: { targetUserId },
  });
  if (error) throw toServiceError(error, 'Could not permanently delete employee.');
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }
}
