import { COLLECTIONS, collectionRef, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import type { LeavePolicy } from '@/types';

/** Leave policies are readable by any signed-in user; writes require trusted tooling. */
export function subscribePolicies(
  onData: (rows: WithId<LeavePolicy>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<LeavePolicy>(collectionRef(COLLECTIONS.leavePolicies), onData, onError);
}
