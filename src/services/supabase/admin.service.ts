import { addDays, istInstant } from '@/lib/time';
import type { AuditLog, Role } from '@/types';
import { requireSupabase } from './client';
import { subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

export interface AuditFilter {
  action?: string;
  actorUid?: string;
  targetUid?: string;
  from?: string;
  to?: string;
}

export const AUDIT_PAGE_SIZE = 200;

interface AuditDbRow {
  id: string;
  action: string;
  actor_user_id: string | null;
  target_employee_id: string | null;
  before_data: unknown;
  after_data: unknown;
  reason: string | null;
  created_at: string;
  target: { profile_id: string } | null;
}

function mapAuditRow(r: AuditDbRow): WithId<AuditLog> {
  return {
    id: r.id,
    action: r.action,
    actorUid: r.actor_user_id ?? undefined,
    targetEmployeeUid: r.target?.profile_id ?? r.target_employee_id ?? undefined,
    before: r.before_data,
    after: r.after_data,
    reason: r.reason ?? undefined,
    timestamp: r.created_at,
  };
}

export async function fetchAuditLogs(f: AuditFilter = {}, max = AUDIT_PAGE_SIZE): Promise<WithId<AuditLog>[]> {
  const client = requireSupabase();
  let q = client
    .from('audit_logs')
    .select(
      `
      id, action, actor_user_id, target_employee_id, before_data, after_data, reason, created_at,
      target:employees!audit_logs_target_employee_id_fkey(profile_id)
    `,
    )
    .order('created_at', { ascending: false })
    .limit(max);

  if (f.action) q = q.eq('action', f.action);
  if (f.actorUid) q = q.eq('actor_user_id', f.actorUid);
  if (f.from) q = q.gte('created_at', istInstant(f.from, '00:00').toISOString());
  if (f.to) q = q.lt('created_at', istInstant(addDays(f.to, 1), '00:00').toISOString());

  const { data, error } = await q;
  if (error) throw toServiceError(error, 'Could not load audit logs.');

  const mapped = ((data ?? []) as unknown as AuditDbRow[]).map(mapAuditRow);
  return f.targetUid ? mapped.filter((r) => r.targetEmployeeUid === f.targetUid) : mapped;
}

export function subscribeAuditLogs(onData: (rows: WithId<AuditLog>[]) => void, onError: (e: Error) => void): Unsubscribe {
  return subscribeTable('audit_logs', ['audit_logs'], () => fetchAuditLogs(), onData, onError);
}

export async function updateUserRole(targetUserId: string, role: Role, permissions: string[] = []): Promise<void> {
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('admin-provision', {
    body: { action: 'set_role', targetUserId, role, permissions },
  });
  if (error) throw toServiceError(error, 'Could not update role.');
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }
}

export const AUDIT_ACTIONS = [
  'employee.create',
  'employee.approve_request',
  'employee.resend_invite',
  'employee.remove_access',
  'employee.delete_permanent',
  'employee.update',
  'employee.activate',
  'employee.deactivate',
  'role.change',
  'attendance.correct',
  'leave.submit',
  'leave.approve',
  'leave.reject',
  'leave.cancel',
  'leave_type.create',
  'leave_type.update',
  'policy.create',
  'policy.version',
  'policy.activate',
  'policy.deactivate',
  'policy.assign',
  'settings.update',
  'holiday.save',
  'balance.adjust',
  'month.close',
] as const;
