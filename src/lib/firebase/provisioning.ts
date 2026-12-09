import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  sendPasswordResetEmail,
  setPersistence,
  signOut,
} from 'firebase/auth';
import { connectFirestoreEmulator, doc, getFirestore, serverTimestamp, setDoc } from 'firebase/firestore';
import { EMULATOR_HOSTS, FirebaseNotConfiguredError, firebaseOptions, firebaseReady, useEmulators } from './config';
import { COLLECTIONS } from './firestore';

/**
 * A second, named Firebase app used ONLY to create Auth accounts for new employees.
 * Creating a user signs that user in on the Auth instance used — doing it here keeps the
 * administrator signed in on the main app. Persistence is in-memory and the new user is
 * signed out immediately, so nothing about the employee session is stored in the browser.
 */
const PROVISIONING_APP = 'teamattend-provisioning';

async function provisioningApp() {
  if (!firebaseReady) throw new FirebaseNotConfiguredError();
  const existing = getApps().some((a) => a.name === PROVISIONING_APP);
  const app = existing ? getApp(PROVISIONING_APP) : initializeApp(firebaseOptions, PROVISIONING_APP);
  const auth = getAuth(app);
  const db = getFirestore(app);
  if (!existing && useEmulators) {
    connectAuthEmulator(auth, EMULATOR_HOSTS.auth, { disableWarnings: true });
    connectFirestoreEmulator(db, EMULATOR_HOSTS.firestoreHost, EMULATOR_HOSTS.firestorePort);
  }
  await setPersistence(auth, inMemoryPersistence);
  return { auth, db };
}

/** Random throwaway password; never shown to anyone. The employee sets their own via the reset email. */
function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `${btoa(String.fromCharCode(...bytes))}aA1!`;
}

/**
 * Creates an Email/Password account, files a pending `registrationRequests/{uid}` as that new
 * user (allowed by the existing self-registration rule), and emails a "set your password" link.
 * The pending request means a failed profile write is never orphaned: it appears under
 * Admin → Employees → Pending access requests and can be approved later.
 * Returns the new Firebase UID. The admin's own session is not affected.
 */
export async function createAuthAccountForEmployee(email: string, name: string): Promise<string> {
  const { auth, db } = await provisioningApp();
  try {
    const { user } = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), randomPassword());
    await setDoc(doc(db, COLLECTIONS.registrationRequests, user.uid), {
      uid: user.uid,
      name: name.trim(),
      email: user.email,
      createdAt: serverTimestamp(),
      status: 'pending',
    });
    await sendPasswordResetEmail(auth, user.email ?? email);
    return user.uid;
  } finally {
    await signOut(auth);
  }
}
