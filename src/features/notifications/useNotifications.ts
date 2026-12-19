import { useCallback, useMemo } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { markNotificationsRead, subscribeMyNotifications } from '@/services/supabase/notifications.service';
import type { AppNotification } from '@/types';

export function useMyNotifications(userId: string | undefined) {
  const subscribe = useCallback(
    (onData: (rows: AppNotification[]) => void, onError: (e: Error) => void) =>
      subscribeMyNotifications(userId!, onData, onError),
    [userId],
  );
  const query = useLiveQuery<AppNotification[]>(userId ? subscribe : null, []);
  const unreadCount = useMemo(() => query.data.filter((n) => !n.isRead).length, [query.data]);

  const markAllRead = useCallback(async () => {
    if (!userId || unreadCount === 0) return;
    await markNotificationsRead();
  }, [userId, unreadCount]);

  return {
    ...query,
    unreadCount,
    markAllRead,
  };
}
