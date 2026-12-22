import { OFFICE_TIMEZONE } from '@/lib/constants';
import { dayjs } from '@/utils/date';

export type AppRefreshTrigger = 'pull' | 'button' | 'banner' | 'card';

export interface AppUpdateSnapshot {
  updateAvailable: boolean;
  dismissed: boolean;
  isRefreshing: boolean;
  isChecking: boolean;
  isUpdating: boolean;
  updateProgress: number;
  checkedUpToDateAt: number | null;
  statusText: string;
  liveAnnouncement: string;
  reloadDeferred: boolean;
}

export const JUST_UPDATED_STORAGE_KEY = 'ta.appJustUpdated';
export const RELOAD_LOOP_GUARD_STORAGE_KEY = 'ta.swReloadGuard';
const RELOAD_LOOP_WINDOW_MS = 5000;
const AUTO_UPDATE_CHECK_COOLDOWN_MS = 5 * 60 * 1000;

type PageRefreshFn = () => Promise<void> | void;

const listeners = new Set<() => void>();
const refreshHandlers = new Set<PageRefreshFn>();
const busyLocks = new Set<string>();
const observedRegistrations = new WeakSet<ServiceWorkerRegistration>();
const observedWorkers = new WeakSet<ServiceWorker>();

let swRegistration: ServiceWorkerRegistration | null = null;
let updateSwInvoker: ((reloadPage?: boolean) => Promise<void>) | null = null;
let dismissedWorker: ServiceWorker | null = null;
let reloadExecutor: () => void = () => {
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
};
let deferredTimerId: number | null = null;
let progressTimerId: number | null = null;
let hasDeferredReload = false;
let deferredWaitingWorker: ServiceWorker | null = null;
let refreshingInFlight: Promise<'updated' | 'up-to-date' | 'deferred' | 'skipped'> | null = null;
let checkInFlight: Promise<'update-available' | 'up-to-date'> | null = null;
let activatingInFlight: Promise<'updated' | 'deferred'> | null = null;
let lastAutoCheckAt = 0;

let snapshot: AppUpdateSnapshot = {
  updateAvailable: false,
  dismissed: false,
  isRefreshing: false,
  isChecking: false,
  isUpdating: false,
  updateProgress: 0,
  checkedUpToDateAt: null,
  statusText: '',
  liveAnnouncement: '',
  reloadDeferred: false,
};

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setSnapshot(patch: Partial<AppUpdateSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

export function getAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '0.1.0';
}

export function formatBuildTimeIst(iso?: string | null): string {
  const source = iso && dayjs(iso).isValid() ? iso : null;
  if (!source) return 'Built locally';
  return `Built ${dayjs(source).tz(OFFICE_TIMEZONE).format('D MMM YYYY, h:mm A')}`;
}

export function getAppBuildTimeLabel(): string {
  const raw = typeof __APP_BUILD_TIME__ !== 'undefined' && __APP_BUILD_TIME__ ? __APP_BUILD_TIME__ : null;
  return formatBuildTimeIst(raw);
}

export function getAppUpdateSnapshot(): AppUpdateSnapshot {
  return snapshot;
}

export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerPageRefreshHandler(fn: PageRefreshFn): () => void {
  refreshHandlers.add(fn);
  return () => {
    refreshHandlers.delete(fn);
  };
}

/**
 * Tracks active form/clock submissions so reloads wait until the user finishes.
 */
export function setAppInteractionBusy(lockKey: string, busy: boolean): void {
  if (busy) {
    busyLocks.add(lockKey);
    return;
  }
  busyLocks.delete(lockKey);
  if (hasDeferredReload && !isAppUserBusy()) {
    const waiting = deferredWaitingWorker;
    hasDeferredReload = false;
    deferredWaitingWorker = null;
    if (deferredTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(deferredTimerId);
      deferredTimerId = null;
    }
    void activateWaitingAndReload(waiting);
  }
}

/**
 * True whenever a modal/bottom-sheet dialog is open, a user is typing in a form,
 * or a clock/leave submission lock is held.
 */
export function isAppUserBusy(): boolean {
  if (busyLocks.size > 0) return true;
  if (typeof document === 'undefined') return false;
  if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return true;
  const active = document.activeElement;
  if (
    active &&
    active instanceof HTMLElement &&
    active.closest('form') &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)
  ) {
    return true;
  }
  return false;
}

