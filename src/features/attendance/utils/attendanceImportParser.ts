import { dayType, evaluateDay, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { formatHHmm, isDateKey, istIsoTimestamp } from '@/lib/time';
import { buildCsvContent } from '@/services/reports/exports';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, AttendanceStatus, UserProfile } from '@/types';
import { formatTime } from '@/utils/date';

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;

export const ACCEPTED_IMPORT_COLUMNS = [
  'Employee Code',
  'Employee Name',
  'Date',
  'Check In',
  'Check Out',
  'Status',
  'Remarks',
] as const;

export interface RawImportRow {
  rowNum: number;
  employeeCode: string;
  employeeName: string;
  rawDate: unknown;
  rawCheckIn: unknown;
  rawCheckOut: unknown;
  fileStatus: string;
  remarks: string;
}

export type ImportClassification =
  | 'valid'
  | 'duplicate'
  | 'invalid'
  | 'unmapped'
  | 'holiday_off';

export interface UnmatchedEmployeeEntry {
  key: string;
  employeeCode: string;
  employeeName: string;
  rowCount: number;
  reason: 'missing' | 'ambiguous';
  candidates: Array<{ uid: string; employeeRecordId: string; employeeId: string; name: string }>;
}

export interface ClassifiedImportRow {
  rowNum: number;
  employeeCode: string;
  employeeName: string;
  matchedEmployee: { uid: string; employeeRecordId: string; employeeId: string; name: string } | null;
  attendanceDate: string | null;
  checkInHHmm: string | null;
  checkOutHHmm: string | null;
  clockInAtIso: string | null;
  clockOutAtIso: string | null;
  fileStatus: string;
  derivedStatus: AttendanceStatus | 'Holiday' | 'Week Off' | 'Leave' | 'Absent' | null;
  workingMinutes: number;
  isLate: boolean;
  lateMinutes: number;
  remarks: string;
  classification: ImportClassification;
  reason: string;
  warning: string | null;
  existingClockInText?: string;
  existingClockOutText?: string;
}

export interface ImportSummaryCounts {
  total: number;
  valid: number;
  duplicate: number;
  invalid: number;
  unmapped: number;
  holidayOff: number;
}

