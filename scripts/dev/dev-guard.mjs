export const LIVE_PROJECT_ID = 'teamattend-d5487';

/**
 * Prevents starting the Vite dev server against the live Firebase project (`teamattend-d5487`)
 * unless the developer explicitly opts in with `ALLOW_LIVE_DEV=true` (or `VITE_ALLOW_LIVE_DEV=true`).
 */
export function assertSafeDevTarget({ mode, command, env }) {
  if (command !== 'serve' || mode === 'emulator' || mode === 'test' || env.VITEST === 'true') return;
  if (env.VITE_FIREBASE_USE_EMULATORS === 'true') return;

  const projectId = (env.VITE_FIREBASE_PROJECT_ID ?? '').trim();
  if (!projectId || projectId.startsWith('demo-')) return;

  const optIn = env.ALLOW_LIVE_DEV === 'true' || env.VITE_ALLOW_LIVE_DEV === 'true';
  if (!optIn) {
    throw new Error(
      `Refusing to start Vite dev server against live Firebase project "${projectId}". ` +
        `Run "npm run dev" or "npm run dev:emulator" to use the local emulators, ` +
        `or set ALLOW_LIVE_DEV=true (PowerShell: $env:ALLOW_LIVE_DEV='true') to opt in explicitly.`,
    );
  }
}
