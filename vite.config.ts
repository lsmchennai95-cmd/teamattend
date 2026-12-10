/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * `vite --mode emulator` (npm run dev:emulator) runs the app against the local Firebase emulators with a
 * demo project. The real `.env` is never read in that mode: envDir points at a folder without env files and
 * the demo values below are the only configuration.
 */
const EMULATOR_ENV = {
  VITE_FIREBASE_API_KEY: 'demo-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-teamattend.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-teamattend',
  VITE_FIREBASE_APP_ID: 'demo-app-id',
  VITE_FIREBASE_USE_EMULATORS: 'true',
};

export default defineConfig(({ mode }) => {
  if (mode === 'emulator') Object.assign(process.env, EMULATOR_ENV);
  return {
    envDir: mode === 'emulator' ? fileURLToPath(new URL('./tests/emulator-env', import.meta.url)) : undefined,
    plugins: [react()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    build: {
      rollupOptions: {
        output: {
          // Keep large, rarely-changing vendor code in separate cacheable chunks.
          manualChunks: {
            firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
            charts: ['recharts'],
            react: ['react', 'react-dom', 'react-router-dom'],
          },
        },
      },
    },
    test: {
      include: ['tests/unit/**/*.test.ts'],
      environment: 'node',
    },
  };
});
