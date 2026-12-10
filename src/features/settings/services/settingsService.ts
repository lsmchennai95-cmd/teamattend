import type { DocumentData } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  requireDb,
  subscribeToDoc,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import { commitOps, officeSettingsOps } from '@/lib/firestoreWrites';
import { validateOfficeConfig, type OfficeConfig } from '@/lib/officeSettings';
import type { OfficeSettings } from '@/types';

/** The id of the single settings document (kept from v1; see docs/SCHEMA.md). */
export const OFFICE_SETTINGS_ID = 'active';

export function subscribeOfficeSettings(
  onData: (rows: WithId<OfficeSettings>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<OfficeSettings>(
    collectionRef(COLLECTIONS.officeSettings),
    onData,
    onError,
    'officeSettings',
  );
}

/** `officeSettings/active` (raw); null when it has not been created yet. Read it through normalizeOfficeSettings. */
export function subscribeActiveSettings(
  onData: (raw: DocumentData | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToDoc<DocumentData>(
    docRef(COLLECTIONS.officeSettings, OFFICE_SETTINGS_ID),
    onData,
    onError,
    `officeSettings/${OFFICE_SETTINGS_ID}`,
  );
}

/** Super Admin only (rules). Writes the full config and an audit entry in one batch. */
export async function saveOfficeSettings(
  config: OfficeConfig,
  before: DocumentData | null,
  actorUid: string,
): Promise<void> {
  const problems = validateOfficeConfig(config);
  if (problems.length) throw new Error(problems.join(' '));
  // `before` may carry the document id added by subscribeToDoc; it is not a stored field.
  const previous = before ? Object.fromEntries(Object.entries(before).filter(([key]) => key !== 'id')) : null;
  await commitOps(requireDb(), officeSettingsOps({ config, before: previous, actorUid }));
}
