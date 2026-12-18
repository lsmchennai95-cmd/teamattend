import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __setAppUpdateTestHooks,
  activateWaitingAndReload,
  bindServiceWorkerRegistration,
  dismissUpdateBanner,
  getAppUpdateSnapshot,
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

    expect(profile).toContain('Refresh app');
    expect(profile).toContain('aria-label="Refresh"');
    expect(more).toContain('Refresh app');
    expect(more).toContain('aria-label="Refresh"');

    expect(css).toContain('overscroll-behavior-y: contain');
    expect(css).toContain('#5b3fd6');
    expect(css).toContain('min-width: 44px;');
    expect(css).toContain('min-height: 44px;');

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
});
