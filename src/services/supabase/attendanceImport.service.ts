import type { ClassifiedImportRow, ImportSummaryCounts } from '@/features/attendance/utils/attendanceImportParser';
import { monthOfKey } from '@/lib/time';
import { requireSupabase } from './client';
import { toServiceError } from './realtime';

export const IMPORT_BATCH_SIZE = 200;
const DRY_RUN_CHUNK_SIZE = 500;

export interface ImportRpcRowInput {
  rowNum: number;
  employeeId: string;
  attendanceDate: string;
  clockInAt: string | null;
  clockOutAt: string | null;
  fileStatus: string;
}

export interface ServerRowDryRunResult {
  rowNum: number;
  classification: 'valid' | 'duplicate' | 'invalid' | 'unmapped' | 'holiday_off';
  reason: string;
  derivedStatus?: string;
  isLate?: boolean;
  lateMinutes?: number;
  workingMinutes?: number;
  warning?: string | null;
  existingClockInAt?: string | null;
  existingClockOutAt?: string | null;
}

export interface ImportExecutionSummary {
  batchId: string;
  imported: number;
  skippedDuplicates: number;
  invalid: number;
  unmapped: number;
  skippedHolidayOff: number;
  total: number;
  touchedMonths: string[];
  undone?: boolean;
  undoResult?: { deletedCount: number; keptCount: number };
}

function toRpcRowPayload(row: ClassifiedImportRow): ImportRpcRowInput {
  return {
    rowNum: row.rowNum,
    employeeId: row.matchedEmployee?.employeeRecordId ?? '',
    attendanceDate: row.attendanceDate ?? '',
    clockInAt: row.clockInAtIso,
    clockOutAt: row.clockOutAtIso,
    fileStatus: row.fileStatus,
  };
}

/**
 * Runs server-side validation (`p_dry_run = true`) across mapped rows in chunks without writing to Postgres,
 * ensuring the preview classification matches the real commit rules identically.
 */
export async function dryRunAttendanceImport(
  rows: ClassifiedImportRow[],
  fileName: string,
  allowHolidayWork: boolean,
): Promise<Map<number, ServerRowDryRunResult>> {
  const client = requireSupabase();
  const candidates = rows.filter((r) => r.matchedEmployee && r.attendanceDate);
  const byRowNum = new Map<number, ServerRowDryRunResult>();

  for (let i = 0; i < candidates.length; i += DRY_RUN_CHUNK_SIZE) {
    const chunk = candidates.slice(i, i + DRY_RUN_CHUNK_SIZE).map(toRpcRowPayload);
    const { data, error } = await client.rpc('import_historical_attendance', {
      p_batch: chunk,
      p_dry_run: true,
      p_batch_id: null,
      p_file_name: fileName,
      p_allow_holiday_work: allowHolidayWork,
    });
    if (error) throw toServiceError(error, 'Could not validate import preview with server.');
    const payload = (data ?? {}) as { results?: ServerRowDryRunResult[] };
    for (const res of payload.results ?? []) {
      byRowNum.set(res.rowNum, res);
    }
  }

  return byRowNum;
}

/**
 * Commits valid rows in 200-row atomic Postgres batches inside a tracked `attendance_import_batches` record.
 * Every row is re-validated on the server inside `import_historical_attendance(..., p_dry_run = false)`.
 */
export async function commitAttendanceImport(params: {
  allRows: ClassifiedImportRow[];
  counts: ImportSummaryCounts;
  fileName: string;
  allowHolidayWork: boolean;
  onProgress?: (processed: number, total: number) => void;
}): Promise<ImportExecutionSummary> {
  const { allRows, counts, fileName, allowHolidayWork, onProgress } = params;
  const client = requireSupabase();
  const validRows = allRows.filter((r) => r.classification === 'valid' && r.matchedEmployee && r.attendanceDate);

  const { data: batchIdData, error: startErr } = await client.rpc('start_attendance_import_batch', {
    p_file_name: fileName,
    p_row_counts: counts,
  });
  if (startErr || !batchIdData) {
    throw toServiceError(startErr, 'Could not start attendance import batch.');
  }
  const batchId = String(batchIdData);

  let imported = 0;
  let extraDup = 0;
  let extraInvalid = 0;
  let extraHolidayOff = 0;
  const touchedMonthsSet = new Set<string>();

  for (let i = 0; i < validRows.length; i += IMPORT_BATCH_SIZE) {
    const slice = validRows.slice(i, i + IMPORT_BATCH_SIZE);
    const { data, error } = await client.rpc('import_historical_attendance', {
      p_batch: slice.map(toRpcRowPayload),
      p_dry_run: false,
      p_batch_id: batchId,
      p_file_name: fileName,
      p_allow_holiday_work: allowHolidayWork,
    });
    if (error) {
      throw toServiceError(error, `Import failed at batch starting row ${slice[0]?.rowNum ?? i + 1}.`);
    }
    const res = (data ?? {}) as { importedCount?: number; results?: ServerRowDryRunResult[] };
    imported += Number(res.importedCount ?? 0);
    for (const r of res.results ?? []) {
      if (r.classification === 'duplicate') extraDup += 1;
      else if (r.classification === 'invalid') extraInvalid += 1;
      else if (r.classification === 'holiday_off') extraHolidayOff += 1;
    }
    for (const item of slice) {
      if (item.attendanceDate) touchedMonthsSet.add(monthOfKey(item.attendanceDate));
    }
    onProgress?.(Math.min(i + slice.length, validRows.length), validRows.length);
  }

  const finalCounts = {
    total: counts.total,
    imported,
    duplicate: counts.duplicate + extraDup,
    invalid: counts.invalid + extraInvalid,
    unmapped: counts.unmapped,
    holidayOff: counts.holidayOff + extraHolidayOff,
  };

  const { error: finishErr } = await client.rpc('finish_attendance_import_batch', {
    p_batch_id: batchId,
    p_row_counts: finalCounts,
  });
  if (finishErr) {
    throw toServiceError(finishErr, 'Could not finalize attendance import batch.');
  }

  return {
    batchId,
    imported: finalCounts.imported,
    skippedDuplicates: finalCounts.duplicate,
    invalid: finalCounts.invalid,
    unmapped: finalCounts.unmapped,
    skippedHolidayOff: finalCounts.holidayOff,
    total: finalCounts.total,
    touchedMonths: [...touchedMonthsSet].sort(),
  };
}

export async function undoAttendanceImportBatch(
  batchId: string,
): Promise<{ deletedCount: number; keptCount: number }> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('undo_attendance_import_batch', {
    p_batch_id: batchId,
  });
  if (error) throw toServiceError(error, 'Could not undo attendance import batch.');
  const res = (data ?? {}) as { deletedCount?: number; keptCount?: number };
  return {
    deletedCount: Number(res.deletedCount ?? 0),
    keptCount: Number(res.keptCount ?? 0),
  };
}
