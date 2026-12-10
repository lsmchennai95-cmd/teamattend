import { serverTimestamp, setDoc } from 'firebase/firestore';
import {
  COLLECTIONS,
  createAccount,
  docRef,
  readClaims,
  readDoc,
  sendPasswordReset,
  signInWithEmail,
  signOut,
} from '@/lib/firebase';
import type { User } from 'firebase/auth';
import { normalizeProfile } from '@/lib/normalize';
import { claimsFromToken, type Claims } from '@/lib/permissions';
import type { UserProfile } from '@/types';

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const snap = await readDoc(docRef(COLLECTIONS.users, uid), `users/${uid}`);
  return snap.exists() ? normalizeProfile(snap.data(), snap.id) : null;
}

/** Loads profile and claims for the signed-in user. `forceRefresh` re-reads claims after a role change. */
export async function loadSessionDetails(
  user: User,
  forceRefresh = false,
): Promise<{ profile: UserProfile | null; isAdminClaim: boolean; claims: Claims }> {
  const [profile, raw] = await Promise.all([fetchUserProfile(user.uid), readClaims(user, forceRefresh)]);
  const claims = claimsFromToken(raw);
  return { profile, isAdminClaim: claims.isAdmin, claims };
}

/** Signs in. Redirection happens in PublicOnlyRoute once the session (profile + claims) resolves. */
export async function login(email: string, password: string, remember: boolean): Promise<void> {
  await signInWithEmail(email, password, remember);
}

/**
 * Creates an Auth account and a pending registration request. This grants no access:
 * an admin must provision `users/{uid}` with trusted tooling. Signs out afterwards.
 */
export async function requestAccess(name: string, email: string, password: string): Promise<void> {
  const { user } = await createAccount(email, password);
  try {
    await setDoc(docRef(COLLECTIONS.registrationRequests, user.uid), {
      uid: user.uid,
      name: name.trim(),
      email: (user.email ?? email).toLowerCase(),
      createdAt: serverTimestamp(),
      status: 'pending',
    });
  } finally {
    await signOut();
  }
}

export const resetPassword = (email: string): Promise<void> => sendPasswordReset(email);

export { signOut };
