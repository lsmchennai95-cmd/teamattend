import { canCancelLeaveOnDate } from '@/lib/leaveRules';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';

const ACTIVE_LEAVE_STATUSES = new Set(['approved', 'recorded', 'pending']);

/** Returns true when a leave record includes the given IST date key (`YYYY-MM-DD`). */
export function leaveRecordCoversDate(record: Pick<LeaveRecord, 'startDate' | 'endDate' | 'dates' | 'dayDetails'>, dateKey: string): boolean {
  if (record.dayDetails && record.dayDetails.length > 0) {
    return record.dayDetails.some((d) => d.date === dateKey);
  }
  if (record.dates && record.dates.length > 0) {
    return record.dates.includes(dateKey);
  }
  const end = record.endDate || record.startDate;
  return record.startDate <= dateKey && dateKey <= end;
}

/** Finds the active (approved, recorded, or pending) leave record covering `dateKey`. */
export function findActiveLeaveForDate(
  leaveRows: ReadonlyArray<WithId<LeaveRecord>>,
  dateKey: string,
): WithId<LeaveRecord> | null {
  return (
    leaveRows.find((r) => ACTIVE_LEAVE_STATUSES.has(r.status) && leaveRecordCoversDate(r, dateKey)) ??
    null
  );
}

/** Returns true when the leave record represents a half-day leave on `dateKey`. */
export function isHalfDayLeaveOnDate(
  record: Pick<LeaveRecord, 'leaveType' | 'dayDetails'>,
  dateKey: string,
): boolean {
  if (record.leaveType === 'Half Day') return true;
  if (record.dayDetails && record.dayDetails.length > 0) {
    const match = record.dayDetails.find((d) => d.date === dateKey);
    if (match) return match.portion < 1;
  }
  return false;
}

export type HomeShiftLeaveState =
  | {
      kind: 'checked_in';
      todayLeave: WithId<LeaveRecord> | null;
      showTodayLeaveButton: false;
      showHalfDayChip: false;
      showOnLeaveCard: false;
      canCancelTodayLeave: false;
    }
  | {
      kind: 'on_leave_full';
      todayLeave: WithId<LeaveRecord>;
      showTodayLeaveButton: false;
      showHalfDayChip: false;
      showOnLeaveCard: true;
      canCancelTodayLeave: boolean;
      leaveTypeLine: string;
      appliedLine: string;
    }
  | {
      kind: 'on_leave_half';
      todayLeave: WithId<LeaveRecord>;
      showTodayLeaveButton: false;
      showHalfDayChip: true;
      showOnLeaveCard: false;
      canCancelTodayLeave: boolean;
    }
  | {
      kind: 'ready';
      todayLeave: null;
      showTodayLeaveButton: true;
      showHalfDayChip: false;
      showOnLeaveCard: false;
      canCancelTodayLeave: false;
    }
  | {
      kind: 'day_off';
      todayLeave: null;
      showTodayLeaveButton: false;
      showHalfDayChip: false;
      showOnLeaveCard: false;
      canCancelTodayLeave: false;
    };

/** Resolves the Home shift card leave presentation state from real attendance & leave records. */
export function resolveHomeShiftLeaveState({
  today,
  clockedIn,
  blockedReason,
  leaveRows,
}: {
  today: string;
  clockedIn: boolean;
  blockedReason: string | null;
  leaveRows: ReadonlyArray<WithId<LeaveRecord>>;
}): HomeShiftLeaveState {
  const todayLeave = findActiveLeaveForDate(leaveRows, today);

  if (clockedIn) {
    return {
      kind: 'checked_in',
      todayLeave,
      showTodayLeaveButton: false,
      showHalfDayChip: false,
      showOnLeaveCard: false,
      canCancelTodayLeave: false,
    };
  }

  if (todayLeave) {
    const canCancelTodayLeave = canCancelLeaveOnDate(todayLeave, today);

    if (isHalfDayLeaveOnDate(todayLeave, today)) {
      return {
        kind: 'on_leave_half',
        todayLeave,
        showTodayLeaveButton: false,
        showHalfDayChip: true,
        showOnLeaveCard: false,
        canCancelTodayLeave,
      };
    }

    const rawType = todayLeave.leaveTypeName?.trim();
    const typeLabel =
      rawType ||
      (todayLeave.leaveType === 'Full Day' || todayLeave.leaveType === 'Multiple Days'
        ? 'Leave'
        : todayLeave.leaveType);

    return {
      kind: 'on_leave_full',
      todayLeave,
      showTodayLeaveButton: false,
      showHalfDayChip: false,
      showOnLeaveCard: true,
      canCancelTodayLeave,
      leaveTypeLine: `${typeLabel} · Full day`,
      appliedLine: canCancelTodayLeave
        ? 'Cancel your leave to check in.'
        : 'Started earlier · ask HR for changes.',
    };
  }

  if (blockedReason !== null) {
    return {
      kind: 'day_off',
      todayLeave: null,
      showTodayLeaveButton: false,
      showHalfDayChip: false,
      showOnLeaveCard: false,
      canCancelTodayLeave: false,
    };
  }

  return {
    kind: 'ready',
    todayLeave: null,
    showTodayLeaveButton: true,
    showHalfDayChip: false,
    showOnLeaveCard: false,
    canCancelTodayLeave: false,
  };
}
