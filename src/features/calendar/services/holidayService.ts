import { query, where } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import type { Holiday } from '@/types';

export function subscribeHolidays(
  first: string,
  last: string,
  onData: (rows: WithId<Holiday>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const q = query(collectionRef(COLLECTIONS.holidays), where('date', '>=', first), where('date', '<=', last));
  return subscribeToQuery<Holiday>(q, onData, onError);
}
