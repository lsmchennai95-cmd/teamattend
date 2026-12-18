export type AppRefreshTrigger = 'pull' | 'button' | 'banner';

export interface AppUpdateSnapshot {
  updateAvailable: boolean;
  dismissed: boolean;
  isRefreshing: boolean;
  statusText: string;
  liveAnnouncement: string;
  reloadDeferred: boolean;
}

export const JUST_UPDATED_STORAGE_KEY = 'ta.appJustUpdated';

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
let hasDeferredReload = false;
let deferredWaitingWorker: ServiceWorker | null = null;
let refreshingInFlight: Promise<'updated' | 'up-to-date' | 'deferred' | 'skipped'> | null = null;

let snapshot: AppUpdateSnapshot = {
  updateAvailable: false,
  dismissed: false,
  isRefreshing: false,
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
    setSnapshot({ updateAvailable: true, dismissed: false });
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

function triggerReload(): void {
  setSnapshot({ reloadDeferred: false });
  reloadExecutor();
}

function scheduleDeferredReload(waiting: ServiceWorker | null): void {
  hasDeferredReload = true;
  deferredWaitingWorker = waiting;
  setSnapshot({ reloadDeferred: true, liveAnnouncement: 'Update ready, waiting for form completion' });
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

export async function activateWaitingAndReload(explicitWaiting?: ServiceWorker | null): Promise<'updated' | 'deferred'> {
  const reg = await resolveServiceWorkerRegistration();
  const waiting = explicitWaiting ?? reg?.waiting ?? null;

  if (isAppUserBusy()) {
    scheduleDeferredReload(waiting);
    return 'deferred';
  }

  markJustUpdatedForNextLoad();

  if (waiting && typeof waiting.postMessage === 'function') {
    let reloaded = false;
    const onControllerChange = () => {
      if (reloaded) return;
      reloaded = true;
      navigator.serviceWorker?.removeEventListener?.('controllerchange', onControllerChange);
      triggerReload();
    };
    navigator.serviceWorker?.addEventListener?.('controllerchange', onControllerChange);
    waiting.postMessage({ type: 'SKIP_WAITING' });

    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (reloaded) return;
        reloaded = true;
        navigator.serviceWorker?.removeEventListener?.('controllerchange', onControllerChange);
        triggerReload();
      }, 300);
    }
    return 'updated';
  }

  if (updateSwInvoker) {
    await updateSwInvoker(true);
    return 'updated';
  }

  triggerReload();
  return 'updated';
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
    deferredTimerId = null;
    hasDeferredReload = false;
    deferredWaitingWorker = null;
    swRegistration = null;
    updateSwInvoker = null;
    dismissedWorker = null;
    refreshingInFlight = null;
    busyLocks.clear();
    refreshHandlers.clear();
    snapshot = {
      updateAvailable: false,
      dismissed: false,
      isRefreshing: false,
      statusText: '',
      liveAnnouncement: '',
      reloadDeferred: false,
    };
  }
}