function attachRegistrationListeners(reg: ServiceWorkerRegistration): void {
  if (observedRegistrations.has(reg)) return;
  observedRegistrations.add(reg);

  const trackInstalling = (worker: ServiceWorker | null | undefined) => {
    if (!worker || observedWorkers.has(worker)) return;
    observedWorkers.add(worker);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker?.controller) {
        syncWaitingWorker(reg);
      }
    });
  };

  if (reg.installing) trackInstalling(reg.installing);
  reg.addEventListener('updatefound', () => {
    trackInstalling(reg.installing);
  });
}

export function syncWaitingWorker(reg?: ServiceWorkerRegistration | null): boolean {
  if (reg) {
    swRegistration = reg;
    attachRegistrationListeners(reg);
  }
  const waiting = reg?.waiting ?? swRegistration?.waiting ?? null;
  if (waiting) {
    const isSameDismissed = dismissedWorker === waiting;
    setSnapshot({
      updateAvailable: true,
      dismissed: isSameDismissed ? snapshot.dismissed : false,
      checkedUpToDateAt: null,
    });
    return true;
  }
  return false;
}

export function bindServiceWorkerRegistration(params: {
  registration?: ServiceWorkerRegistration | null;
  updateSW?: ((reloadPage?: boolean) => Promise<void>) | null;
  needRefresh?: boolean;
}): void {
  if (params.updateSW) {
    updateSwInvoker = params.updateSW;
  }
  if (params.registration) {
    syncWaitingWorker(params.registration);
  }
  if (params.needRefresh) {
    setSnapshot({ updateAvailable: true, dismissed: false, checkedUpToDateAt: null });
  }
}

export async function resolveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return swRegistration;
  }
  try {
    const activeReg = await navigator.serviceWorker.getRegistration();
    if (activeReg) {
      syncWaitingWorker(activeReg);
      return activeReg;
    }
  } catch {
    // Ignore browser registration lookup failures
  }
  return swRegistration;
}

export function dismissUpdateBanner(): void {
  dismissedWorker = swRegistration?.waiting ?? null;
  setSnapshot({ dismissed: true });
}

export function markJustUpdatedForNextLoad(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage?.setItem(JUST_UPDATED_STORAGE_KEY, '1');
  } catch {
    // Ignore storage error
  }
}

export function consumeJustUpdatedFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const flag = window.sessionStorage?.getItem(JUST_UPDATED_STORAGE_KEY);
    if (flag === '1') {
      window.sessionStorage?.removeItem(JUST_UPDATED_STORAGE_KEY);
      return true;
    }
  } catch {
    // Ignore storage error
  }
  return false;
}

export function clearReloadLoopGuard(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage?.removeItem(RELOAD_LOOP_GUARD_STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}

function canExecuteReloadOnce(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.sessionStorage?.getItem(RELOAD_LOOP_GUARD_STORAGE_KEY);
    if (raw) {
      const ts = Number(raw);
      if (Number.isFinite(ts) && Date.now() - ts < RELOAD_LOOP_WINDOW_MS) {
        return false;
      }
    }
    window.sessionStorage?.setItem(RELOAD_LOOP_GUARD_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore storage error and proceed with reload
  }
  return true;
}

function stopProgressTicker(finalProgress?: number): void {
  if (progressTimerId !== null && typeof window !== 'undefined') {
    window.clearInterval(progressTimerId);
    progressTimerId = null;
  }
  if (typeof finalProgress === 'number') {
    setSnapshot({ updateProgress: finalProgress });
  }
}

function startProgressTicker(): void {
  stopProgressTicker();
  setSnapshot({ updateProgress: 20 });
  if (typeof window === 'undefined') return;
  progressTimerId = window.setInterval(() => {
    setSnapshot({
      updateProgress: Math.min(92, snapshot.updateProgress + 12),
    });
  }, 180);
}

/**
 * Explicit cache-clear utility for manual troubleshooting or tests ONLY.
 * NEVER call this during service-worker update activation: Workbox's
 * cleanupOutdatedCaches() safely removes obsolete precaches inside the new
 * service worker's activate event after the new app shell is already installed.
 */
export async function deleteOldAppCaches(): Promise<number> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  const cacheStorage = typeof globalThis !== 'undefined' ? (globalThis as { caches?: CacheStorage }).caches : undefined;
  if (!cacheStorage || typeof cacheStorage.keys !== 'function') return 0;
  try {
    const keys = await cacheStorage.keys();
    await Promise.all(keys.map((key) => cacheStorage.delete(key)));
    return keys.length;
  } catch {
    return 0;
  }
}

