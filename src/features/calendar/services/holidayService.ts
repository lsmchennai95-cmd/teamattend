import { orderBy, query, where } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, requireDb, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { commitOps, holidayOps } from '@/lib/firestoreWrites';
import { isDateKey } from '@/lib/time';
import type { Holiday } from '@/types';

export function subscribeHolidays(
  first: string,
  last: string,
  onData: (rows: WithId<Holiday>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const q = query(collectionRef(COLLECTIONS.holidays), where('date', '>=', first), where('date', '<=', last));
  return subscribeToQuery<Holiday>(q, onData, onError, `holidays?date=[${first}..${last}]`);
}

/** Every holiday (the collection is small: a few dozen documents per year). */
export function subscribeAllHolidays(
  onData: (rows: WithId<Holiday>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<Holiday>(
    query(collectionRef(COLLECTIONS.holidays), orderBy('date')),
    onData,
    onError,
    'holidays?orderBy=date',
  );
}

/** Admins only (rules). The document id is the date, so one date holds one holiday. Retire with active: false. */
export async function saveHoliday(
  input: { date: string; name: string; active: boolean },
  actorUid: string,
): Promise<void> {
  if (!isDateKey(input.date)) throw new Error('Choose a valid date.');
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error('Holiday name must be 1–80 characters.');
  await commitOps(requireDb(), holidayOps({ ...input, name, actorUid }));
}
