import { COLLECTIONS, collectionRef, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import type { OfficeSettings } from '@/types';

export function subscribeOfficeSettings(
  onData: (rows: WithId<OfficeSettings>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<OfficeSettings>(collectionRef(COLLECTIONS.officeSettings), onData, onError);
}
