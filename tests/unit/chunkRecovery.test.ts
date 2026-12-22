import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RouteErrorBoundary } from '@/components/feedback/RouteErrorBoundary';
import {
  attemptChunkRecovery,
  CHUNK_RELOAD_GUARD_KEY,
  clearChunkReloadGuard,
  clearChunkReloadGuardIfHealthy,
  isChunkLoadError,
} from '@/services/pwa/chunkRecovery';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('Chunk-load error detection & safe recovery', () => {
  it('detects Chrome, Safari/WKWebView, Firefox, CSS preload, and MIME-type chunk failures only', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://app/assets/Page-old.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading CSS chunk 7 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/Page-old.css'))).toBe(true);
    expect(isChunkLoadError(new Error("Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of 'text/html'."))).toBe(true);

    const named = new Error('boom');
    named.name = 'ChunkLoadError';
    expect(isChunkLoadError(named)).toBe(true);

    // Must NOT match unrelated application runtime errors
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'name')"))).toBe(false);
    expect(isChunkLoadError(new Error('Invalid login credentials'))).toBe(false);
    expect(isChunkLoadError(new Error('Row-level security policy violation'))).toBe(false);
  });

  it('activates a waiting service worker safely on chunk failure without infinite reloads', async () => {
    const storage = makeMemoryStorage();
    const checkUpdate = vi.fn().mockResolvedValue('update-available');
    const activateUpdate = vi.fn().mockResolvedValue('updated');
    const reload = vi.fn();

    const first = await attemptChunkRecovery(
      new TypeError('Importing a module script failed.'),
      {
        isOnline: () => true,
        storage,
        buildSignature: 'build-A',
        now: () => 1_000_000,
        checkUpdate,
        activateUpdate,
        reload,
      },
    );
    expect(first).toEqual({ action: 'activated-sw' });
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    // Second failure for the SAME build must stop (no infinite reload loop!)
    const second = await attemptChunkRecovery(
      new TypeError('Importing a module script failed.'),
      {
        isOnline: () => true,
        storage,
        buildSignature: 'build-A',
        now: () => 1_010_000,
        checkUpdate,
        activateUpdate,
        reload,
      },
    );
    expect(second).toEqual({ action: 'exhausted' });
    expect(activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    // Guard MUST NOT be cleared by the boot timer when an error occurred this boot
    expect(clearChunkReloadGuardIfHealthy(storage)).toBe(false);
    expect(storage.getItem(CHUNK_RELOAD_GUARD_KEY)).not.toBeNull();

    // After explicit reset (e.g. user Retry), recovery works for a new build
    clearChunkReloadGuard(storage);
    const afterNewBuild = await attemptChunkRecovery(
      new TypeError('Failed to fetch dynamically imported module'),
      {
        isOnline: () => true,
        storage,
        buildSignature: 'build-B',
        now: () => 1_020_000,
        checkUpdate: vi.fn().mockResolvedValue('up-to-date'),
        activateUpdate,
        reload,
      },
    );
    expect(afterNewBuild).toEqual({ action: 'reloaded' });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does NOT reload when offline or on unrelated application crashes', async () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();
    const checkUpdate = vi.fn();

    const offlineRes = await attemptChunkRecovery(
      new TypeError('Failed to fetch dynamically imported module'),
      { isOnline: () => false, storage, reload, checkUpdate },
    );
    expect(offlineRes).toEqual({ action: 'offline' });
    expect(reload).not.toHaveBeenCalled();
    expect(checkUpdate).not.toHaveBeenCalled();

    const runtimeRes = await attemptChunkRecovery(
      new TypeError("Cannot read properties of null (reading 'id')"),
      { isOnline: () => true, storage, reload, checkUpdate },
    );
    expect(runtimeRes).toEqual({ action: 'not-chunk-error' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('RouteErrorBoundary distinguishes chunk errors, offline misses, and unrelated runtime crashes', () => {
    vi.stubGlobal('navigator', { onLine: true });
    try {
      const chunkState = RouteErrorBoundary.getDerivedStateFromError(
        new TypeError('Importing a module script failed.'),
      );
      expect(chunkState.kind).toBe('chunk');
      expect(chunkState.recovering).toBe(true);

      const runtimeState = RouteErrorBoundary.getDerivedStateFromError(
        new Error('Unexpected state crash'),
      );
      expect(runtimeState.kind).toBe('runtime');
      expect(runtimeState.recovering).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal('navigator', { onLine: false });
    try {
      const offlineState = RouteErrorBoundary.getDerivedStateFromError(
        new TypeError('Failed to fetch dynamically imported module'),
      );
      expect(offlineState.kind).toBe('offline');
      expect(offlineState.recovering).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('SW MIME-mismatch guard & Cloudflare Pages cache headers', () => {
  it('guards both Workbox precache and un-precached /assets/* routes against HTML SPA fallback poisoning', () => {
    const swSrc = readFileSync(resolve(process.cwd(), 'src/sw.ts'), 'utf8');
    expect(swSrc).toContain('isHtmlMimeMismatch');
    expect(swSrc).toContain('fetchDidSucceed');
    expect(swSrc).toContain("url.pathname.startsWith('/assets/')");
    expect(swSrc).toContain('status: 404');
    expect(swSrc).not.toContain('deleteOldAppCaches');
  });

  it('configures immutable /assets/* caching and no-store revalidation on HTML, SW, and deep SPA routes', () => {
    const headers = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    expect(headers).toMatch(/\/assets\/\*[\s\S]*max-age=31536000,\s*immutable/);
    expect(headers).toMatch(/\/sw\.js[\s\S]*no-cache,\s*no-store,\s*must-revalidate/);
    expect(headers).toMatch(/\/index\.html[\s\S]*no-cache,\s*no-store,\s*must-revalidate/);
    expect(headers).toMatch(/\/employee\/\*[\s\S]*no-cache,\s*no-store,\s*must-revalidate/);
    expect(headers).toMatch(/\/admin\/\*[\s\S]*no-cache,\s*no-store,\s*must-revalidate/);
    expect(headers).toMatch(/\/auth\/\*[\s\S]*no-cache,\s*no-store,\s*must-revalidate/);
    expect(headers).toMatch(/\/workbox-\*\.js[\s\S]*max-age=0,\s*must-revalidate/);
  });

  it('wires vite:preloadError and healthy-only guard cleanup in main.tsx', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/app/main.tsx'), 'utf8');
    expect(mainSrc).toContain("addEventListener('vite:preloadError'");
    expect(mainSrc).toContain('attemptChunkRecovery');
    expect(mainSrc).toContain('clearChunkReloadGuardIfHealthy()');
    expect(mainSrc).not.toContain("removeItem('ta.chunkReloaded')");
  });
});
