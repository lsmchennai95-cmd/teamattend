import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';

/**
 * The single place where the Firebase web app is configured and initialised.
 * Values come from Vite `VITE_FIREBASE_*` variables (see `.env.example`).
 * These are public client identifiers — never put service-account credentials here.
 */
const REQUIRED_ENV = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  appId: 'VITE_FIREBASE_APP_ID',
} as const;

const env = import.meta.env;

export const firebaseOptions: FirebaseOptions = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || undefined,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || undefined,
};

/**
 * Local development/testing against the Firebase Emulator Suite (`npm run emulators`).
 * Only honoured when VITE_FIREBASE_USE_EMULATORS is exactly "true".
 */
export const useEmulators = env.VITE_FIREBASE_USE_EMULATORS === 'true';
export const EMULATOR_HOSTS = {
  auth: 'http://127.0.0.1:9099',
  firestoreHost: '127.0.0.1',
  firestorePort: 8080,
} as const;

/** Names of required environment variables that are empty or missing. */
export const missingFirebaseEnv: readonly string[] = Object.entries(REQUIRED_ENV)
  .filter(([key]) => !firebaseOptions[key as keyof typeof REQUIRED_ENV])
  .map(([, envName]) => envName);

export const firebaseReady = missingFirebaseEnv.length === 0;

export const firebaseConfigError = firebaseReady
  ? null
  : `Firebase is not configured. Set ${missingFirebaseEnv.join(', ')} in .env.local and restart the dev server.`;

export class FirebaseNotConfiguredError extends Error {
  constructor() {
    super(firebaseConfigError ?? 'Firebase is not configured.');
    this.name = 'FirebaseNotConfiguredError';
  }
}

/** Initialised exactly once (HMR-safe via getApps). Undefined when configuration is missing. */
export const firebaseApp: FirebaseApp | undefined = firebaseReady
  ? getApps().length
    ? getApp()
    : initializeApp(firebaseOptions)
  : undefined;
