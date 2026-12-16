import { dayType, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import type { Attendance, AttendanceCorrection, AttendanceStatus, UserProfile } from '@/types';
import { requireSupabase } from './client';
import { resolveEmployeeDbId } from './employees.service';
import { subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

type Rows = WithId<Attendance>[];
type OnError = (error: Error) => void;

interface AttendanceDbRow {
  id: string;
  employee_id: string;
  attendance_date: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  check_out_source?: string | null;
  auto_checked_out?: boolean | null;
  check_in_edited?: boolean | null;
  check_in_original?: string | null;
  check_out_edited?: boolean | null;
  check_out_original?: string | null;
  working_minutes: number;
  is_late: boolean;
  late_minutes: number;
  status: AttendanceStatus;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  employee: { profile_id: string; employee_code: string } | null;
  corrections?: Array<{
    created_at: string;
    corrected_by: string;
    reason: string;
    before_clock_in: string | null;
    before_clock_out: string | null;
    after_clock_in: string;
    after_clock_out: string | null;
  }>;
}

const ATTENDANCE_SELECT = `
  *,
  employee:employees!attendance_employee_id_fkey(profile_id, employee_code),
  corrections:attendance_corrections(
    created_at, corrected_by, reason,
    before_clock_in, before_clock_out, after_clock_in, after_clock_out
  )
`;

function mapAttendanceRow(r: AttendanceDbRow): WithId<Attendance> {
  const corrections: AttendanceCorrection[] | undefined = r.corrections?.length
    ? r.corrections.map((c) => ({
        at: c.created_at,
        by: c.corrected_by,
        reason: c.reason,
        before: { clockInAt: c.before_clock_in, clockOutAt: c.before_clock_out },
        after: { clockInAt: c.after_clock_in, clockOutAt: c.after_clock_out },
      }))
    : undefined;
  const checkOutSource =
    r.check_out_source === 'auto' || r.check_out_source === 'admin' ? r.check_out_source : 'manual';

  return {
    id: r.id,
    employeeUid: r.employee?.profile_id ?? r.employee_id,
    employeeId: r.employee?.employee_code,
    attendanceDate: r.attendance_date,
    clockInAt: r.clock_in_at ?? undefined,
    clockOutAt: r.clock_out_at,
    checkOutSource,
    autoCheckedOut: Boolean(r.auto_checked_out || checkOutSource === 'auto'),
    checkInEdited: Boolean(r.check_in_edited),
    checkInOriginal: r.check_in_original ?? null,
    checkOutEdited: Boolean(r.check_out_edited),
    checkOutOriginal: r.check_out_original ?? null,
    status: r.status,
    isLate: r.is_late,
    lateMinutes: r.late_minutes,
    workingMinutes: r.working_minutes,
    corrections,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by ?? undefined,
  };
}

export function subscribeAttendanceDay(
  uid: string,
  date: string,
  onData: (row: WithId<Attendance> | null) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `attendance/${uid}_${date}`,
    ['attendance', 'attendance_corrections'],
    async () => {
      const client = requireSupabase();
      const empId = await resolveEmployeeDbId(uid);
      const { data, error } = await client
        .from('attendance')
        .select(ATTENDANCE_SELECT)
        .eq('employee_id', empId)
        .eq('attendance_date', date)
        .maybeSingle();
      if (error) throw toServiceError(error, 'Could not load attendance record.');
      return data ? mapAttendanceRow(data as unknown as AttendanceDbRow) : null;
    },
    onData,
    onError,
  );
}

export async function fetchEmployeeAttendanceRange(uid: string, first: string, last: string): Promise<Rows> {
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(uid);
  const { data, error } = await client
    .from('attendance')
    .select(ATTENDANCE_SELECT)
    .eq('employee_id', empId)
    .gte('attendance_date', first)
    .lte('attendance_date', last)
    .order('attendance_date', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load attendance history.');
  return ((data ?? []) as unknown as AttendanceDbRow[]).map(mapAttendanceRow);
}

export function subscribeEmployeeAttendanceRange(
  uid: string,
  first: string,
  last: string,
  onData: (rows: Rows) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `attendance?uid=${uid}&range=${first}..${last}`,
    ['attendance', 'attendance_corrections'],
    () => fetchEmployeeAttendanceRange(uid, first, last),
    onData,
    onError,
  );
}

export async function fetchTeamAttendanceRange(first: string, last: string): Promise<Rows> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('attendance')
    .select(ATTENDANCE_SELECT)
    .gte('attendance_date', first)
    .lte('attendance_date', last)
    .order('attendance_date', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load team attendance.');
  return ((data ?? []) as unknown as AttendanceDbRow[]).map(mapAttendanceRow);
}

export function subscribeTeamAttendanceRange(
  first: string,
  last: string,
  onData: (rows: Rows) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `attendance?team=${first}..${last}`,
    ['attendance', 'attendance_corrections'],
    () => fetchTeamAttendanceRange(first, last),
    onData,
    onError,
  );
}

/** UI hint why clock-in is unavailable today (authoritatively re-checked inside Postgres clock_in()). */
export function clockInBlockedReason(today: string, config: OfficeConfig, holidays: HolidayMap): string | null {
  const t = dayType(today, config, holidays);
  return t.kind === 'holiday' ? `${t.name}: no clock-in today.` : null;
}

function formatCustomTimestampArg(customTime?: Date | string | null): string | null {
  if (!customTime) return null;
  if (typeof customTime === 'string') return customTime.trim() || null;
  return customTime.toISOString();
}

export async function clockIn(customTime?: Date | string | null): Promise<void> {
  const client = requireSupabase();
  const iso = formatCustomTimestampArg(customTime);
  const { error } = iso
    ? await client.rpc('clock_in', { p_custom_time: iso })
    : await client.rpc('clock_in');
  if (error) throw toServiceError(error, 'Could not clock in.');
}

export async function clockOut(customTime?: Date | string | null): Promise<void> {
  const client = requireSupabase();
  const iso = formatCustomTimestampArg(customTime);
  const { error } = iso
    ? await client.rpc('clock_out', { p_custom_time: iso })
    : await client.rpc('clock_out');
  if (error) throw toServiceError(error, 'Could not clock out.');
}

export interface CorrectionRequest {
  employee: Pick<UserProfile, 'uid' | 'employeeId' | 'employeeRecordId'>;
  attendanceDate: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  reason: string;
}

export async function correctAttendance(req: CorrectionRequest, _actorUid: string): Promise<void> {
  void _actorUid;
  const reason = req.reason.trim();
  if (reason.length < 10) throw new Error('Give a reason of at least 10 characters.');
  if (req.clockOutAt && req.clockOutAt <= req.clockInAt) throw new Error('Clock-out must be after clock-in.');

  const client = requireSupabase();
  const empId = req.employee.employeeRecordId ?? (await resolveEmployeeDbId(req.employee.uid));
  const { error } = await client.rpc('correct_attendance', {
    p_employee_id: empId,
    p_attendance_date: req.attendanceDate,
    p_clock_in: req.clockInAt.toISOString(),
    p_clock_out: req.clockOutAt ? req.clockOutAt.toISOString() : null,
    p_reason: reason,
  });
  if (error) throw toServiceError(error, 'Could not save attendance correction.');
}
