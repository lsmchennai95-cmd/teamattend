export type CalendarCacheScope = 'attendance' | 'leave' | 'holidays' | 'all';

export interface CalendarCacheInvalidationEvent {
  scope: CalendarCacheScope;
  keys?: string[];
}

const listeners = new Set<(event: CalendarCacheInvalidationEvent) => void>();

/** Subscribes a hook instance to calendar cache invalidation broadcasts. */
export function subscribeCalendarCacheInvalidation(
  listener: (event: CalendarCacheInvalidationEvent) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Broadcasts cache invalidation across mounted attendance calendar hooks
 * (historical import/undo, leave approval/cancellation, holiday changes).
 */
export function invalidateCalendarCache(scope: CalendarCacheScope, keys?: string[]): void {
  for (const listener of listeners) {
    listener({ scope, keys });
  }
}

/** Backward-compatible helper specifically for monthly attendance invalidation (e.g. Excel import). */
export function invalidateAttendanceCalendarMonths(months?: string[]): void {
  invalidateCalendarCache('attendance', months);
}
