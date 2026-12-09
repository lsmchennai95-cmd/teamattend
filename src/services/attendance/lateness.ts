/** Minutes from midnight. Equal-to-threshold is on time; strictly later is late. */
export function isLateArrival(clockInMinutes: number, lateThresholdMinutes: number): boolean {
  if (![clockInMinutes, lateThresholdMinutes].every(Number.isInteger))
    throw new Error('Clock times must be integer minutes.');
  return clockInMinutes > lateThresholdMinutes;
}

export interface LatenessResult {
  isLate: boolean;
  lateMinutes: number;
}

/**
 * Classifies a clock-in at `clockInMinutes` (whole minutes after midnight, office time)
 * against `lateThresholdMinutes`.
 */
export function classifyClockIn(clockInMinutes: number, lateThresholdMinutes: number): LatenessResult {
  const isLate = isLateArrival(clockInMinutes, lateThresholdMinutes);
  return { isLate, lateMinutes: isLate ? clockInMinutes - lateThresholdMinutes : 0 };
}

/** Whole minutes worked between two instants; never negative. */
export function workingMinutesBetween(start: Date, end: Date): number {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60000));
}

/** Deterministic attendance document id: one record per employee per office date. */
export function attendanceDocId(employeeUid: string, attendanceDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) throw new Error('Attendance date must use YYYY-MM-DD.');
  return `${employeeUid}_${attendanceDate}`;
}
