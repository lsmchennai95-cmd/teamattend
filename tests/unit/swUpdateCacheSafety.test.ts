import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __setAppUpdateTestHooks,
  activateWaitingAndReload,
  bindServiceWorkerRegistration,
  clearReloadLoopGuard,
  getAppUpdateSnapshot,
} from '@/services/pwa/appUpdateStore';

/** Creates a realistic browser ServiceWorker fake with state transitions & event listeners. */
function makeRealWorker(initialState: ServiceWorkerState) {
  const listeners = new Map<string, Set<() => void>>();
  let currentState: ServiceWorkerState = initialState;
  const worker = {
    get state() {
      return currentState;
    },
    postMessage: vi.fn(),
    addEventListener: vi.fn((type: string, cb: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb);
    }),
    transitionTo(next: ServiceWorkerState) {
      currentState = next;
      for (const cb of [...(listeners.get('statechange') ?? [])]) cb();
    },
  };
  return worker;
}

describe('Service Worker update-button cache preservation & lifecycle safety', () => {
  const swListeners = new Map<string, Set<() => void>>();
  const storageMap = new Map<string, string>();
  const cacheStore = new Map<string, Map<string, string>>();
  let deletedCaches: string[] = [];
  let reloadCalls = 0;

  beforeEach(() => {
    swListeners.clear();
    storageMap.clear();
    cacheStore.clear();
    deletedCaches = [];
    reloadCalls = 0;

    // Seed auth session + user settings in localStorage
    storageMap.set('sb-teamattend-auth-token', '{"access_token":"keep-me"}');
    storageMap.set('ta.theme', 'purple');

    // Seed existing populated Workbox precache (simulating v1 + newly installed v2 shell)
    cacheStore.set(
      'workbox-precache-v2-https://teamattend.example/',
      new Map([
        ['https://teamattend.example/index.html', '<html>v2</html>'],
        ['https://teamattend.example/offline.html', '<html>offline</html>'],
        ['https://teamattend.example/assets/index.js', 'console.log("v2")'],
      ]),
    );

    vi.stubGlobal('caches', {
      keys: vi.fn(async () => [...cacheStore.keys()]),
      delete: vi.fn(async (name: string) => {
        deletedCaches.push(name);
        return cacheStore.delete(name);
      }),
    });

    vi.stubGlobal('navigator', {
      onLine: true,
      serviceWorker: {
        controller: {},
        getRegistration: vi.fn(async () => null),
        addEventListener: vi.fn((type: string, cb: () => void) => {
          if (!swListeners.has(type)) swListeners.set(type, new Set());
          swListeners.get(type)!.add(cb);
        }),
        removeEventListener: vi.fn((type: string, cb: () => void) => {
          swListeners.get(type)?.delete(cb);
        }),
      },
    });

    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      location: { reload: vi.fn() },
      sessionStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
    });

    __setAppUpdateTestHooks({
      reset: true,
      onReload: () => {
        reloadCalls += 1;
      },
    });
    clearReloadLoopGuard();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves populated Workbox precache and waits for real activation on Update button click', async () => {
    const waiting = makeRealWorker('installed');
    const reg = {
      waiting: waiting as unknown as ServiceWorker,
      installing: null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;

    bindServiceWorkerRegistration({ registration: reg });
    const result = await activateWaitingAndReload(waiting as unknown as ServiceWorker);
    expect(result).toBe('updated');
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

    // Crucial regression assertion: clicking Update MUST NOT delete the Workbox precache!
    expect(deletedCaches).toEqual([]);
    expect(cacheStore.get('workbox-precache-v2-https://teamattend.example/')?.size).toBe(3);

    // Must NOT reload prematurely before worker activates / controller changes
    await new Promise((r) => setTimeout(r, 420));
    expect(reloadCalls).toBe(0);

    // Once new SW actually activates & takes control, reload fires exactly once
    waiting.transitionTo('activated');
    for (const cb of [...(swListeners.get('controllerchange') ?? [])]) cb();
    expect(reloadCalls).toBe(1);

    // Auth tokens and user settings untouched
    expect(storageMap.get('sb-teamattend-auth-token')).toBe('{"access_token":"keep-me"}');
    expect(storageMap.get('ta.theme')).toBe('purple');
  });

  it('defers safely without deleting caches or reloading when user clicks Update while offline', async () => {
    vi.stubGlobal('navigator', {
      onLine: false,
      serviceWorker: {
        controller: {},
        getRegistration: vi.fn(async () => null),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const waiting = makeRealWorker('installed');
    const result = await activateWaitingAndReload(waiting as unknown as ServiceWorker);
    expect(result).toBe('deferred');
    expect(waiting.postMessage).not.toHaveBeenCalled();
    expect(deletedCaches).toEqual([]);
    expect(reloadCalls).toBe(0);
    expect(cacheStore.get('workbox-precache-v2-https://teamattend.example/')?.size).toBe(3);
  });

  it('aborts cleanly without reload or cache loss if waiting worker becomes redundant (failed install)', async () => {
    const waiting = makeRealWorker('installed');
    const result = await activateWaitingAndReload(waiting as unknown as ServiceWorker);
    expect(result).toBe('updated');

    waiting.transitionTo('redundant');
    expect(reloadCalls).toBe(0);
    expect(deletedCaches).toEqual([]);
    expect(getAppUpdateSnapshot().isUpdating).toBe(false);
    expect(getAppUpdateSnapshot().updateAvailable).toBe(false);
    expect(cacheStore.get('workbox-precache-v2-https://teamattend.example/')?.size).toBe(3);
  });

  it('handles an already-redundant waiting worker without triggering SKIP_WAITING or reload', async () => {
    const redundant = makeRealWorker('redundant');
    const result = await activateWaitingAndReload(redundant as unknown as ServiceWorker);
    expect(result).toBe('deferred');
    expect(redundant.postMessage).not.toHaveBeenCalled();
    expect(deletedCaches).toEqual([]);
    expect(reloadCalls).toBe(0);
  });

  it('supports sequential updates without deleting precache or breaking auth state', async () => {
    const w2 = makeRealWorker('installed');
    await activateWaitingAndReload(w2 as unknown as ServiceWorker);
    w2.transitionTo('activated');
    expect(reloadCalls).toBe(1);
    expect(deletedCaches).toEqual([]);

    // Next update cycle after reload guard resets
    clearReloadLoopGuard();
    const w3 = makeRealWorker('installed');
    await activateWaitingAndReload(w3 as unknown as ServiceWorker);
    w3.transitionTo('activated');
    expect(reloadCalls).toBe(2);
    expect(deletedCaches).toEqual([]);
    expect(cacheStore.get('workbox-precache-v2-https://teamattend.example/')?.size).toBe(3);
    expect(storageMap.get('sb-teamattend-auth-token')).toBe('{"access_token":"keep-me"}');
  });
});
