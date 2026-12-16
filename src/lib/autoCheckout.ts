import type { OfficeConfig } from './officeSettings';
import { istInstant, weekdayOfKey } from './time';

export type AutoCheckoutDecision =
  | { action: 'skip'; reason: 'already_checked_out' | 'before_cutoff' | 'non_working_day' }
  | { action: 'flag_post_cutoff'; cutoffAt: Date; reason: string }
  | { action: 'auto_checkout'; clockOutAt: Date; checkOutSource: 'auto'; autoCheckedOut: true };

/**
 * Returns the configured IST HH:mm cutoff for `dateKey`, or `null` for Sunday.
 * Weekdays use `config.autoCheckoutWeekday` (default 19:10); Saturday uses `config.autoCheckoutSaturday` (default 15:10).
 */
export function autoCheckoutCutoffHHmm(
  dateKey: string,
  config: Pick<OfficeConfig, 'autoCheckoutWeekday' | 'autoCheckoutSaturday'>,
): string | null {
  const weekday = weekdayOfKey(dateKey);
  if (weekday === 0) return null;
  if (weekday === 6) return config.autoCheckoutSaturday || '15:10';
  return config.autoCheckoutWeekday || '19:10';
}

/**
 * Pure mirror of `public.run_auto_checkout()` business rules.
 * - Already checked out (`clockOutAt !== null`) -> skip (idempotent).
 * - Before cutoff (`now < cutoffAt`) -> skip.
 * - Checked in at/after cutoff (`clockInAt >= cutoffAt`) -> leave open (`Incomplete`) and flag for admin correction.
 * - Checked in before cutoff and `now >= cutoffAt` -> set check-out to `cutoffAt` with `checkOutSource = 'auto'`.
 */
export function evaluateAutoCheckout(params: {
  attendanceDate: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  now: Date;
  config: Pick<OfficeConfig, 'autoCheckoutWeekday' | 'autoCheckoutSaturday'>;
}): AutoCheckoutDecision {
  const { attendanceDate, clockInAt, clockOutAt, now, config } = params;

  if (clockOutAt !== null) {
    return { action: 'skip', reason: 'already_checked_out' };
  }

  const cutoffHHmm = autoCheckoutCutoffHHmm(attendanceDate, config);
  if (!cutoffHHmm) {
    return { action: 'skip', reason: 'non_working_day' };
  }

  const cutoffAt = istInstant(attendanceDate, cutoffHHmm);
  if (now.getTime() < cutoffAt.getTime()) {
    return { action: 'skip', reason: 'before_cutoff' };
  }

  if (clockInAt.getTime() >= cutoffAt.getTime()) {
    return {
      action: 'flag_post_cutoff',
      cutoffAt,
      reason: 'Clocked in at or after auto check-out cutoff — needs admin correction.',
    };
  }

  return {
    action: 'auto_checkout',
    clockOutAt: cutoffAt,
    checkOutSource: 'auto',
    autoCheckedOut: true,
  };
}
