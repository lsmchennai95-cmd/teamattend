import {
  browserLocalPersistence,
  browserSessionPersistence,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type Auth,
  type User,
  type UserCredential,
} from 'firebase/auth';
import { EMULATOR_HOSTS, FirebaseNotConfiguredError, firebaseApp, useEmulators } from './config';

export const auth: Auth | undefined = firebaseApp ? getAuth(firebaseApp) : undefined;
if (auth && useEmulators) connectAuthEmulator(auth, EMULATOR_HOSTS.auth, { disableWarnings: true });

/** Returns the Auth instance or throws a clear configuration error. */
export function requireAuth(): Auth {
  if (!auth) throw new FirebaseNotConfiguredError();
  return auth;
}

export async function signInWithEmail(email: string, password: string, remember: boolean): Promise<UserCredential> {
  const a = requireAuth();
  await setPersistence(a, remember ? browserLocalPersistence : browserSessionPersistence);
  return signInWithEmailAndPassword(a, email.trim(), password);
}

export function createAccount(email: string, password: string): Promise<UserCredential> {
  return createUserWithEmailAndPassword(requireAuth(), email.trim(), password);
}

export function sendPasswordReset(email: string): Promise<void> {
  return sendPasswordResetEmail(requireAuth(), email.trim());
}

export async function signOut(): Promise<void> {
  if (auth) await firebaseSignOut(auth);
}

/** Subscribes to auth state. Returns a no-op unsubscribe when Firebase is not configured. */
export function subscribeToAuth(listener: (user: User | null) => void): () => void {
  if (!auth) {
    listener(null);
    return () => undefined;
  }
  return onAuthStateChanged(auth, listener);
}

/** Reads the `admin` custom claim that Firestore rules use for authorization. */
export async function hasAdminClaim(user: User): Promise<boolean> {
  const token = await user.getIdTokenResult();
  return token.claims.admin === true;
}

/**
 * All custom claims of the signed-in user. Pass `forceRefresh` after an Admin SDK script changed the
 * user's claims (scripts/admin/set-role.mjs), otherwise the cached ID token keeps the old ones for up to an hour.
 */
export async function readClaims(user: User, forceRefresh = false): Promise<Record<string, unknown>> {
  return (await user.getIdTokenResult(forceRefresh)).claims as Record<string, unknown>;
}
