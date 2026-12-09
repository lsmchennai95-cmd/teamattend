import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Emulator-backed tests (Firestore rules + admin bootstrap/login flow).
 * Run with `npm run test:emulator`, which starts the Auth and Firestore emulators.
 * envDir points away from the repo root so the live `.env` is NEVER loaded; the app code
 * is configured for the demo project and the emulators via `test.env` instead.
 */
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  envDir: fileURLToPath(new URL('./tests/emulator-env', import.meta.url)),
  test: {
    include: ['tests/security/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      VITE_FIREBASE_API_KEY: 'demo-api-key',
      VITE_FIREBASE_AUTH_DOMAIN: 'demo-teamattend.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'demo-teamattend',
      VITE_FIREBASE_APP_ID: 'demo-app-id',
      VITE_FIREBASE_USE_EMULATORS: 'true',
    },
  },
});
