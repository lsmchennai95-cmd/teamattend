import { getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  COLLECTIONS,
  createAccount,
  docRef,
  hasAdminClaim,
  sendPasswordReset,
  signInWithEmail,
  signOut,
} from '@/lib/firebase';
import type { User } from 'firebase/auth';
import type { UserProfile } from '@/types';

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(docRef(COLLECTIONS.users, uid));
  return snap.exists() ? (snap.data() as UserProfile) : null;
}

/** Loads profile and admin claim for the signed-in user. */
export async function loadSessionDetails(user: User): Promise<{ profile: UserProfile | null; isAdminClaim: boolean }> {
  const [profile, isAdminClaim] = await Promise.all([fetchUserProfile(user.uid), hasAdminClaim(user)]);
  return { profile, isAdminClaim };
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
