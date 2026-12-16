import type { Attendance, Holiday, LeaveRecord, LeaveRequestStatus, UserProfile } from '@/types';
import { toJsDate } from '@/utils/date';
import { evaluateDay, type AttendanceFacts, type DayResult, type HolidayMap } from './attendanceRules';
import type { OfficeConfig } from './officeSettings';
import type { PolicyAssignment } from './policies';
import { eachDateKey, isDateKey, weekdayOfKey } from './time';

/**
 * Normalisation layer for documents/rows read from Supabase (and legacy Firebase fixtures).
 */

type Raw = Record<string, unknown>;
const toDate = (v: unknown): Date | null => toJsDate(v as Attendance['clockInAt']);

/** Policy assignments, falling back to the legacy single `assignedPolicyId` effective from joining. */
export function policyAssignments(
  profile: Pick<UserProfile, 'assignedPolicyId' | 'joiningDate'> & { leavePolicyAssignments?: unknown },
): PolicyAssignment[] {
  const list = profile.leavePolicyAssignments;
  if (Array.isArray(list)) {
    const valid = list.filter(
      (a): a is PolicyAssignment =>
        !!a && typeof a === 'object' && typeof (a as Raw).policyId === 'string' && isDateKey((a as Raw).effectiveFrom),
    );
    if (valid.length) return valid.map((a) => ({ policyId: a.policyId, effectiveFrom: a.effectiveFrom }));
  }
  return profile.assignedPolicyId
    ? [
        {
          policyId: profile.assignedPolicyId,
          effectiveFrom: isDateKey(profile.joiningDate) ? profile.joiningDate : '2000-01-01',
        },
      ]
    : [];
}

export function normalizeProfile(raw: Raw, id?: string): UserProfile {
  const p = raw as unknown as UserProfile;
  return {
    ...p,
    uid: p.uid || id || '',
    assignedPolicyId: p.assignedPolicyId ?? '',
    accountStatus: p.accountStatus === 'active' ? 'active' : 'inactive',
    leavePolicyAssignments: policyAssignments({
      ...raw,
      assignedPolicyId: p.assignedPolicyId ?? '',
      joiningDate: p.joiningDate,
    }),
  };
}

/** Raw clock facts from an attendance document. Legacy derived fields are ignored. */
export const attendanceFacts = (
  raw: Pick<Attendance, 'clockInAt' | 'clockOutAt'> | null | undefined,
): AttendanceFacts => ({
  clockInAt: toDate(raw?.clockInAt),
  clockOutAt: toDate(raw?.clockOutAt),
});

/**
 * The record as the UI shows it: `status`, `isLate`, `lateMinutes` and `workingMinutes` recomputed from the
 * raw times and the settings in force, overwriting any legacy client-written values.
 */
export function attendanceView<T extends Attendance>(
  raw: T,
  config: OfficeConfig,
  holidays: HolidayMap,
  today: string,
): T & { evaluation: DayResult } {
  const evaluation = evaluateDay(
    { dateKey: raw.attendanceDate, today, record: attendanceFacts(raw) },
    config,
    holidays,
  );
  return {
    ...raw,
    status: evaluation.status ?? 'Present',
    isLate: evaluation.isLate,
    lateMinutes: evaluation.lateMinutes,
    workingMinutes: evaluation.workingMinutes,
    evaluation,
  };
}

/**
 * Approved, active, non-optional holidays as a date → name map for attendance/working-day rules.
 * Pending, rejected, retired, and optional holidays do not block clock-in or turn working days into closures.
 */
export function holidayMap(rows: Partial<Holiday>[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const h of rows) {
    if (
      isDateKey(h.date) &&
      h.active !== false &&
      h.approvalStatus !== 'pending' &&
      h.approvalStatus !== 'rejected' &&
      !h.isOptional
    ) {
      map.set(h.date, h.name || 'Holiday');
    }
  }
  return map;
}

type LeaveDateFields = Pick<Partial<LeaveRecord>, 'startDate' | 'endDate' | 'leaveType' | 'dates'>;

/**
 * The leave days of a record. v2 records list them in `dates`; only dates inside the record's range count
 * (a listed date outside it was still charged by the rules but is never shown as leave). Legacy records are
 * expanded from the range: one date for full or half days, every non-Sunday for multiple days.
 */
export function leaveDatesOf(r: LeaveDateFields): string[] {
  const start = r.startDate;
  if (!isDateKey(start)) return [];
  const end = isDateKey(r.endDate) && r.endDate >= start ? r.endDate : start;
  if (Array.isArray(r.dates))
    return [...new Set(r.dates.filter((d): d is string => isDateKey(d) && d >= start && d <= end))].sort();
  if (r.leaveType !== 'Multiple Days') return [start];
  return eachDateKey(start, end)
    .slice(0, 62)
    .filter((d) => weekdayOfKey(d) !== 0);
}

const KNOWN_LEAVE_STATUSES = new Set<LeaveRequestStatus>(['pending', 'approved', 'rejected', 'cancelled', 'recorded']);

export function normalizeLeaveRecord<T extends Partial<LeaveRecord>>(
  raw: T,
): T & Pick<LeaveRecord, 'status' | 'endDate'> & { dates: string[] } {
  const status: LeaveRequestStatus =
    raw.status && KNOWN_LEAVE_STATUSES.has(raw.status) ? raw.status : 'recorded';
  return {
    ...raw,
    status,
    endDate: raw.endDate || raw.startDate || '',
    dates: leaveDatesOf(raw),
  };
}
