import { activateWaitingAndReload, checkForAppUpdate } from './appUpdateStore';

export const CHUNK_RELOAD_GUARD_KEY = 'ta.chunkReloaded';
const CHUNK_RELOAD_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const CHUNK_ERROR_FLAG_KEY = 'ta.chunkErrorThisBoot';

const STATIC_CHUNK_PATTERN = /\.(?:m?js|css)(?:$|[?#])/i;

export interface ChunkReloadGuardRecord {
  build: string;
  ts: number;
  attempts: number;
}

export function getAppBuildSignature(): string {
  try {
    return typeof __APP_BUILD_TIME__ !== 'undefined' && __APP_BUILD_TIME__
      ? __APP_BUILD_TIME__
      : 'local';
  } catch {
    return 'local';
  }
}

/**
 * Detects genuine JS/CSS lazy-module / dynamic-import loading failures across
 * Chromium, Firefox, and Safari/WebKit (WKWebView on iOS).
 * Deliberately excludes unrelated React render errors or API errors.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const errObj = error instanceof Error ? error : null;
  const name = errObj?.name || (typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '');
  const msg = errObj?.message || (typeof error === 'string' ? error : typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : '');

  if (name === 'ChunkLoadError') return true;
  if (/Failed to fetch dynamically imported module/i.test(msg)) return true;
  if (/Importing a module script failed/i.test(msg)) return true;
  if (/error loading dynamically imported module/i.test(msg)) return true;
  if (/Loading (?:CSS )?chunk [^\s]+ failed/i.test(msg)) return true;
  if (/Unable to preload CSS/i.test(msg)) return true;
  if (/is not a valid JavaScript MIME type/i.test(msg)) return true;
  if (/Expected a JavaScript(?:(?:-or-)?Wasm)? module script/i.test(msg)) return true;
  if (/MIME type.*text\/html/i.test(msg) && STATIC_CHUNK_PATTERN.test(msg)) return true;
  return false;
}

function readGuard(storage: Storage | undefined): ChunkReloadGuardRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_GUARD_KEY);
    if (!raw) return null;
    if (raw === '1') {
      return { build: getAppBuildSignature(), ts: Date.now(), attempts: 1 };
    }
    const parsed = JSON.parse(raw) as Partial<ChunkReloadGuardRecord>;
    if (typeof parsed.build === 'string' && typeof parsed.ts === 'number' && typeof parsed.attempts === 'number') {
      return { build: parsed.build, ts: parsed.ts, attempts: parsed.attempts };
    }
  } catch {
    // Ignore malformed storage data
  }
  return null;
}

function writeGuard(storage: Storage | undefined, rec: ChunkReloadGuardRecord): void {
  if (!storage) return;
  try {
    storage.setItem(CHUNK_RELOAD_GUARD_KEY, JSON.stringify(rec));
  } catch {
    // Ignore storage quota/privacy restrictions
  }
}

export function clearChunkReloadGuard(storage?: Storage): void {
  const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  if (!target) return;
  try {
    target.removeItem(CHUNK_RELOAD_GUARD_KEY);
    target.removeItem(CHUNK_ERROR_FLAG_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

/**
 * Clears the reload guard ONLY if no chunk error occurred during this boot.
 * Prevents the old bug where a blind 5-second timer wiped the guard before
 * repeated navigation failures stopped looping.
 */
export function clearChunkReloadGuardIfHealthy(storage?: Storage): boolean {
  const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  if (!target) return false;
  try {
    if (target.getItem(CHUNK_ERROR_FLAG_KEY) === '1') return false;
    target.removeItem(CHUNK_RELOAD_GUARD_KEY);
    return true;
  } catch {
    return false;
  }
}

export function markChunkErrorThisBoot(storage?: Storage): void {
  const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  if (!target) return;
  try {
    target.setItem(CHUNK_ERROR_FLAG_KEY, '1');
  } catch {
    // Ignore storage restrictions
  }
}

export interface ChunkRecoveryDeps {
  isOnline?: () => boolean;
  storage?: Storage;
  buildSignature?: string;
  now?: () => number;
  checkUpdate?: () => Promise<'update-available' | 'up-to-date'>;
  activateUpdate?: () => Promise<'updated' | 'deferred'>;
  reload?: () => void;
}

export type ChunkRecoveryOutcome =
  | { action: 'not-chunk-error' }
  | { action: 'offline' }
  | { action: 'exhausted' }
  | { action: 'activated-sw' }
  | { action: 'reloaded' };

/**
 * Controlled one-shot recovery for genuine chunk/module load failures:
 *  1. Ignores unrelated application errors (never reloads for render crashes).
 *  2. Does NOT reload while offline.
 *  3. Enforces a per-build reload guard (at most 1 automatic reload per 5 min) so
 *     infinite reload loops are impossible.
 *  4. Checks for a waiting/new service worker first and activates it safely without
 *     deleting Cache Storage, preserving auth tokens, localStorage, and IndexedDB.
 */
export async function attemptChunkRecovery(
  error: unknown,
  deps: ChunkRecoveryDeps = {},
): Promise<ChunkRecoveryOutcome> {
  if (!isChunkLoadError(error)) {
    return { action: 'not-chunk-error' };
  }

  const storage = deps.storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  markChunkErrorThisBoot(storage);

  const online = deps.isOnline
    ? deps.isOnline()
    : typeof navigator !== 'undefined'
      ? navigator.onLine !== false
      : true;

  if (!online) {
    return { action: 'offline' };
  }

  const build = deps.buildSignature ?? getAppBuildSignature();
  const now = deps.now ? deps.now() : Date.now();
  const prev = readGuard(storage);

  if (prev && prev.build === build && prev.attempts >= 1 && now - prev.ts < CHUNK_RELOAD_WINDOW_MS) {
    return { action: 'exhausted' };
  }

  writeGuard(storage, {
    build,
    ts: now,
    attempts: prev && prev.build === build && now - prev.ts < CHUNK_RELOAD_WINDOW_MS ? prev.attempts + 1 : 1,
  });

  const checkUpdate = deps.checkUpdate ?? (() => checkForAppUpdate({ silent: true, minCheckMs: 0 }));
  const activateUpdate = deps.activateUpdate ?? (() => activateWaitingAndReload());
  const reload = deps.reload ?? (() => {
    if (typeof window !== 'undefined') window.location.reload();
  });

  try {
    const updateResult = await checkUpdate();
    if (updateResult === 'update-available') {
      const actResult = await activateUpdate();
      if (actResult === 'updated') {
        return { action: 'activated-sw' };
      }
      return { action: 'offline' };
    }
  } catch {
    // Fall through to one controlled reload if SW check fails while online
  }

  reload();
  return { action: 'reloaded' };
}
