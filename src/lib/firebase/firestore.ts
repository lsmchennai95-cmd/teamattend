import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Query,
  type QuerySnapshot,
} from 'firebase/firestore';
import { EMULATOR_HOSTS, FirebaseNotConfiguredError, firebaseApp, useEmulators } from './config';

export const db: Firestore | undefined = firebaseApp ? getFirestore(firebaseApp) : undefined;
if (db && useEmulators) connectFirestoreEmulator(db, EMULATOR_HOSTS.firestoreHost, EMULATOR_HOSTS.firestorePort);

/** Firestore collection names. Keep in sync with firestore.rules and docs/DATABASE_SCHEMA.md. */
export const COLLECTIONS = {
  users: 'users',
  registrationRequests: 'registrationRequests',
  attendance: 'attendance',
  leaveRecords: 'leaveRecords',
  leaveCalendars: 'leaveCalendars',
  leavePolicies: 'leavePolicies',
  leaveTransactions: 'leaveTransactions',
  monthlySummaries: 'monthlySummaries',
  officeSettings: 'officeSettings',
  holidays: 'holidays',
  auditLogs: 'auditLogs',
  counters: 'counters',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

/** Returns the Firestore instance or throws a clear configuration error. */
export function requireDb(): Firestore {
  if (!db) throw new FirebaseNotConfiguredError();
  return db;
}

export function collectionRef(name: CollectionName): CollectionReference<DocumentData> {
  return collection(requireDb(), name);
}

export function docRef(name: CollectionName, id: string): DocumentReference<DocumentData> {
  return doc(requireDb(), name, id);
}

export type Unsubscribe = () => void;
export type WithId<T> = T & { id: string };

/** In development builds only, logs the failed collection/document path and error code. */
export function logReadError(target: string, error: unknown): void {
  if (!import.meta.env.DEV) return;
  const code =
    error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'unknown';
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[firestore][read-failed] ${target} (${code}): ${message}`);
}

function describeTarget(target: DocumentReference<DocumentData> | Query<DocumentData>, label?: string): string {
  if (label) return label;
  if ('path' in target && typeof target.path === 'string') return target.path;
  return 'firestore query';
}

export async function readDoc(
  ref: DocumentReference<DocumentData>,
  label?: string,
): Promise<DocumentSnapshot<DocumentData>> {
  try {
    return await getDoc(ref);
  } catch (error) {
    logReadError(describeTarget(ref, label), error);
    throw error;
  }
}

export async function readQuery(
  q: Query<DocumentData>,
  label?: string,
): Promise<QuerySnapshot<DocumentData>> {
  try {
    return await getDocs(q);
  } catch (error) {
    logReadError(describeTarget(q, label), error);
    throw error;
  }
}

/** Live list subscription that attaches document ids. */
export function subscribeToQuery<T>(
  q: Query<DocumentData>,
  onData: (rows: WithId<T>[]) => void,
  onError: (error: Error) => void,
  label?: string,
): Unsubscribe {
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }))),
    (error) => {
      logReadError(describeTarget(q, label), error);
      onError(error);
    },
  );
}

/** Live single-document subscription; emits null when the document does not exist. */
export function subscribeToDoc<T>(
  ref: DocumentReference<DocumentData>,
  onData: (row: WithId<T> | null) => void,
  onError: (error: Error) => void,
  label?: string,
): Unsubscribe {
  return onSnapshot(
    ref,
    (snap) => onData(snap.exists() ? { ...(snap.data() as T), id: snap.id } : null),
    (error) => {
      logReadError(describeTarget(ref, label), error);
      onError(error);
    },
  );
}
