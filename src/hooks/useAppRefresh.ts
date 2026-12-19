import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useToast } from '@/contexts/toastContext';
import {
  activateWaitingAndReload,
  checkForAppUpdate,
  consumeJustUpdatedFlag,
  dismissUpdateBanner,
  getAppBuildTimeLabel,
  getAppUpdateSnapshot,
  getAppVersion,
  maybeAutoCheckForUpdate,
  registerPageRefreshHandler,
  runAppRefresh,
  subscribeAppUpdate,
  type AppRefreshTrigger,
} from '@/services/pwa/appUpdateStore';

const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Shared refresh & PWA update hook reused by mobile pull-to-refresh,
 * the Profile/More "App update" card, and the waiting-worker update banner.
 */
export function useAppRefresh(onRefresh?: () => Promise<void> | void) {
  const { notify } = useToast();
  const state = useSyncExternalStore(subscribeAppUpdate, getAppUpdateSnapshot, getAppUpdateSnapshot);

  useEffect(() => {
    if (!onRefresh) return undefined;
    return registerPageRefreshHandler(onRefresh);
  }, [onRefresh]);

  useEffect(() => {
    const syncAndCheck = () => {
      void maybeAutoCheckForUpdate();
    };
    syncAndCheck();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncAndCheck();
    };
    window.addEventListener('focus', syncAndCheck);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(syncAndCheck, AUTO_CHECK_INTERVAL_MS);
    return () => {
      window.removeEventListener('focus', syncAndCheck);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, []);

  const refresh = useCallback(
    async (trigger: AppRefreshTrigger = 'button') => {
      return runAppRefresh({
        trigger,
        localRefetch: onRefresh,
        onUpToDate: () => notify('Up to date'),
      });
    },
    [onRefresh, notify],
  );

  const checkForUpdates = useCallback(() => {
    return checkForAppUpdate();
  }, []);

  const activateUpdate = useCallback(() => {
    return activateWaitingAndReload();
  }, []);

  const dismissUpdate = useCallback(() => {
    dismissUpdateBanner();
  }, []);

  return {
    appVersion: getAppVersion(),
    buildTimeLabel: getAppBuildTimeLabel(),
    isRefreshing: state.isRefreshing,
    isChecking: state.isChecking,
    isUpdating: state.isUpdating,
    updateProgress: state.updateProgress,
    checkedUpToDateAt: state.checkedUpToDateAt,
    statusText: state.statusText,
    liveAnnouncement: state.liveAnnouncement,
    reloadDeferred: state.reloadDeferred,
    updateAvailable: state.updateAvailable,
    dismissed: state.dismissed,
    showUpdateBanner: state.updateAvailable && !state.dismissed,
    refresh,
    checkForUpdates,
    activateUpdate,
    dismissUpdate,
  };
}

/** Announces "Updated to latest version" once right after a SW-activated page reload. */
export function usePostUpdateNotice(): void {
  const { notify } = useToast();
  useEffect(() => {
    if (consumeJustUpdatedFlag()) {
      notify('Updated to latest version');
    }
  }, [notify]);
}
