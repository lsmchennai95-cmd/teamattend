import type { AppNotification, NotificationKind } from '@/types';
import { requireSupabase } from './client';
import { notifyTablesChanged, subscribeTable, toServiceError, type Unsubscribe } from './realtime';

interface NotificationDbRow {
  id: string;
  recipient_user_id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  leave_request_id: string | null;
  actor_employee_id: string | null;
  derived_leave_day_id?: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

function mapNotification(r: NotificationDbRow): AppNotification {
  return {
    id: r.id,
    recipientUserId: r.recipient_user_id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    leaveRequestId: r.leave_request_id,
    actorEmployeeId: r.actor_employee_id,
    derivedLeaveDayId: r.derived_leave_day_id ?? null,
    isRead: Boolean(r.is_read),
    readAt: r.read_at,
    createdAt: r.created_at,
  };
}

export async function fetchMyNotifications(userId: string, limit = 30): Promise<AppNotification[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('notifications')
    .select('id, recipient_user_id, kind, title, body, leave_request_id, actor_employee_id, derived_leave_day_id, is_read, read_at, created_at')
    .eq('recipient_user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw toServiceError(error, 'Could not load notifications.');
  return ((data ?? []) as unknown as NotificationDbRow[]).map(mapNotification);
}

export function subscribeMyNotifications(
  userId: string,
  onData: (rows: AppNotification[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeTable(
    `notifications?uid=${userId}`,
    ['notifications'],
    () => fetchMyNotifications(userId),
    onData,
    onError,
  );
}

export async function markNotificationsRead(notificationIds?: string[]): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('mark_notifications_read', {
    p_notification_ids: notificationIds && notificationIds.length > 0 ? notificationIds : null,
  });
  if (error) throw toServiceError(error, 'Could not mark notifications as read.');
  notifyTablesChanged(['notifications']);
}
