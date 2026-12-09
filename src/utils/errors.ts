import { FirebaseError } from 'firebase/app';
import { FirebaseNotConfiguredError } from '@/lib/firebase/config';

const FRIENDLY_MESSAGES: Record<string, string> = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/user-disabled': 'This account has been disabled. Contact your administrator.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/email-already-in-use': 'An account already exists for this email.',
  'auth/weak-password': 'Choose a stronger password (at least 8 characters).',
  'auth/network-request-failed': 'Network error. Check your connection and try again.',
  'permission-denied': 'You do not have permission to access this data.',
  unavailable: 'The service is temporarily unavailable. Try again shortly.',
  'failed-precondition': 'A required Firestore index is missing. Deploy firestore.indexes.json.',
};

/** Centralised conversion of any thrown value to a user-facing message. */
export function toErrorMessage(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (error instanceof FirebaseNotConfiguredError) return error.message;
  if (error instanceof FirebaseError) return FRIENDLY_MESSAGES[error.code] ?? error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
