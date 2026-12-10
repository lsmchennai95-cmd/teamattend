import {
  collection,
  connectFirestoreEmulator,
  doc,
  getFirestore,
  onSnapshot,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Query,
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
  leaveDays: 'leaveDays',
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

/** Live list subscription that attaches document ids. */
export function subscribeToQuery<T>(
  q: Query<DocumentData>,
  onData: (rows: WithId<T>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(q, (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }))), onError);
}

/** Live single-document subscription; emits null when the document does not exist. */
export function subscribeToDoc<T>(
  ref: DocumentReference<DocumentData>,
  onData: (row: WithId<T> | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(ref, (snap) => onData(snap.exists() ? { ...(snap.data() as T), id: snap.id } : null), onError);
}
