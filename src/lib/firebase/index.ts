export {
  firebaseApp,
  firebaseReady,
  firebaseConfigError,
  missingFirebaseEnv,
  FirebaseNotConfiguredError,
  useEmulators,
} from './config';
export {
  auth,
  requireAuth,
  signInWithEmail,
  createAccount,
  sendPasswordReset,
  signOut,
  subscribeToAuth,
  hasAdminClaim,
  readClaims,
} from './auth';
export {
  db,
  requireDb,
  COLLECTIONS,
  collectionRef,
  docRef,
  subscribeToQuery,
  subscribeToDoc,
  type CollectionName,
  type Unsubscribe,
  type WithId,
} from './firestore';
