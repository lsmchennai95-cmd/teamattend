import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppUpdateCardView } from '@/components/pwa/AppUpdateCard';
import {
  __setAppUpdateTestHooks,
  activateWaitingAndReload,
  bindServiceWorkerRegistration,
  checkForAppUpdate,
  clearReloadLoopGuard,
  deleteOldAppCaches,
  dismissUpdateBanner,
  formatBuildTimeIst,
  getAppUpdateSnapshot,
  RELOAD_LOOP_GUARD_STORAGE_KEY,
  runAppRefresh,
  setAppInteractionBusy,
} from '@/services/pwa/appUpdateStore';

describe('Mobile Manual Refresh, Service Worker Update & Accessibility', () => {
  beforeEach(() => {
    __setAppUpdateTestHooks({ reset: true, onReload: vi.fn() });
  });

  it('runs page refetch + SW update check, holds spinner at least 600ms, and calls onUpToDate when no SW is waiting', async () => {
    const refetchSpy = vi.fn().mockResolvedValue(undefined);
    const upToDateSpy = vi.fn();

    const updateSpy = vi.fn().mockResolvedValue(undefined);
    bindServiceWorkerRegistration({
      registration: {
        waiting: null,
        installing: null,
        update: updateSpy,
        addEventListener: vi.fn(),
      } as unknown as ServiceWorkerRegistration,
    });

    const t0 = Date.now();
    const res = await runAppRefresh({
      trigger: 'pull',
      localRefetch: refetchSpy,
      minSpinnerMs: 600,
      onUpToDate: upToDateSpy,
    });
    const elapsed = Date.now() - t0;

    expect(res).toBe('up-to-date');
    expect(refetchSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeGreaterThanOrEqual(570);
    expect(upToDateSpy).toHaveBeenCalledTimes(1);
    expect(getAppUpdateSnapshot()).toMatchObject({
      isRefreshing: false,
      liveAnnouncement: 'Updated',
    });
  });

  it('shows Update banner for a waiting SW, posts SKIP_WAITING, reloads when idle, and supports dismiss', async () => {
    const postMessageSpy = vi.fn();
    const reloadSpy = vi.fn();
    __setAppUpdateTestHooks({ onReload: reloadSpy });

    const waitingWorker = {
      postMessage: postMessageSpy,
      state: 'installed',
    } as unknown as ServiceWorker;

    bindServiceWorkerRegistration({
      registration: {
        waiting: waitingWorker,
        installing: null,
        update: vi.fn(),
        addEventListener: vi.fn(),
      } as unknown as ServiceWorkerRegistration,
    });

    expect(getAppUpdateSnapshot().updateAvailable).toBe(true);
    expect(getAppUpdateSnapshot().dismissed).toBe(false);

    dismissUpdateBanner();
    expect(getAppUpdateSnapshot().dismissed).toBe(true);

    // Triggering activation posts SKIP_WAITING and schedules reload when idle
    const outcome = await activateWaitingAndReload(waitingWorker);
    expect(outcome).toBe('updated');
    expect(postMessageSpy).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('defers SW activation reload while clock/leave interaction lock is active and resumes once idle', async () => {
    const postMessageSpy = vi.fn();
    const reloadSpy = vi.fn();
    __setAppUpdateTestHooks({ onReload: reloadSpy });

    const waitingWorker = {
      postMessage: postMessageSpy,
      state: 'installed',
    } as unknown as ServiceWorker;

    setAppInteractionBusy('clock', true);
    const outcome = await activateWaitingAndReload(waitingWorker);
    expect(outcome).toBe('deferred');
    expect(postMessageSpy).not.toHaveBeenCalled();
    expect(getAppUpdateSnapshot().reloadDeferred).toBe(true);

    // Releasing the interaction lock triggers the deferred SKIP_WAITING + reload
    setAppInteractionBusy('clock', false);
    await new Promise((r) => setTimeout(r, 20));
    expect(postMessageSpy).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('wires PullToRefresh, Profile/More 44x44 Refresh button, UpdateAvailableBanner, overscroll containment, and reduced motion', () => {
    const ptr = readFileSync(path.resolve('src/components/mobile/PullToRefresh.tsx'), 'utf8');
    const banner = readFileSync(path.resolve('src/components/pwa/UpdateAvailableBanner.tsx'), 'utf8');
    const shell = readFileSync(path.resolve('src/components/mobile/MobileShell.tsx'), 'utf8');
    const home = readFileSync(path.resolve('src/features/dashboard/employee/EmployeeHomeMobile.tsx'), 'utf8');
    const homeHeader = readFileSync(
      path.resolve('src/features/dashboard/employee/components/home/HomeHeader.tsx'),
      'utf8',
    );
    const attendance = readFileSync(path.resolve('src/features/attendance/pages/MyAttendancePage.tsx'), 'utf8');
    const leave = readFileSync(path.resolve('src/features/leave/pages/RecordLeavePage.tsx'), 'utf8');
    const profile = readFileSync(
      path.resolve('src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
      'utf8',
    );
    const more = readFileSync(path.resolve('src/features/employees/pages/AdminMorePage.tsx'), 'utf8');
    const css = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');
    const viteCfg = readFileSync(path.resolve('vite.config.ts'), 'utf8');

    expect(viteCfg).toContain("registerType: 'prompt'");
    expect(ptr).toContain('TRIGGER_THRESHOLD_PX = 70');
    expect(ptr).toContain('prefers-reduced-motion: reduce');
    expect(ptr).toContain('isAppUserBusy()');
    expect(banner).toContain('A new version is ready');
    expect(shell).toContain('<UpdateAvailableBanner />');
    expect(shell).toContain('aria-live="polite"');

    // HomeHeader must NOT gain a refresh icon
    expect(homeHeader).not.toContain('Refresh');
    expect(home).toContain('<PullToRefresh');
    expect(attendance).toContain('<PullToRefresh');
    expect(leave).toContain('<PullToRefresh');

    expect(profile).toContain('<AppUpdateCard />');
    expect(profile).not.toContain('m-app-version-row');
    expect(more).toContain('<AppUpdateCard />');
    expect(more).not.toContain('m-app-version-row');
    expect(viteCfg).toContain('__APP_BUILD_TIME__');
    const swSrc = readFileSync(path.resolve('src/sw.ts'), 'utf8');
    expect(swSrc).toContain('cleanupOutdatedCaches()');

    expect(css).toContain('overscroll-behavior-y: contain');
    expect(css).toContain('#5b3fd6');
    expect(css).toContain('border-radius: 18px;');
    expect(css).toContain('#dcfce7');
    expect(css).toContain('#c4b5fd');
    expect(css).toContain('#f1eeff');

    const globalCss = readFileSync(path.resolve('src/styles/global.css'), 'utf8');
    const headersFile = readFileSync(path.resolve('public/_headers'), 'utf8');
    const redirectsFile = readFileSync(path.resolve('public/_redirects'), 'utf8');
    const indexHtml = readFileSync(path.resolve('index.html'), 'utf8');

    expect(viteCfg).toContain("id: '/'");
    expect(viteCfg).toContain("start_url: '/'");
    expect(viteCfg).toContain("scope: '/'");
    expect(viteCfg).toContain("display: 'standalone'");
    expect(viteCfg).toContain("purpose: 'any'");
    expect(viteCfg).toContain("purpose: 'maskable'");
    expect(viteCfg).toContain('enabled: false');

    expect(indexHtml).toContain('name="theme-color"');
    expect(headersFile).toContain('/manifest.webmanifest');
    expect(headersFile).toContain('application/manifest+json');
    expect(headersFile).toContain('/sw.js');
    expect(headersFile).toContain('no-cache');
    expect(redirectsFile).toContain('/*  /index.html  200');

    expect(ptr).toContain('PULL_ACTIVATE_THRESHOLD_PX = 14');
    expect(ptr).toContain("el.addEventListener('touchstart', onTouchStart, { passive: true })");
    expect(ptr).toContain('detachMove()');
    expect(globalCss).toContain('overflow-x: clip;');
    expect(css).toContain('touch-action: pan-y;');
  });

  it('formats IST build time and renders all 3 AppUpdateCard states cleanly', () => {
    // 2026-12-19T02:28:00.000Z === 19 Dec 2026, 7:58 AM IST
    expect(formatBuildTimeIst('2026-12-19T02:28:00.000Z')).toBe('Built 19 Dec 2026, 7:58 AM');

    const upToDateHtml = renderToStaticMarkup(
      createElement(AppUpdateCardView, {
        appVersion: '0.1.0',
        buildTimeLabel: 'Built 19 Dec 2026, 7:58 AM',
        updateAvailable: false,
        dismissed: false,
        isChecking: false,
        isUpdating: false,
        updateProgress: 0,
        checkedUpToDateAt: null,
        onCheckForUpdates: () => {},
        onActivateUpdate: () => {},
        onDismissUpdate: () => {},
      }),
    );
    expect(upToDateHtml).toContain('Check for updates');
    expect(upToDateHtml).toContain('v0.1.0 · Built 19 Dec 2026, 7:58 AM');
    expect(upToDateHtml).toContain('You have the latest version');

    const checkedNowHtml = renderToStaticMarkup(
      createElement(AppUpdateCardView, {
        appVersion: '0.1.0',
        buildTimeLabel: 'Built 19 Dec 2026, 7:58 AM',
        updateAvailable: false,
        dismissed: false,
        isChecking: false,
        isUpdating: false,
        updateProgress: 0,
        checkedUpToDateAt: Date.now(),
        onCheckForUpdates: () => {},
        onActivateUpdate: () => {},
        onDismissUpdate: () => {},
      }),
    );
    expect(checkedNowHtml).toContain('You have the latest version. Checked just now.');

    const availableHtml = renderToStaticMarkup(
      createElement(AppUpdateCardView, {
        appVersion: '0.1.0',
        buildTimeLabel: 'Built 19 Dec 2026, 7:58 AM',
        updateAvailable: true,
        dismissed: false,
        isChecking: false,
        isUpdating: false,
        updateProgress: 0,
        checkedUpToDateAt: null,
        onCheckForUpdates: () => {},
        onActivateUpdate: () => {},
        onDismissUpdate: () => {},
      }),
    );
    expect(availableHtml).toContain('Update available');
    expect(availableHtml).toContain('New version ready');
    expect(availableHtml).toContain('Tap Update now to get the latest changes.');
    expect(availableHtml).toContain('Update now');
    expect(availableHtml).toContain('Later');

    const updatingHtml = renderToStaticMarkup(
      createElement(AppUpdateCardView, {
        appVersion: '0.1.0',
        buildTimeLabel: 'Built 19 Dec 2026, 7:58 AM',
        updateAvailable: true,
        dismissed: false,
        isChecking: false,
        isUpdating: true,
        updateProgress: 55,
        checkedUpToDateAt: null,
        onCheckForUpdates: () => {},
        onActivateUpdate: () => {},
        onDismissUpdate: () => {},
      }),
    );
    expect(updatingHtml).toContain('Updating…');
    expect(updatingHtml).toContain('Downloading the latest files');
    expect(updatingHtml).toContain('Please keep the app open. It will restart by itself.');
    expect(updatingHtml).toContain('role="progressbar"');
    expect(updatingHtml).toContain('disabled=""');
  });

  it('checks for updates manually, deletes old caches, and guards against reload loops', async () => {
    const updateSpy = vi.fn().mockResolvedValue(undefined);
    const reg = {
      waiting: null as ServiceWorker | null,
      installing: null,
      update: updateSpy,
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;
    bindServiceWorkerRegistration({ registration: reg });

    const upToDateRes = await checkForAppUpdate({ minCheckMs: 10 });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(upToDateRes).toBe('up-to-date');
    expect(getAppUpdateSnapshot().checkedUpToDateAt).not.toBeNull();
    expect(getAppUpdateSnapshot().updateAvailable).toBe(false);

    // Delete old caches via caches.keys()
    const deletedKeys: string[] = [];
    const mockCaches = {
      keys: vi.fn().mockResolvedValue(['workbox-precache-v2-old', 'runtime-v1']),
      delete: vi.fn().mockImplementation(async (k: string) => {
        deletedKeys.push(k);
        return true;
      }),
    };
    vi.stubGlobal('caches', mockCaches);
    try {
      const removed = await deleteOldAppCaches();
      expect(removed).toBe(2);
      expect(deletedKeys).toEqual(['workbox-precache-v2-old', 'runtime-v1']);
    } finally {
      vi.unstubAllGlobals();
    }

    // SessionStorage reload loop guard blocks rapid repeat reloads
    const storageMap = new Map<string, string>();
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearInterval: globalThis.clearInterval,
      setInterval: globalThis.setInterval,
      sessionStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
    });
    const reloadSpy = vi.fn();
    __setAppUpdateTestHooks({ onReload: reloadSpy });

    try {
      clearReloadLoopGuard();
      const postMessageSpy = vi.fn();
      const waitingWorker = {
        postMessage: postMessageSpy,
        state: 'installed',
      } as unknown as ServiceWorker;

      await activateWaitingAndReload(waitingWorker);
      await new Promise((r) => setTimeout(r, 400));
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(storageMap.has(RELOAD_LOOP_GUARD_STORAGE_KEY)).toBe(true);

      // Immediate second reload within guard window is blocked
      await activateWaitingAndReload(waitingWorker);
      await new Promise((r) => setTimeout(r, 400));
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