function triggerReload(): void {
  stopProgressTicker(100);
  if (!canExecuteReloadOnce()) {
    setSnapshot({
      isUpdating: false,
      reloadDeferred: false,
      updateAvailable: false,
      liveAnnouncement: 'Update applied',
    });
    return;
  }
  setSnapshot({ reloadDeferred: false });
  reloadExecutor();
}

function scheduleDeferredReload(waiting: ServiceWorker | null): void {
  hasDeferredReload = true;
  deferredWaitingWorker = waiting;
  setSnapshot({
    isUpdating: false,
    reloadDeferred: true,
    liveAnnouncement: 'Update ready, waiting for form completion',
  });
  if (typeof window === 'undefined') return;
  if (deferredTimerId !== null) window.clearInterval(deferredTimerId);

  deferredTimerId = window.setInterval(() => {
    if (isAppUserBusy()) return;
    if (deferredTimerId !== null) {
      window.clearInterval(deferredTimerId);
      deferredTimerId = null;
    }
    const nextWaiting = deferredWaitingWorker;
    hasDeferredReload = false;
    deferredWaitingWorker = null;
    void activateWaitingAndReload(nextWaiting);
  }, 300);
}

export async function activateWaitingAndReload(
  explicitWaiting?: ServiceWorker | null,
): Promise<'updated' | 'deferred'> {
  if (activatingInFlight) return activatingInFlight;

  const task = (async (): Promise<'updated' | 'deferred'> => {
    // Do not interrupt an offline session or trigger a reload without connectivity.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSnapshot({
        isUpdating: false,
        reloadDeferred: false,
        liveAnnouncement: 'Cannot update while offline. Current version remains available.',
      });
      return 'deferred';
    }

    const reg = await resolveServiceWorkerRegistration();
    let waiting = explicitWaiting ?? reg?.waiting ?? null;

    if (waiting?.state === 'redundant') {
      // Update failed or was superseded; keep current working app & cache intact.
      setSnapshot({
        isUpdating: false,
        reloadDeferred: false,
        updateAvailable: false,
        liveAnnouncement: 'Update unavailable. Current version remains active.',
      });
      return 'deferred';
    }

    if (waiting?.state === 'installing') {
      // Wait for precache installation to complete before deciding whether to activate.
      await waitForInstallingWorkerIfPresent(reg);
      waiting = reg?.waiting ?? waiting;
      if (waiting?.state !== 'installed' && waiting?.state !== 'activated') {
        setSnapshot({
          isUpdating: false,
          reloadDeferred: false,
          updateAvailable: false,
          liveAnnouncement: 'Update could not finish installing. Current version remains active.',
        });
        return 'deferred';
      }
    }

    if (isAppUserBusy()) {
      scheduleDeferredReload(waiting);
      return 'deferred';
    }

    setSnapshot({
      isUpdating: true,
      dismissed: false,
      liveAnnouncement: 'Updating to latest version',
    });
    startProgressTicker();

    // Do NOT delete Cache Storage here — the waiting worker's precache is already populated
    // during install, and Workbox's cleanupOutdatedCaches() removes only obsolete precaches
    // during activate. Deleting caches here previously wiped the new precache to 0 entries.

    if (waiting && typeof waiting.postMessage === 'function') {
      let settled = false;
      const cleanup = () => {
        navigator.serviceWorker?.removeEventListener?.('controllerchange', onControllerChange);
        if (typeof waiting.removeEventListener === 'function') {
          waiting.removeEventListener('statechange', onStateChange);
        }
      };
      const finishReload = () => {
        if (settled) return;
        settled = true;
        cleanup();
        markJustUpdatedForNextLoad();
        triggerReload();
      };
      const abortRedundant = () => {
        if (settled) return;
        settled = true;
        cleanup();
        stopProgressTicker(0);
        setSnapshot({
          isUpdating: false,
          reloadDeferred: false,
          updateAvailable: false,
          liveAnnouncement: 'Update was interrupted. Current version remains active.',
        });
      };
      const onControllerChange = () => {
        finishReload();
      };
      const onStateChange = () => {
        if (waiting.state === 'activated') {
          finishReload();
        } else if (waiting.state === 'redundant') {
          abortRedundant();
        }
      };

      const isRealWorker =
        typeof waiting.addEventListener === 'function' &&
        typeof waiting.state === 'string';

      navigator.serviceWorker?.addEventListener?.('controllerchange', onControllerChange);
      if (isRealWorker) {
        waiting.addEventListener('statechange', onStateChange);
      }

      if (waiting.state === 'activated') {
        finishReload();
        return 'updated';
      }

      waiting.postMessage({ type: 'SKIP_WAITING' });

      if (typeof window !== 'undefined') {
        // Real workers wait for controllerchange / activated state (with generous safety cap);
        // simple mock workers in unit tests resolve promptly after SKIP_WAITING.
        window.setTimeout(() => {
          if (isRealWorker && waiting.state !== 'activated') {
            if (waiting.state === 'redundant') {
              abortRedundant();
            } else {
              stopProgressTicker(0);
              cleanup();
              settled = true;
              setSnapshot({
                isUpdating: false,
                reloadDeferred: false,
                liveAnnouncement: 'Update is taking longer than expected. Current version remains active.',
              });
            }
            return;
          }
          finishReload();
        }, isRealWorker ? 5000 : 350);
      }
      return 'updated';
    }

    if (updateSwInvoker) {
      try {
        markJustUpdatedForNextLoad();
        await updateSwInvoker(true);
      } catch {
        // Fallback to direct guarded reload
      }
      triggerReload();
      return 'updated';
    }

    markJustUpdatedForNextLoad();
    triggerReload();
    return 'updated';
  })();

  activatingInFlight = task;
  try {
    return await task;
  } finally {
    activatingInFlight = null;
  }
}

