import { istInstant, istIsoTimestamp } from '@/lib/time';
import { formatTime } from '@/utils/date';

export interface Split12h {
  hour12: number;
  minute: number;
  period: 'AM' | 'PM';
}

export function splitHHmmTo12h(hhmm: string): Split12h {
  const [hRaw = 0, mRaw = 0] = hhmm.split(':').map(Number);
  const h = Number.isFinite(hRaw) ? Math.max(0, Math.min(23, hRaw)) : 0;
  const minute = Number.isFinite(mRaw) ? Math.max(0, Math.min(59, mRaw)) : 0;
  const period: 'AM' | 'PM' = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return { hour12, minute, period };
}

export function to24hHHmm(hour12: number, minute: number, period: 'AM' | 'PM'): string {
  const safeH = Math.max(1, Math.min(12, Math.floor(hour12)));
  const safeM = Math.max(0, Math.min(59, Math.floor(minute)));
  let h24 = safeH % 12;
  if (period === 'PM') h24 += 12;
  return `${String(h24).padStart(2, '0')}:${String(safeM).padStart(2, '0')}`;
}

export interface EditedTimeValidationResult {
  valid: boolean;
  error: string | null;
  candidateDate: Date;
  customTime: Date | null;
  customTimeIso: string | null;
}

/**
 * Validates employee-edited check-in / check-out time (HH:mm IST for `dateKey`).
 * - Both check-in and check-out cannot be in the future relative to `nowMs`.
 * - Check-out must be strictly after `clockInMs`.
 * - `customTime` / `customTimeIso` are non-null only when the picked time differs from `initialHHmm`.
 */
export function validateEditedAttendanceTime(params: {
  kind: 'check_in' | 'check_out';
  dateKey: string;
  pickedHHmm: string;
  initialHHmm: string;
  nowMs: number;
  clockInMs?: number | null;
}): EditedTimeValidationResult {
  const { kind, dateKey, pickedHHmm, initialHHmm, nowMs, clockInMs = null } = params;
  const candidateDate = istInstant(dateKey, pickedHHmm);
  const candidateMs = candidateDate.getTime();

  if (candidateMs > nowMs) {
    return {
      valid: false,
      error: "Time can't be in the future",
      candidateDate,
      customTime: null,
      customTimeIso: null,
    };
  }

  if (kind === 'check_out' && clockInMs !== null && candidateMs <= clockInMs) {
    return {
      valid: false,
      error: `Must be after your check-in (${formatTime(new Date(clockInMs))})`,
      candidateDate,
      customTime: null,
      customTimeIso: null,
    };
  }

  const changed = pickedHHmm !== initialHHmm;
  return {
    valid: true,
    error: null,
    candidateDate,
    customTime: changed ? candidateDate : null,
    customTimeIso: changed ? istIsoTimestamp(dateKey, pickedHHmm) : null,
  };
}
