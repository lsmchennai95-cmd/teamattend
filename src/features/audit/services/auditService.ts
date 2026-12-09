import { COLLECTIONS, collectionRef, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import type { AuditLog } from '@/types';

/** Audit entries are admin-readable and appended only by trusted server code. */
export function subscribeAuditLogs(
  onData: (rows: WithId<AuditLog>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<AuditLog>(collectionRef(COLLECTIONS.auditLogs), onData, onError);
}