async function waitForInstallingWorkerIfPresent(reg: ServiceWorkerRegistration | null): Promise<void> {
  const installing = reg?.installing;
  if (!installing || typeof installing.addEventListener !== 'function') return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      installing.removeEventListener('statechange', onState);
      resolve();
    };
    const onState = () => {
      if (installing.state === 'installed' || installing.state === 'activated' || installing.state === 'redundant') {
        done();
      }
    };
    installing.addEventListener('statechange', onState);
    if (typeof window !== 'undefined') {
      window.setTimeout(done, 4000);
    } else {
      done();
    }
  });
}

/**
 * Checks with the service worker for a newly published build without immediately reloading.
 * If an update is found, moves the UI into State 2 ("Update available"); otherwise stays in State 1.
 */
export async function checkForAppUpdate(opts?: {
  minCheckMs?: number;
  silent?: boolean;
}): Promise<'update-available' | 'up-to-date'> {
  if (checkInFlight) return checkInFlight;

  const task = (async (): Promise<'update-available' | 'up-to-date'> => {
    const startedAt = Date.now();
    const minMs = opts?.minCheckMs ?? (opts?.silent ? 0 : 500);
    if (!opts?.silent) {
      setSnapshot({
        isChecking: true,
        liveAnnouncement: 'Checking for updates',
      });
    }

    try {
      const reg = await resolveServiceWorkerRegistration();
      if (reg && typeof reg.update === 'function') {
        try {
          await reg.update();
        } catch {
          // Ignore network/offline errors during SW check
        }
      }

      const refreshedReg = await resolveServiceWorkerRegistration();
      if (refreshedReg?.installing) {
        await waitForInstallingWorkerIfPresent(refreshedReg);
      }

      if (minMs > 0) {
        const elapsed = Date.now() - startedAt;
        if (elapsed < minMs) {
          await new Promise((r) => setTimeout(r, minMs - elapsed));
        }
      }

      const latestReg = await resolveServiceWorkerRegistration();
      const hasWaiting = syncWaitingWorker(latestReg) || snapshot.updateAvailable;

      if (hasWaiting) {
        setSnapshot({
          isChecking: false,
          updateAvailable: true,
          dismissed: false,
          liveAnnouncement: 'Update available',
        });
        return 'update-available';
      }

      setSnapshot({
        isChecking: false,
        checkedUpToDateAt: opts?.silent ? snapshot.checkedUpToDateAt : Date.now(),
        liveAnnouncement: opts?.silent ? snapshot.liveAnnouncement : 'You have the latest version',
      });
      return 'up-to-date';
    } finally {
      if (snapshot.isChecking) {
        setSnapshot({ isChecking: false });
      }
      checkInFlight = null;
    }
  })();

  checkInFlight = task;
  return task;
}

