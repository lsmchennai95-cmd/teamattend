import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useToast } from '@/contexts/toastContext';
import {
  activateWaitingAndReload,
  consumeJustUpdatedFlag,
  dismissUpdateBanner,
  getAppUpdateSnapshot,
  getAppVersion,
  registerPageRefreshHandler,
  resolveServiceWorkerRegistration,
  runAppRefresh,
  subscribeAppUpdate,
  type AppRefreshTrigger,
} from '@/services/pwa/appUpdateStore';

/**
 * Shared refresh & PWA update hook reused by mobile pull-to-refresh,
 * the Profile/More "Refresh app" button, and the waiting-worker update banner.
 */
export function useAppRefresh(onRefresh?: () => Promise<void> | void) {
  const { notify } = useToast();
  const state = useSyncExternalStore(subscribeAppUpdate, getAppUpdateSnapshot, getAppUpdateSnapshot);

  useEffect(() => {
    if (!onRefresh) return undefined;
    return registerPageRefreshHandler(onRefresh);
  }, [onRefresh]);

  useEffect(() => {
    const sync = () => {
      void resolveServiceWorkerRegistration();
    };
    sync();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync();
    };
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', onVisibility);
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

  const activateUpdate = useCallback(() => {
    return activateWaitingAndReload();
  }, []);

  const dismissUpdate = useCallback(() => {
    dismissUpdateBanner();
  }, []);

  return {
    appVersion: getAppVersion(),
    isRefreshing: state.isRefreshing,
    statusText: state.statusText,
    liveAnnouncement: state.liveAnnouncement,
    reloadDeferred: state.reloadDeferred,
    updateAvailable: state.updateAvailable,
    showUpdateBanner: state.updateAvailable && !state.dismissed,
    refresh,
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