/** Normalizes employee names cleanly for exact matching (ignores case, spacing, and punctuation). */
export function normalizeEmployeeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function employeeMatchKey(employeeCode: string, employeeName: string): string {
  return `${employeeCode.trim().toUpperCase()}|${normalizeEmployeeName(employeeName)}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Strictly parses dates from ExcelJS cell values or strings:
 * - Real JS Date (from ExcelJS UTC date cells)
 * - Excel numeric serial (days since 1899-12-30)
 * - YYYY-MM-DD
 * - DD/MM/YYYY and DD-MM-YYYY
 * Rejects ambiguous or MM/DD/YYYY dates cleanly without guessing.
 */
export function parseStrictImportDate(raw: unknown): { dateKey: string | null; error: string | null } {
  if (raw === null || raw === undefined || raw === '') {
    return { dateKey: null, error: 'Date is required.' };
  }

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return { dateKey: null, error: 'Invalid Excel date value.' };
    const key = `${raw.getUTCFullYear()}-${pad2(raw.getUTCMonth() + 1)}-${pad2(raw.getUTCDate())}`;
    return isDateKey(key) ? { dateKey: key, error: null } : { dateKey: null, error: 'Invalid Excel date value.' };
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1 && raw < 100000) {
    const excelEpochMs = Date.UTC(1899, 11, 30);
    const dt = new Date(excelEpochMs + Math.floor(raw) * 86_400_000);
    const key = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    return isDateKey(key) ? { dateKey: key, error: null } : { dateKey: null, error: 'Invalid Excel serial date.' };
  }

  const text = String(raw).trim();
  if (!text) return { dateKey: null, error: 'Date is required.' };

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return isDateKey(text)
      ? { dateKey: text, error: null }
      : { dateKey: null, error: `Invalid calendar date "${text}".` };
  }

  const dmy = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[3]);
    const year = Number(dmy[4]);
    const candidate = `${year}-${pad2(month)}-${pad2(day)}`;
    if (!isDateKey(candidate)) {
      return {
        dateKey: null,
        error: `Invalid date "${text}". Use YYYY-MM-DD or DD/MM/YYYY (MM/DD/YYYY is not accepted).`,
      };
    }
    return { dateKey: candidate, error: null };
  }

  return {
    dateKey: null,
    error: `Unsupported date format "${text}". Use DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, or a real Excel date.`,
  };
}

/**
 * Strictly parses time values from ExcelJS (Date / fraction of day) or strings:
 * Accepts "9:58", "09:58", "9:58 AM", "21:05".
 */
export function parseStrictImportTime(raw: unknown): { hhmm: string | null; error: string | null } {
  if (raw === null || raw === undefined || raw === '') {
    return { hhmm: null, error: null };
  }

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return { hhmm: null, error: 'Invalid Excel time value.' };
    const totalMinutes = Math.round((raw.getUTCHours() * 3600 + raw.getUTCMinutes() * 60 + raw.getUTCSeconds()) / 60);
    const bounded = ((totalMinutes % 1440) + 1440) % 1440;
    return { hhmm: formatHHmm(bounded), error: null };
  }

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 0 && raw < 1) {
      const totalMinutes = Math.round(raw * 1440) % 1440;
      return { hhmm: formatHHmm(totalMinutes), error: null };
    }
    return { hhmm: null, error: `Invalid numeric time "${raw}".` };
  }

  const text = String(raw).trim();
  if (!text || text === '—' || text === '-') return { hhmm: null, error: null };

  const m12 = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i.exec(text);
  if (m12) {
    const h = Number(m12[1]);
    const min = Number(m12[2]);
    const period = m12[3].toUpperCase();
    if (h < 1 || h > 12 || min < 0 || min > 59) {
      return { hhmm: null, error: `Invalid 12-hour time "${text}".` };
    }
    let h24 = h % 12;
    if (period === 'PM') h24 += 12;
    return { hhmm: `${pad2(h24)}:${pad2(min)}`, error: null };
  }

  const m24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) {
      return { hhmm: null, error: `Invalid 24-hour time "${text}".` };
    }
    return { hhmm: `${pad2(h)}:${pad2(min)}`, error: null };
  }

  return { hhmm: null, error: `Invalid time format "${text}". Use HH:mm or hh:mm AM/PM.` };
}

function splitCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function mapHeaderColumns(headers: unknown[]): Record<string, number> {
  const normalized = headers.map((h) =>
    String(h ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, ''),
  );

  const find = (aliases: string[]): number =>
    normalized.findIndex((h) => aliases.includes(h)) >= 0
      ? normalized.findIndex((h) => aliases.includes(h))
      : normalized.findIndex((h) => aliases.some((a) => h.includes(a)));

  return {
    employeeCode: find(['employee_code', 'emp_code', 'employee_id', 'emp_id', 'code']),
    employeeName: find(['employee_name', 'full_name', 'employee', 'name']),
    date: find(['attendance_date', 'date']),
    checkIn: find(['check_in', 'clock_in', 'in_time', 'in']),
    checkOut: find(['check_out', 'clock_out', 'out_time', 'out']),
    status: find(['status']),
    remarks: find(['remarks', 'remark', 'note', 'notes']),
  };
}

/** Parses UTF-8 CSV (handles optional BOM and quoted commas). */
export function parseImportCsvText(csvText: string): RawImportRow[] {
  const clean = csvText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean.split('\n').filter((line) => line.trim().length > 0);
  if (!lines.length) throw new Error('The CSV file is empty.');

  const headerCells = splitCsvRow(lines[0]);
  const cols = mapHeaderColumns(headerCells);
  if (cols.date < 0 || (cols.employeeCode < 0 && cols.employeeName < 0)) {
    throw new Error(
      'Missing required column headers. Include Employee Code (or Employee Name), Date, Check In, and Check Out.',
    );
  }

  const dataLines = lines.length - 1;
  if (dataLines > MAX_IMPORT_ROWS) {
    throw new Error(`File has ${dataLines} rows, which exceeds the ${MAX_IMPORT_ROWS.toLocaleString()} row limit.`);
  }
  if (dataLines === 0) {
    throw new Error('The file contains headers only and no attendance rows.');
  }

  const rows: RawImportRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvRow(lines[i]);
    if (cells.every((c) => !c)) continue;
    rows.push({
      rowNum: i + 1,
      employeeCode: cols.employeeCode >= 0 ? (cells[cols.employeeCode] ?? '').trim() : '',
      employeeName: cols.employeeName >= 0 ? (cells[cols.employeeName] ?? '').trim() : '',
      rawDate: cols.date >= 0 ? cells[cols.date] ?? '' : '',
      rawCheckIn: cols.checkIn >= 0 ? cells[cols.checkIn] ?? '' : '',
      rawCheckOut: cols.checkOut >= 0 ? cells[cols.checkOut] ?? '' : '',
      fileStatus: cols.status >= 0 ? (cells[cols.status] ?? '').trim() : '',
      remarks: cols.remarks >= 0 ? (cells[cols.remarks] ?? '').trim() : '',
    });
  }
  return rows;
}

function unwrapExcelCell(value: unknown): unknown {
  if (value === null || value === undefined) return '';
  if (value instanceof Date || typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'object') {
    const obj = value as { result?: unknown; text?: string; richText?: Array<{ text: string }> };
    if (obj.result !== undefined) return obj.result;
    if (typeof obj.text === 'string') return obj.text;
    if (Array.isArray(obj.richText)) return obj.richText.map((r) => r.text).join('');
  }
  return String(value);
}

/** Parses `.xlsx` or `.csv` uploads cleanly in memory via ExcelJS / RFC-4180 CSV. */
export async function parseImportFile(file: File): Promise<RawImportRow[]> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error('File size exceeds the 5 MB limit.');
  }
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.xlsx') && !lower.endsWith('.csv')) {
    throw new Error('Upload a valid .xlsx or .csv file.');
  }
  if (lower.endsWith('.csv')) {
    const text = await file.text();
    return parseImportCsvText(text);
  }

  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const buffer = await file.arrayBuffer();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2) {
    throw new Error('Excel sheet has no data rows.');
  }

  const headerRow = sheet.getRow(1);
  const headers: unknown[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber - 1] = unwrapExcelCell(cell.value);
  });

  const cols = mapHeaderColumns(headers);
  if (cols.date < 0 || (cols.employeeCode < 0 && cols.employeeName < 0)) {
    throw new Error(
      'Missing required columns. Expected Employee Code (or Employee Name), Date, Check In, and Check Out.',
    );
  }

  const rows: RawImportRow[] = [];
  for (let rIdx = 2; rIdx <= sheet.rowCount; rIdx += 1) {
    const row = sheet.getRow(rIdx);
    const getCol = (idx: number): unknown => (idx >= 0 ? unwrapExcelCell(row.getCell(idx + 1).value) : '');

    const employeeCode = String(getCol(cols.employeeCode) ?? '').trim();
    const employeeName = String(getCol(cols.employeeName) ?? '').trim();
    const rawDate = getCol(cols.date);
    const rawCheckIn = getCol(cols.checkIn);
    const rawCheckOut = getCol(cols.checkOut);
    const fileStatus = String(getCol(cols.status) ?? '').trim();
    const remarks = String(getCol(cols.remarks) ?? '').trim();

    if (!employeeCode && !employeeName && !rawDate && !rawCheckIn && !rawCheckOut && !fileStatus) {
      continue;
    }

    rows.push({
      rowNum: rIdx,
      employeeCode,
      employeeName,
      rawDate,
      rawCheckIn,
      rawCheckOut,
      fileStatus,
      remarks,
    });
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new Error(`File exceeds the ${MAX_IMPORT_ROWS.toLocaleString()} row limit.`);
    }
  }

  if (rows.length === 0) {
    throw new Error('The Excel file contains headers only and no attendance rows.');
  }
  return rows;
}

export interface EmployeeMatcher {
  byCode: Map<string, UserProfile>;
  byNormalizedName: Map<string, UserProfile[]>;
  byRecordId: Map<string, UserProfile>;
}

export function buildEmployeeMatcher(employees: UserProfile[]): EmployeeMatcher {
  const byCode = new Map<string, UserProfile>();
  const byNormalizedName = new Map<string, UserProfile[]>();
  const byRecordId = new Map<string, UserProfile>();

  for (const emp of employees) {
    if (emp.role !== 'employee') continue;
    const recId = emp.employeeRecordId ?? emp.uid;
    byRecordId.set(recId, emp);
    if (emp.employeeId) {
      byCode.set(emp.employeeId.trim().toUpperCase(), emp);
    }
    const norm = normalizeEmployeeName(emp.name);
    if (norm) {
      const list = byNormalizedName.get(norm) ?? [];
      list.push(emp);
      byNormalizedName.set(norm, list);
    }
  }
  return { byCode, byNormalizedName, byRecordId };
}

/**
 * Matches a row strictly: Employee Code exact first, then exact normalized name (zero fuzzy matching).
 * Ambiguous duplicate names or missing matches return explicit diagnostics for manual Step 2 mapping.
 */
export function resolveEmployeeForRow(
  row: Pick<RawImportRow, 'employeeCode' | 'employeeName'>,
  matcher: EmployeeMatcher,
  manualMappings: ReadonlyMap<string, string>,
): {
  matched: { uid: string; employeeRecordId: string; employeeId: string; name: string } | null;
  issue: { reason: 'missing' | 'ambiguous'; candidates: UserProfile[] } | null;
} {
  const key = employeeMatchKey(row.employeeCode, row.employeeName);
  const manual = manualMappings.get(key);
  if (manual === '__SKIP__') {
    return { matched: null, issue: { reason: 'missing', candidates: [] } };
  }
  if (manual) {
    const emp = matcher.byRecordId.get(manual);
    if (emp) {
      return {
        matched: {
          uid: emp.uid,
          employeeRecordId: emp.employeeRecordId ?? emp.uid,
          employeeId: emp.employeeId,
          name: emp.name,
        },
        issue: null,
      };
    }
  }

  const code = row.employeeCode.trim().toUpperCase();
  if (code) {
    const byCodeHit = matcher.byCode.get(code);
    if (byCodeHit) {
      return {
        matched: {
          uid: byCodeHit.uid,
          employeeRecordId: byCodeHit.employeeRecordId ?? byCodeHit.uid,
          employeeId: byCodeHit.employeeId,
          name: byCodeHit.name,
        },
        issue: null,
      };
    }
  }

  const normName = normalizeEmployeeName(row.employeeName);
  if (normName) {
    const hits = matcher.byNormalizedName.get(normName) ?? [];
    if (hits.length === 1) {
      const emp = hits[0];
      return {
        matched: {
          uid: emp.uid,
          employeeRecordId: emp.employeeRecordId ?? emp.uid,
          employeeId: emp.employeeId,
          name: emp.name,
        },
        issue: null,
      };
    }
    if (hits.length > 1) {
      return { matched: null, issue: { reason: 'ambiguous', candidates: hits } };
    }
  }

  return { matched: null, issue: { reason: 'missing', candidates: [] } };
}

export function collectUnmatchedEmployees(
  rows: RawImportRow[],
  employees: UserProfile[],
  manualMappings: ReadonlyMap<string, string>,
): UnmatchedEmployeeEntry[] {
  const matcher = buildEmployeeMatcher(employees);
  const emptyMap = new Map<string, string>();
  const map = new Map<string, UnmatchedEmployeeEntry>();

  for (const row of rows) {
    const auto = resolveEmployeeForRow(row, matcher, emptyMap);
    if (auto.matched) continue;
    const key = employeeMatchKey(row.employeeCode, row.employeeName);
    // Keep entries even if currently skipped/mapped so the user can change mappings in Step 2.
    void manualMappings;
    const existing = map.get(key);
    if (existing) {
      existing.rowCount += 1;
    } else {
      map.set(key, {
        key,
        employeeCode: row.employeeCode,
        employeeName: row.employeeName,
        rowCount: 1,
        reason: auto.issue?.reason ?? 'missing',
        candidates: (auto.issue?.candidates ?? []).map((c) => ({
          uid: c.uid,
          employeeRecordId: c.employeeRecordId ?? c.uid,
          employeeId: c.employeeId,
          name: c.name,
        })),
      });
    }
  }

  return [...map.values()];
}

const ACCEPTED_FILE_STATUSES = new Set([
  '',
  'present',
  'late',
  'half day',
  'absent',
  'leave',
  'on leave',
  'holiday',
  'week off',
  'weekly off',
  'in progress',
  'incomplete',
]);

/**
 * Classifies all parsed rows locally for fast preview (supports 5,000+ rows in milliseconds)
 * using the exact same rules (`dayType`, `evaluateDay`, IST offsets) as the server RPC.
 */
export function classifyImportRows(params: {
  rows: RawImportRow[];
  employees: UserProfile[];
  manualMappings: ReadonlyMap<string, string>;
  existingAttendance: WithId<Attendance>[];
  approvedLeaveDaysByEmpDate: ReadonlyMap<string, string>;
  holidays: HolidayMap;
  config: OfficeConfig;
  today: string;
  allowHolidayWork: boolean;
}): { rows: ClassifiedImportRow[]; counts: ImportSummaryCounts } {
  const {
    rows,
    employees,
    manualMappings,
    existingAttendance,
    approvedLeaveDaysByEmpDate,
    holidays,
    config,
    today,
    allowHolidayWork,
  } = params;

  const matcher = buildEmployeeMatcher(employees);
  const empByUid = new Map(employees.map((e) => [e.uid, e]));
  const existingMap = new Map<string, WithId<Attendance>>();
  for (const a of existingAttendance) {
    existingMap.set(`${a.employeeUid}|${a.attendanceDate}`, a);
  }

  const seenInFile = new Set<string>();
  const out: ClassifiedImportRow[] = [];
  const counts: ImportSummaryCounts = {
    total: rows.length,
    valid: 0,
    duplicate: 0,
    invalid: 0,
    unmapped: 0,
    holidayOff: 0,
  };

  for (const row of rows) {
    const resolved = resolveEmployeeForRow(row, matcher, manualMappings);
    const { dateKey, error: dateError } = parseStrictImportDate(row.rawDate);
    const { hhmm: checkInHHmm, error: inErr } = parseStrictImportTime(row.rawCheckIn);
    const { hhmm: checkOutHHmm, error: outErr } = parseStrictImportTime(row.rawCheckOut);
    const fileStatusNorm = row.fileStatus.trim().toLowerCase();

    const baseRow = {
      rowNum: row.rowNum,
      employeeCode: row.employeeCode,
      employeeName: row.employeeName,
      matchedEmployee: resolved.matched,
      attendanceDate: dateKey,
      checkInHHmm,
      checkOutHHmm,
      clockInAtIso: dateKey && checkInHHmm ? istIsoTimestamp(dateKey, checkInHHmm) : null,
      clockOutAtIso: dateKey && checkOutHHmm ? istIsoTimestamp(dateKey, checkOutHHmm) : null,
      fileStatus: row.fileStatus,
      derivedStatus: null as ClassifiedImportRow['derivedStatus'],
      workingMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      remarks: row.remarks,
      warning: null as string | null,
    };

    if (!resolved.matched) {
      counts.unmapped += 1;
      out.push({
        ...baseRow,
        classification: 'unmapped',
        reason:
          resolved.issue?.reason === 'ambiguous'
            ? `Ambiguous employee name "${row.employeeName}" (${resolved.issue.candidates.length} matches). Select in Map step.`
            : 'Unmatched employee. Map to an employee or skip.',
      });
      continue;
    }

    if (!dateKey || dateError) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        classification: 'invalid',
        reason: dateError ?? 'Invalid date.',
      });
      continue;
    }

    if (dateKey > today) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        classification: 'invalid',
        reason: `Future date (${dateKey}) cannot be imported.`,
      });
      continue;
    }

    if (!ACCEPTED_FILE_STATUSES.has(fileStatusNorm)) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        classification: 'invalid',
        reason: `Unsupported status "${row.fileStatus}". Use Present, Late, Half Day, Absent, Leave, Holiday, or Week Off.`,
      });
      continue;
    }

    if (inErr || outErr) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        classification: 'invalid',
        reason: inErr || outErr || 'Invalid time.',
      });
      continue;
    }

    const empProfile = empByUid.get(resolved.matched.uid);
    let warning: string | null = null;
    if (empProfile?.joiningDate && dateKey < empProfile.joiningDate) {
      warning = `Before joining date (${empProfile.joiningDate}).`;
    }

    const empDateKey = `${resolved.matched.uid}|${dateKey}`;
    if (seenInFile.has(empDateKey)) {
      counts.duplicate += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'duplicate',
        reason: 'Duplicate employee and date inside uploaded file.',
      });
      continue;
    }
    seenInFile.add(empDateKey);

    const existing = existingMap.get(empDateKey);
    if (existing) {
      counts.duplicate += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'duplicate',
        reason: 'Existing attendance record found in database (will not overwrite).',
        existingClockInText: existing.clockInAt ? formatTime(existing.clockInAt) : '—',
        existingClockOutText: existing.clockOutAt ? formatTime(existing.clockOutAt) : '—',
      });
      continue;
    }

    if (approvedLeaveDaysByEmpDate.has(empDateKey)) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'invalid',
        reason: 'Conflicts with approved leave.',
      });
      continue;
    }

    if (fileStatusNorm === 'leave' || fileStatusNorm === 'on leave') {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'invalid',
        reason: 'Leave days must be submitted via Leave Management rather than attendance import.',
      });
      continue;
    }

    const dt = dayType(dateKey, config, holidays);
    if (dt.kind === 'holiday' || fileStatusNorm === 'holiday' || fileStatusNorm === 'week off' || fileStatusNorm === 'weekly off') {
      const canImportWork = allowHolidayWork && ['present', 'late', 'half day'].includes(fileStatusNorm);
      if (!canImportWork) {
        counts.holidayOff += 1;
        out.push({
          ...baseRow,
          warning,
          derivedStatus: dt.kind === 'holiday' && dt.reason === 'weekly' ? 'Week Off' : 'Holiday',
          classification: 'holiday_off',
          reason: dt.kind === 'holiday' ? `Skipped: holiday/off (${dt.name}).` : 'Skipped: holiday/off.',
        });
        continue;
      }
    }

    if (fileStatusNorm === 'absent' && !checkInHHmm && !checkOutHHmm) {
      counts.valid += 1;
      out.push({
        ...baseRow,
        warning,
        derivedStatus: 'Absent',
        classification: 'valid',
        reason: warning ? `Valid (Absent) · ${warning}` : 'Valid (Absent)',
      });
      continue;
    }

    if (!checkInHHmm) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'invalid',
        reason: 'Check In time is required unless Status is Absent, Holiday, or Week Off.',
      });
      continue;
    }

    const inDate = new Date(istIsoTimestamp(dateKey, checkInHHmm));
    const outDate = checkOutHHmm ? new Date(istIsoTimestamp(dateKey, checkOutHHmm)) : null;

    if (!outDate && fileStatusNorm !== 'half day' && fileStatusNorm !== 'in progress' && fileStatusNorm !== 'incomplete') {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'invalid',
        reason: 'Check Out time is required unless Status is Half Day.',
      });
      continue;
    }

    if (outDate && outDate <= inDate) {
      counts.invalid += 1;
      out.push({
        ...baseRow,
        warning,
        classification: 'invalid',
        reason: 'Check Out must be after Check In (overnight shifts crossing midnight are not supported).',
      });
      continue;
    }

    const evaluated = evaluateDay(
      { dateKey, today, record: { clockInAt: inDate, clockOutAt: outDate } },
      config,
      holidays,
    );
    const derivedStatus: AttendanceStatus =
      evaluated.status ?? (outDate ? (evaluated.isLate ? 'Late' : 'Present') : 'Incomplete');

    if (
      fileStatusNorm &&
      fileStatusNorm !== derivedStatus.toLowerCase() &&
      !(fileStatusNorm === 'present' && derivedStatus === 'Late')
    ) {
      const mismatchNote = `File status "${row.fileStatus}" differs from time-derived status "${derivedStatus}".`;
      warning = warning ? `${warning} ${mismatchNote}` : mismatchNote;
    } else if (fileStatusNorm === 'present' && derivedStatus === 'Late') {
      const lateNote = `File says Present, but check-in is +${evaluated.lateMinutes}m late.`;
      warning = warning ? `${warning} ${lateNote}` : lateNote;
    }

    counts.valid += 1;
    out.push({
      ...baseRow,
      warning,
      derivedStatus,
      workingMinutes: evaluated.workingMinutes,
      isLate: evaluated.isLate,
      lateMinutes: evaluated.lateMinutes,
      classification: 'valid',
      reason: warning ? `Valid · ${warning}` : 'Ready to import',
    });
  }

  return { rows: out, counts };
}

/** Builds RFC-4180 CSV content for non-valid rows so admins can fix and re-upload. */
export function buildImportErrorsCsv(rows: ClassifiedImportRow[]): string {
  const issueRows = rows.filter((r) => r.classification !== 'valid');
  return buildCsvContent(issueRows, [
    { header: 'Row', value: (r) => r.rowNum },
    { header: 'Employee Code', value: (r) => r.employeeCode },
    { header: 'Employee Name', value: (r) => r.employeeName },
    { header: 'Date', value: (r) => r.attendanceDate ?? '' },
    { header: 'Check In', value: (r) => r.checkInHHmm ?? '' },
    { header: 'Check Out', value: (r) => r.checkOutHHmm ?? '' },
    { header: 'File Status', value: (r) => r.fileStatus },
    { header: 'Classification', value: (r) => r.classification },
    { header: 'Reason', value: (r) => r.reason },
  ]);
}

/** Downloads a clean `.xlsx` import template via ExcelJS with column headers and accepted-format notes. */
export async function downloadAttendanceImportTemplate(): Promise<void> {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TeamAttend';

  const sheet = workbook.addWorksheet('Attendance Import');
  sheet.addRow([...ACCEPTED_IMPORT_COLUMNS]);
  sheet.getRow(1).font = { bold: true };
  sheet.columns = [
    { width: 16 },
    { width: 24 },
    { width: 14 },
    { width: 12 },
    { width: 12 },
    { width: 14 },
    { width: 28 },
  ];

  const guide = workbook.addWorksheet('Instructions');
  guide.addRow(['Accepted Columns', ...ACCEPTED_IMPORT_COLUMNS]);
  guide.addRow(['Date Formats', 'YYYY-MM-DD (e.g. 2026-12-01), DD/MM/YYYY, DD-MM-YYYY, or Excel dates']);
  guide.addRow(['Time Formats', 'HH:mm (09:58, 21:05), h:mm AM/PM (9:58 AM), or Excel time cells (Asia/Kolkata IST)']);
  guide.addRow(['Statuses', 'Present, Late, Half Day, Absent, Leave, Holiday, Week Off']);
  guide.addRow(['Limits', 'Max 5 MB file size, max 5,000 data rows per import']);

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'teamattend-attendance-import-template.xlsx';
  link.click();
  URL.revokeObjectURL(url);
}
