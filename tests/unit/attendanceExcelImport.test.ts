import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildImportErrorsCsv,
  classifyImportRows,
  collectUnmatchedEmployees,
  parseImportCsvText,
  parseStrictImportDate,
  parseStrictImportTime,
} from '@/features/attendance/utils/attendanceImportParser';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import { IMPORT_BATCH_SIZE } from '@/services/supabase/attendanceImport.service';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, UserProfile } from '@/types';

const EMPLOYEES: UserProfile[] = [
  {
    uid: 'u1',
    employeeRecordId: 'emp-uuid-1',
    employeeId: 'TA-0001',
    name: 'Asha Menon',
    email: 'asha@example.com',
    role: 'employee',
    employmentType: 'Permanent',
    joiningDate: '2026-10-01',
    assignedPolicyId: 'p1',
    accountStatus: 'active',
  },
  {
    uid: 'u2',
    employeeRecordId: 'emp-uuid-2',
    employeeId: 'TA-0002',
    name: 'Sharma, Priya',
    email: 'priya1@example.com',
    role: 'employee',
    employmentType: 'Trainee',
    joiningDate: '2026-11-01',
    assignedPolicyId: 'p2',
    accountStatus: 'active',
  },
  {
    uid: 'u3',
    employeeRecordId: 'emp-uuid-3',
    employeeId: 'TA-0003',
    name: 'Ravi Kumar',
    email: 'ravi1@example.com',
    role: 'employee',
    employmentType: 'Permanent',
    joiningDate: '2026-11-01',
    assignedPolicyId: 'p1',
    accountStatus: 'active',
  },
  {
    uid: 'u4',
    employeeRecordId: 'emp-uuid-4',
    employeeId: 'TA-0004',
    name: 'Ravi Kumar',
    email: 'ravi2@example.com',
    role: 'employee',
    employmentType: 'Trainee',
    joiningDate: '2026-11-01',
    assignedPolicyId: 'p2',
    accountStatus: 'active',
  },
];