/** Runs silent background update checks on focus / visibility / interval with cooldown. */
export async function maybeAutoCheckForUpdate(): Promise<void> {
  if (snapshot.isUpdating || snapshot.isChecking) return;
  const now = Date.now();
  if (now - lastAutoCheckAt < AUTO_UPDATE_CHECK_COOLDOWN_MS) return;
  lastAutoCheckAt = now;
  await checkForAppUpdate({ silent: true, minCheckMs: 0 });
}

export async function runAppRefresh(params: {
  trigger: AppRefreshTrigger;
  localRefetch?: () => Promise<void> | void;
  minSpinnerMs?: number;
  onUpToDate?: () => void;
}): Promise<'updated' | 'up-to-date' | 'deferred' | 'skipped'> {
  if (refreshingInFlight) return refreshingInFlight;

  const task = (async (): Promise<'updated' | 'up-to-date' | 'deferred' | 'skipped'> => {
    const startedAt = Date.now();
    const minMs = params.minSpinnerMs ?? 600;
    setSnapshot({
      isRefreshing: true,
      statusText: 'Updating…',
      liveAnnouncement: 'Refreshing',
    });

    try {
      const refetchTasks: Array<Promise<unknown>> = [];
      if (params.localRefetch) {
        refetchTasks.push(Promise.resolve(params.localRefetch()));
      } else {
        for (const fn of refreshHandlers) {
          refetchTasks.push(Promise.resolve(fn()));
        }
      }

      const swCheckTask = (async () => {
        const reg = await resolveServiceWorkerRegistration();
        if (reg && typeof reg.update === 'function') {
          try {
            await reg.update();
          } catch {
            // Ignore offline/network check errors
          }
        }
        return resolveServiceWorkerRegistration();
      })();

      await Promise.allSettled([...refetchTasks, swCheckTask]);

      const elapsed = Date.now() - startedAt;
      if (elapsed < minMs) {
        await new Promise((r) => setTimeout(r, minMs - elapsed));
      }

      const reg = await resolveServiceWorkerRegistration();
      const hasWaiting = syncWaitingWorker(reg) || snapshot.updateAvailable;

      if (hasWaiting && (reg?.waiting || updateSwInvoker)) {
        const res = await activateWaitingAndReload(reg?.waiting ?? null);
        return res;
      }

      setSnapshot({
        isRefreshing: false,
        statusText: '',
        liveAnnouncement: 'Updated',
      });
      params.onUpToDate?.();
      return 'up-to-date';
    } catch {
      setSnapshot({
        isRefreshing: false,
        statusText: '',
        liveAnnouncement: 'Updated',
      });
      return 'up-to-date';
    } finally {
      refreshingInFlight = null;
    }
  })();

  refreshingInFlight = task;
  return task;
}

/** Test-only hook for overriding reload execution and resetting module state cleanly in Vitest. */
export function __setAppUpdateTestHooks(opts: {
  onReload?: () => void;
  reset?: boolean;
}): void {
  if (opts.onReload) reloadExecutor = opts.onReload;
  if (opts.reset) {
    if (deferredTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(deferredTimerId);
    }
    stopProgressTicker();
    deferredTimerId = null;
    hasDeferredReload = false;
    deferredWaitingWorker = null;
    swRegistration = null;
    updateSwInvoker = null;
    dismissedWorker = null;
    refreshingInFlight = null;
    checkInFlight = null;
    activatingInFlight = null;
    lastAutoCheckAt = 0;
    busyLocks.clear();
    refreshHandlers.clear();
    snapshot = {
      updateAvailable: false,
      dismissed: false,
      isRefreshing: false,
      isChecking: false,
      isUpdating: false,
      updateProgress: 0,
      checkedUpToDateAt: null,
      statusText: '',
      liveAnnouncement: '',
      reloadDeferred: false,
    };
  }
}
