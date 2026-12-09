import type { Attendance, LeaveRecord, UserProfile } from '@/types';
import { leaveDaysInRange } from '@/services/leave/leaveUsage';

export interface EmployeeMonthSummary {
  employeeUid: string;
  employeeId: string;
  name: string;
  presentDays: number;
  lateDays: number;
  lateMinutes: number;
  workingMinutes: number;
  leaveDays: number;
}

export interface AttendanceStats {
  presentDays: number;
  lateDays: number;
  lateMinutes: number;
  workingMinutes: number;
}

const isPresent = (a: Pick<Attendance, 'status'>) => a.status === 'Present' || a.status === 'Late';

export function attendanceStats(
  rows: Pick<Attendance, 'status' | 'isLate' | 'lateMinutes' | 'workingMinutes'>[],
): AttendanceStats {
  return rows.reduce<AttendanceStats>(
    (acc, a) => ({
      presentDays: acc.presentDays + (isPresent(a) ? 1 : 0),
      lateDays: acc.lateDays + (a.isLate ? 1 : 0),
      lateMinutes: acc.lateMinutes + (a.lateMinutes || 0),
      workingMinutes: acc.workingMinutes + (a.workingMinutes || 0),
    }),
    { presentDays: 0, lateDays: 0, lateMinutes: 0, workingMinutes: 0 },
  );
}

/**
 * Aggregates one month of attendance and leave per employee.
 * Employees with a profile appear even without records; unknown uids are kept too.
 */
export function buildMonthlyReport(
  employees: Pick<UserProfile, 'uid' | 'employeeId' | 'name' | 'role'>[],
  attendance: Attendance[],
  leave: LeaveRecord[],
  first: string,
  last: string,
): EmployeeMonthSummary[] {
  const uids = new Set<string>([
    ...employees.filter((e) => e.role === 'employee').map((e) => e.uid),
    ...attendance.map((a) => a.employeeUid),
    ...leave.map((l) => l.employeeUid),
  ]);
  return [...uids]
    .map((uid) => {
      const profile = employees.find((e) => e.uid === uid);
      const rows = attendance.filter(
        (a) => a.employeeUid === uid && a.attendanceDate >= first && a.attendanceDate <= last,
      );
      return {
        employeeUid: uid,
        employeeId: profile?.employeeId ?? rows[0]?.employeeId ?? '',
        name: profile?.name ?? 'Unknown employee',
        ...attendanceStats(rows),
        leaveDays: leaveDaysInRange(
          leave.filter((l) => l.employeeUid === uid),
          first,
          last,
        ),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