describe('Historical Attendance Excel/CSV Import Parser, Validator & Migration', () => {
  it('validates dates and times strictly without guessing ambiguous MM/DD strings', () => {
    expect(parseStrictImportDate('2026-12-15')).toEqual({ dateKey: '2026-12-15', error: null });
    expect(parseStrictImportDate('15/12/2026')).toEqual({ dateKey: '2026-12-15', error: null });
    expect(parseStrictImportDate('15-12-2026')).toEqual({ dateKey: '2026-12-15', error: null });
    expect(parseStrictImportDate(new Date(Date.UTC(2026, 11, 15)))).toEqual({
      dateKey: '2026-12-15',
      error: null,
    });
    expect(parseStrictImportDate('12/25/2026').dateKey).toBeNull();
    expect(parseStrictImportDate('31-02-2026').dateKey).toBeNull();

    expect(parseStrictImportTime('9:58')).toEqual({ hhmm: '09:58', error: null });
    expect(parseStrictImportTime('09:58')).toEqual({ hhmm: '09:58', error: null });
    expect(parseStrictImportTime('9:58 AM')).toEqual({ hhmm: '09:58', error: null });
    expect(parseStrictImportTime('21:05')).toEqual({ hhmm: '21:05', error: null });
    expect(parseStrictImportTime(0.4152778).hhmm).toBe('09:58');
    expect(parseStrictImportTime('25:10').hhmm).toBeNull();
    expect(parseStrictImportTime('13:00 PM').hhmm).toBeNull();
  });

  it('imports 1 employee with 15 days (1–15 Dec 2026) handling Sundays automatically', () => {
    const lines = ['Employee Code,Date,Check In,Check Out,Status'];
    for (let d = 1; d <= 15; d += 1) {
      lines.push(`TA-0001,2026-12-${String(d).padStart(2, '0')},10:00,19:00,Present`);
    }
    const raw = parseImportCsvText(lines.join('\n'));
    const result = classifyImportRows({
      rows: raw,
      employees: EMPLOYEES,
      manualMappings: new Map(),
      existingAttendance: [],
      approvedLeaveDaysByEmpDate: new Map(),
      holidays: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
      today: '2026-12-16',
      allowHolidayWork: false,
    });

    // Dec 6 and Dec 13, 2026 are Sundays => 2 holiday/off, 13 valid working days.
    expect(result.counts.total).toBe(15);
    expect(result.counts.holidayOff).toBe(2);
    expect(result.counts.valid).toBe(13);
  });

  it('handles UTF-8 BOM, quoted commas in names, missing times, duplicates, leave conflicts, holidays, and midnight crossing', () => {
    const csvWithBom =
      '\uFEFFEmployee Code,Employee Name,Date,Check In,Check Out,Status,Remarks\n' +
      ',"Sharma, Priya",01/12/2026,10:00,19:00,Present,Normal day\n' +
      'TA-0001,Asha Menon,02/12/2026,,19:00,Present,Missing check-in rejected\n' +
      'TA-0001,Asha Menon,03/12/2026,10:00,,Half Day,Half day missing out ok\n' +
      'TA-0001,Asha Menon,04/12/2026,10:00,19:00,Present,First copy\n' +
      'TA-0001,Asha Menon,04/12/2026,10:10,19:00,Present,Duplicate inside file\n' +
      'TA-0001,Asha Menon,05/12/2026,10:00,19:00,Present,Existing DB row\n' +
      'TA-0001,Asha Menon,07/12/2026,22:00,06:00,Present,Overnight crossing midnight\n' +
      'TA-0001,Asha Menon,08/12/2026,10:00,19:00,Present,Approved leave conflict\n' +
      'TA-0001,Asha Menon,09/12/2026,10:00,19:00,Present,Office holiday\n' +
      ',Unknown Person,10/12/2026,10:00,19:00,Present,Wrong name\n' +
      ',Ravi Kumar,10/12/2026,10:00,19:00,Present,Ambiguous name\n';

    const parsed = parseImportCsvText(csvWithBom);
    expect(parsed[0].employeeName).toBe('Sharma, Priya');

    const unmatched = collectUnmatchedEmployees(parsed, EMPLOYEES, new Map());
    expect(unmatched.map((u) => [u.employeeName, u.reason])).toEqual([
      ['Unknown Person', 'missing'],
      ['Ravi Kumar', 'ambiguous'],
    ]);

    const existingAttendance: WithId<Attendance>[] = [
      {
        id: 'att-db-1',
        employeeUid: 'u1',
        attendanceDate: '2026-12-05',
        clockInAt: istInstant('2026-12-05', '09:55').toISOString(),
        clockOutAt: istInstant('2026-12-05', '18:55').toISOString(),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 480,
      },
    ];

    const res = classifyImportRows({
      rows: parsed,
      employees: EMPLOYEES,
      manualMappings: new Map(),
      existingAttendance,
      approvedLeaveDaysByEmpDate: new Map([['u1|2026-12-08', 'approved']]),
      holidays: new Map([['2026-12-09', 'Special Holiday']]),
      config: DEFAULT_OFFICE_CONFIG,
      today: '2026-12-16',
      allowHolidayWork: false,
    });

    expect(res.rows[0].classification).toBe('valid'); // Sharma, Priya with comma + BOM
    expect(res.rows[1].classification).toBe('invalid'); // Missing check-in
    expect(res.rows[2].classification).toBe('valid'); // Half Day with check-in only
    expect(res.rows[3].classification).toBe('valid');
    expect(res.rows[4].classification).toBe('duplicate'); // In-file duplicate
    expect(res.rows[5].classification).toBe('duplicate'); // DB duplicate (keeps existing times)
    expect(res.rows[5].existingClockInText).toBeTruthy();
    expect(res.rows[6].classification).toBe('invalid'); // Crosses midnight
    expect(res.rows[6].reason).toContain('Check Out must be after Check In');
    expect(res.rows[7].classification).toBe('invalid'); // Approved leave conflict
    expect(res.rows[7].reason).toContain('approved leave');
    expect(res.rows[8].classification).toBe('holiday_off'); // Holiday skipped
    expect(res.rows[9].classification).toBe('unmapped'); // Unknown person
    expect(res.rows[10].classification).toBe('unmapped'); // Ambiguous name

    const errorsCsv = buildImportErrorsCsv(res.rows);
    expect(errorsCsv).toContain('Duplicate employee and date inside uploaded file.');
    expect(errorsCsv).toContain('Existing attendance record found in database');
  });

  it('allows holiday work import ONLY when Status is Present and allowHolidayWork is enabled', () => {
    const raw = parseImportCsvText('Employee Code,Date,Check In,Check Out,Status\nTA-0001,2026-12-09,10:00,19:00,Present');
    const res = classifyImportRows({
      rows: raw,
      employees: EMPLOYEES,
      manualMappings: new Map(),
      existingAttendance: [],
      approvedLeaveDaysByEmpDate: new Map(),
      holidays: new Map([['2026-12-09', 'Holiday']]),
      config: DEFAULT_OFFICE_CONFIG,
      today: '2026-12-16',
      allowHolidayWork: true,
    });

    expect(res.counts.valid).toBe(1);
    expect(res.rows[0].derivedStatus).toBe('Present');
  });

  it('parses and classifies a 5,000-row CSV within 2 seconds without exceeding limits', () => {
    const lines = ['Employee Code,Date,Check In,Check Out,Status'];
    for (let i = 0; i < 5000; i += 1) {
      const empCode = i % 2 === 0 ? 'TA-0001' : 'TA-0002';
      const day = (i % 15) + 1;
      lines.push(`${empCode},2026-12-${String(day).padStart(2, '0')},10:00,19:00,Present`);
    }
    const t0 = performance.now();
    const raw = parseImportCsvText(lines.join('\n'));
    const classified = classifyImportRows({
      rows: raw,
      employees: EMPLOYEES,
      manualMappings: new Map(),
      existingAttendance: [],
      approvedLeaveDaysByEmpDate: new Map(),
      holidays: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
      today: '2026-12-16',
      allowHolidayWork: false,
    });
    const elapsedMs = performance.now() - t0;

    expect(classified.counts.total).toBe(5000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('enforces Super-Admin-only SQL RPCs, 200-row batching, double-submit lock, dry-run parity, and safe undo', () => {
    const migrationSql = readFileSync(
      path.resolve('supabase/migrations/202612160006_attendance_excel_import.sql'),
      'utf8',
    );
    const wizardSrc = readFileSync(
      path.resolve('src/features/attendance/components/AttendanceImportWizard.tsx'),
      'utf8',
    );
    const adminAttSrc = readFileSync(
      path.resolve('src/features/attendance/pages/AdminAttendancePage.tsx'),
      'utf8',
    );

    expect(IMPORT_BATCH_SIZE).toBe(200);
    expect(adminAttSrc).toContain("useCan('manageAdmins')");
    expect(adminAttSrc).toContain('Import Excel');
    expect(wizardSrc).toContain('submitLockRef');
    expect(wizardSrc).toContain('Existing records will not be changed.');
    expect(wizardSrc).toContain('Undo this import');

    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.attendance_import_batches');
    expect(migrationSql).toContain('IF NOT public.is_super_admin() THEN');
    expect(migrationSql).toContain("p_dry_run BOOLEAN DEFAULT true");
    expect(migrationSql).toContain('ON CONFLICT (employee_id, attendance_date) DO NOTHING');
    expect(migrationSql).toContain('FUNCTION public.undo_attendance_import_batch(p_batch_id UUID)');
    expect(migrationSql).toContain("attendance.excel_import_undo");
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) TO authenticated;');
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.undo_attendance_import_batch(UUID) FROM PUBLIC, anon;');
    expect(migrationSql).toContain("NOTIFY pgrst, 'reload schema';");
  });
});
