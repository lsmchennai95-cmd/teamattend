import { limit, orderBy, query, Timestamp, where, type QueryConstraint } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, readQuery, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { addDays, istInstant } from '@/lib/time';
import type { AuditLog } from '@/types';

/** Every audit entry (Super Admin only by rules). Prefer fetchAuditLogs for the viewer. */
export function subscribeAuditLogs(
  onData: (rows: WithId<AuditLog>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<AuditLog>(collectionRef(COLLECTIONS.auditLogs), onData, onError, 'auditLogs');
}

export interface AuditFilter {
  action?: string;
  actorUid?: string;
  targetUid?: string;
  /** IST dates, inclusive. */
  from?: string;
  to?: string;
}

export const AUDIT_PAGE_SIZE = 200;

/**
 * Newest audit entries matching the filter. One equality filter (target, else actor, else action) and the
 * date range run in Firestore, using the auditLogs (field, timestamp DESC) indexes; any further equality
 * filter is applied to the returned page.
 */
export async function fetchAuditLogs(f: AuditFilter, max = AUDIT_PAGE_SIZE): Promise<WithId<AuditLog>[]> {
  const constraints: QueryConstraint[] = [];
  const server: [keyof AuditLog, string] | null = f.targetUid
    ? ['targetEmployeeUid', f.targetUid]
    : f.actorUid
      ? ['actorUid', f.actorUid]
      : f.action
        ? ['action', f.action]
        : null;
  if (server) constraints.push(where(server[0], '==', server[1]));
  if (f.from) constraints.push(where('timestamp', '>=', Timestamp.fromDate(istInstant(f.from, '00:00'))));
  if (f.to) constraints.push(where('timestamp', '<', Timestamp.fromDate(istInstant(addDays(f.to, 1), '00:00'))));
  constraints.push(orderBy('timestamp', 'desc'), limit(max));
  const snap = await readQuery(query(collectionRef(COLLECTIONS.auditLogs), ...constraints), 'auditLogs');
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as AuditLog) }))
    .filter(
      (r) =>
        (!f.action || r.action === f.action) &&
        (!f.actorUid || r.actorUid === f.actorUid) &&
        (!f.targetUid || r.targetEmployeeUid === f.targetUid),
    );
}

/** Every action name the app writes, for the viewer's filter. */
export const AUDIT_ACTIONS = [
  'employee.create',
  'employee.approve_request',
  'employee.update',
  'employee.activate',
  'employee.deactivate',
  'role.change',
  'attendance.correct',
  'leave.create',
  'leave.cancel',
  'policy.create',
  'policy.version',
  'policy.activate',
  'policy.deactivate',
  'policy.assign',
  'settings.update',
  'holiday.save',
  'balance.adjust',
  'month.close',
  'migration.v2',
  'config.seed',
  'super_admin.bootstrap',
] as const;
