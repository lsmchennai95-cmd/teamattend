import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { leaveDatesOf } from '@/lib/normalize';
import { fetchTeamAttendanceRange } from '@/services/supabase/attendance.service';
import {
  commitAttendanceImport,
  dryRunAttendanceImport,
  undoAttendanceImportBatch,
  type ImportExecutionSummary,
} from '@/services/supabase/attendanceImport.service';
import { fetchAllLeave } from '@/services/supabase/leave.service';
import type { UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { invalidateAttendanceCalendarMonths } from '../hooks/useAttendanceCalendarData';
import {
  ACCEPTED_IMPORT_COLUMNS,
  buildImportErrorsCsv,
  classifyImportRows,
  collectUnmatchedEmployees,
  downloadAttendanceImportTemplate,
  MAX_IMPORT_ROWS,
  parseImportFile,
  type ClassifiedImportRow,
  type ImportClassification,
  type ImportSummaryCounts,
  type RawImportRow,
  type UnmatchedEmployeeEntry,
} from '../utils/attendanceImportParser';

type WizardStep = 1 | 2 | 3 | 4;
type PreviewFilter = 'all' | ImportClassification;

const STEP_LABELS: ReadonlyArray<{ step: WizardStep; label: string }> = [
  { step: 1, label: 'Upload' },
  { step: 2, label: 'Map' },
  { step: 3, label: 'Preview' },
  { step: 4, label: 'Done' },
];

const BADGE_BY_CLASS: Record<
  ImportClassification,
  { label: string; tone: 'green' | 'orange' | 'danger' | 'grey' | 'blue' }
> = {
  valid: { label: 'Valid', tone: 'green' },
  duplicate: { label: 'Duplicate', tone: 'blue' },
  invalid: { label: 'Invalid', tone: 'danger' },
  unmapped: { label: 'Unmapped', tone: 'orange' },
  holiday_off: { label: 'Holiday/Off', tone: 'grey' },
};

const MAX_RENDERED_PREVIEW_ROWS = 300;

export function AttendanceImportWizard({
  open,
  employees,
  onClose,
  onImported,
  onViewImportedRange,
}: {
  open: boolean;
  employees: UserProfile[];
  onClose: () => void;
  onImported: () => void;
  onViewImportedRange: (firstDate: string, lastDate: string) => void;
}) {
  const { notify } = useToast();
  const { config, holidays } = useOfficeConfig();
  const today = useOfficeToday();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitLockRef = useRef(false);

  const [step, setStep] = useState<WizardStep>(1);
  const [dragActive, setDragActive] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [fileName, setFileName] = useState('');
  const [rawRows, setRawRows] = useState<RawImportRow[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);

  // Scoped strictly to the current import session (never saved permanently).
  const [manualMappings, setManualMappings] = useState<Map<string, string>>(new Map());
  const [mapSearches, setMapSearches] = useState<Map<string, string>>(new Map());
  const [allowHolidayWork, setAllowHolidayWork] = useState(false);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewRows, setPreviewRows] = useState<ClassifiedImportRow[]>([]);
  const [previewCounts, setPreviewCounts] = useState<ImportSummaryCounts>({
    total: 0,
    valid: 0,
    duplicate: 0,
    invalid: 0,
    unmapped: 0,
    holidayOff: 0,
  });
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportExecutionSummary | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);

  const activeEmployees = useMemo(
    () => employees.filter((e) => e.role === 'employee').sort((a, b) => a.name.localeCompare(b.name)),
    [employees],
  );

  const unmatchedList = useMemo<UnmatchedEmployeeEntry[]>(
    () => collectUnmatchedEmployees(rawRows, activeEmployees, manualMappings),
    [rawRows, activeEmployees, manualMappings],
  );

  const resetAll = () => {
    setStep(1);
    setDragActive(false);
    setParsing(false);
    setFileName('');
    setRawRows([]);
    setParseError(null);
    setManualMappings(new Map());
    setMapSearches(new Map());
    setAllowHolidayWork(false);
    setPreviewRows([]);
    setPreviewCounts({ total: 0, valid: 0, duplicate: 0, invalid: 0, unmapped: 0, holidayOff: 0 });
    setPreviewFilter('all');
    setPreviewError(null);
    setConfirmOpen(false);
    setImporting(false);
    setImportProgress(null);
    setImportError(null);
    setSummary(null);
    setUndoBusy(false);
    submitLockRef.current = false;
  };

  useEffect(() => {
    if (!open) {
      resetAll();
    }
  }, [open]);

  const handleSelectedFile = async (file: File) => {
    setParseError(null);
    setParsing(true);
    try {
      const parsed = await parseImportFile(file);
      setFileName(file.name);
      setRawRows(parsed);
      setManualMappings(new Map());
      setMapSearches(new Map());
      const unmatched = collectUnmatchedEmployees(parsed, activeEmployees, new Map());
      if (unmatched.length > 0) {
        setStep(2);
      } else {
        setStep(2);
      }
    } catch (e) {
      setParseError(toErrorMessage(e, 'Could not read the selected file.'));
    } finally {
      setParsing(false);
    }
  };

  const onFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await handleSelectedFile(file);
    e.target.value = '';
  };

  const onDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) await handleSelectedFile(file);
  };

  const runPreview = async () => {
    if (!rawRows.length) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const localFirst = classifyImportRows({
        rows: rawRows,
        employees: activeEmployees,
        manualMappings,
        existingAttendance: [],
        approvedLeaveDaysByEmpDate: new Map(),
        holidays,
        config,
        today,
        allowHolidayWork,
      });

      const validDates = localFirst.rows
        .map((r) => r.attendanceDate)
        .filter((d): d is string => Boolean(d))
        .sort();
      const minDate = validDates[0] ?? today;
      const maxDate = validDates[validDates.length - 1] ?? today;

      const [existingAtt, allLeaves] = await Promise.all([
        fetchTeamAttendanceRange(minDate, maxDate),
        fetchAllLeave(),
      ]);

      const approvedLeaveMap = new Map<string, string>();
      for (const l of allLeaves) {
        if (l.status !== 'approved' && l.status !== 'recorded') continue;
        for (const d of leaveDatesOf(l)) {
          approvedLeaveMap.set(`${l.employeeUid}|${d}`, l.status);
        }
      }

      const clientClassified = classifyImportRows({
        rows: rawRows,
        employees: activeEmployees,
        manualMappings,
        existingAttendance: existingAtt,
        approvedLeaveDaysByEmpDate: approvedLeaveMap,
        holidays,
        config,
        today,
        allowHolidayWork,
      });

      // Authoritative server dry-run: ensures Preview matches the exact Postgres import validation rules.
      const serverResults = await dryRunAttendanceImport(
        clientClassified.rows,
        fileName || 'attendance-import.xlsx',
        allowHolidayWork,
      );

      const mergedCounts: ImportSummaryCounts = {
        total: clientClassified.rows.length,
        valid: 0,
        duplicate: 0,
        invalid: 0,
        unmapped: 0,
        holidayOff: 0,
      };

      const mergedRows = clientClassified.rows.map((row) => {
        const srv = serverResults.get(row.rowNum);
        const finalClass = srv ? srv.classification : row.classification;
        if (finalClass === 'valid') mergedCounts.valid += 1;
        else if (finalClass === 'duplicate') mergedCounts.duplicate += 1;
        else if (finalClass === 'invalid') mergedCounts.invalid += 1;
        else if (finalClass === 'unmapped') mergedCounts.unmapped += 1;
        else mergedCounts.holidayOff += 1;

        if (!srv) return row;
        return {
          ...row,
          classification: srv.classification,
          reason: srv.reason || row.reason,
          derivedStatus: (srv.derivedStatus as ClassifiedImportRow['derivedStatus']) ?? row.derivedStatus,
          isLate: srv.isLate ?? row.isLate,
          lateMinutes: srv.lateMinutes ?? row.lateMinutes,
          workingMinutes: srv.workingMinutes ?? row.workingMinutes,
          warning: srv.warning ?? row.warning,
        };
      });

      setPreviewRows(mergedRows);
      setPreviewCounts(mergedCounts);
    } catch (e) {
      setPreviewError(toErrorMessage(e, 'Could not build server-validated preview.'));
    } finally {
      setPreviewLoading(false);
    }
  };

  useEffect(() => {
    if (step === 3 && open && rawRows.length > 0) {
      void runPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, allowHolidayWork]);

  const executeImport = async () => {
    if (submitLockRef.current || importing) return;
    submitLockRef.current = true;
    setImporting(true);
    setImportError(null);
    setImportProgress({ done: 0, total: previewCounts.valid });

    try {
      const result = await commitAttendanceImport({
        allRows: previewRows,
        counts: previewCounts,
        fileName: fileName || 'attendance-import.xlsx',
        allowHolidayWork,
        onProgress: (done, total) => setImportProgress({ done, total }),
      });
      setConfirmOpen(false);
      setSummary(result);
      setStep(4);
      invalidateAttendanceCalendarMonths(result.touchedMonths);
      onImported();
      notify(`Imported ${result.imported} attendance record(s).`);
    } catch (e) {
      setImportError(toErrorMessage(e, 'Import failed.'));
    } finally {
      submitLockRef.current = false;
      setImporting(false);
    }
  };

  const handleUndo = async () => {
    if (!summary || summary.undone || undoBusy) return;
    setUndoBusy(true);
    try {
      const res = await undoAttendanceImportBatch(summary.batchId);
      setSummary({ ...summary, undone: true, undoResult: res });
      invalidateAttendanceCalendarMonths(summary.touchedMonths);
      onImported();
      notify(
        res.keptCount > 0
          ? `Removed ${res.deletedCount} imported row(s); kept ${res.keptCount} edited or closed row(s).`
          : `Undid import: removed ${res.deletedCount} record(s).`,
      );
    } catch (e) {
      notify(toErrorMessage(e, 'Could not undo this import.'), 'error');
    } finally {
      setUndoBusy(false);
    }
  };

  const handleDownloadErrors = () => {
    const csv = buildImportErrorsCsv(previewRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendance-import-errors-${today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredPreview = useMemo(() => {
    const list =
      previewFilter === 'all' ? previewRows : previewRows.filter((r) => r.classification === previewFilter);
    return {
      total: list.length,
      visible: list.slice(0, MAX_RENDERED_PREVIEW_ROWS),
    };
  }, [previewRows, previewFilter]);

  const importedDateBounds = useMemo(() => {
    const validDates = previewRows
      .filter((r) => r.classification === 'valid' && r.attendanceDate)
      .map((r) => r.attendanceDate!)
      .sort();
    return validDates.length ? { first: validDates[0], last: validDates[validDates.length - 1] } : null;
  }, [previewRows]);

  const nonValidCount =
    previewCounts.duplicate + previewCounts.invalid + previewCounts.unmapped + previewCounts.holidayOff;

  return (
    <>
      <Dialog
        open={open}
        variant="drawer"
        wide
        title="Import Historical Attendance"
        description="Super Admin bulk import into Attendance with server-side validation and audit batching."
        onClose={() => {
          if (!importing && !undoBusy) onClose();
        }}
        footer={
          <div className="ta-import-footer">
            {step === 2 && (
              <>
                <button type="button" className="btn ghost" onClick={() => setStep(1)}>
                  Back
                </button>
                <button type="button" className="btn primary" onClick={() => setStep(3)}>
                  Continue to Preview
                </button>
              </>
            )}

            {step === 3 && (
              <>
                <button type="button" className="btn ghost" disabled={importing} onClick={() => setStep(2)}>
                  Back to Map
                </button>
                {nonValidCount > 0 && (
                  <button type="button" className="btn ghost" onClick={handleDownloadErrors}>
                    <Download size={15} aria-hidden="true" /> Download errors CSV ({nonValidCount})
                  </button>
                )}
                <button
                  type="button"
                  className="btn primary"
                  disabled={previewLoading || previewCounts.valid === 0 || importing}
                  onClick={() => setConfirmOpen(true)}
                >
                  Import {previewCounts.valid} Valid Record{previewCounts.valid === 1 ? '' : 's'}
                </button>
              </>
            )}

            {step === 4 && summary && (
              <>
                {!summary.undone && summary.imported > 0 && (
                  <button type="button" className="btn ghost" disabled={undoBusy} onClick={() => void handleUndo()}>
                    <RotateCcw size={15} aria-hidden="true" /> {undoBusy ? 'Undoing…' : 'Undo this import'}
                  </button>
                )}
                {importedDateBounds && !summary.undone && (
                  <button
                    type="button"
                    className="btn subtle"
                    onClick={() => {
                      onViewImportedRange(importedDateBounds.first, importedDateBounds.last);
                      onClose();
                    }}
                  >
                    View imported rows
                  </button>
                )}
                <button type="button" className="btn primary" onClick={onClose}>
                  Close
                </button>
              </>
            )}
          </div>
        }
      >
        <div className="ta-import-wizard">
          <ol className="ta-import-steps" aria-label="Import progress">
            {STEP_LABELS.map((item) => {
              const active = step === item.step;
              const done = step > item.step;
              return (
                <li
                  key={item.step}
                  className={`ta-import-step ${active ? 'is-active' : ''} ${done ? 'is-done' : ''}`}
                >
                  <span className="ta-import-step-num">{done ? '✓' : item.step}</span>
                  <span>{item.label}</span>
                </li>
              );
            })}
          </ol>

          {step === 1 && (
            <div className="ta-import-panel">
              <div
                className={`ta-import-dropzone ${dragActive ? 'is-drag' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => void onDrop(e)}
              >
                <Upload size={28} aria-hidden="true" className="ta-import-drop-ico" />
                <strong>Drop your .xlsx or .csv file here</strong>
                <p>Maximum 5 MB · Up to {MAX_IMPORT_ROWS.toLocaleString()} attendance rows</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  hidden
                  onChange={(e) => void onFileInputChange(e)}
                />
                <div className="action-row" style={{ gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={parsing}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileSpreadsheet size={16} aria-hidden="true" /> {parsing ? 'Reading file…' : 'Choose file'}
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void downloadAttendanceImportTemplate()}
                  >
                    <Download size={15} aria-hidden="true" /> Download template
                  </button>
                </div>
              </div>

              <div className="ta-import-spec-card">
                <h3>Accepted columns</h3>
                <p>{ACCEPTED_IMPORT_COLUMNS.join(' · ')}</p>
                <ul>
                  <li>Dates: Excel date values, YYYY-MM-DD, DD/MM/YYYY, or DD-MM-YYYY (IST)</li>
                  <li>Times: Excel time values, 09:58, 9:58 AM, or 21:05 (IST)</li>
                  <li>Statuses: Present, Late, Half Day, Absent, Leave, Holiday, Week Off</li>
                </ul>
                <p className="ta-import-privacy">
                  Your file stays local in the browser during mapping and is sent directly to the TeamAttend import
                  endpoint only—never uploaded elsewhere.
                </p>
              </div>

              {parseError && <Alert tone="error">{parseError}</Alert>}
            </div>
          )}

          {step === 2 && (
            <div className="ta-import-panel">
              <div className="ta-import-file-meta">
                <span>
                  Loaded <strong>{fileName}</strong> ({rawRows.length.toLocaleString()} rows)
                </span>
                <button type="button" className="btn ghost" onClick={() => setStep(1)}>
                  Change file
                </button>
              </div>

              {unmatchedList.length === 0 ? (
                <Alert tone="success">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={16} aria-hidden="true" />
                    All employees matched automatically by Employee Code or exact name.
                  </span>
                </Alert>
              ) : (
                <div className="ta-import-map-list">
                  <p className="leave-footnote">
                    Match unmatched or duplicate-named entries below for this import only (not persisted), or choose
                    Skip.
                  </p>
                  {unmatchedList.map((entry) => {
                    const search = (mapSearches.get(entry.key) ?? '').trim().toLowerCase();
                    const pool = entry.candidates.length > 0 ? entry.candidates : activeEmployees;
                    const filteredOptions = search
                      ? activeEmployees.filter(
                          (e) =>
                            e.name.toLowerCase().includes(search) || e.employeeId.toLowerCase().includes(search),
                        )
                      : pool;
                    const selectedVal = manualMappings.get(entry.key) ?? '__SKIP__';

                    return (
                      <div key={entry.key} className="ta-import-map-row">
                        <div className="ta-import-map-info">
                          <strong>{entry.employeeName || entry.employeeCode || 'Unnamed employee'}</strong>
                          <span>
                            {entry.employeeCode ? `Code: ${entry.employeeCode} · ` : ''}
                            {entry.rowCount} row{entry.rowCount === 1 ? '' : 's'} ·{' '}
                            {entry.reason === 'ambiguous' ? 'Multiple name matches' : 'No exact match'}
                          </span>
                        </div>
                        <div className="ta-import-map-controls">
                          <input
                            type="search"
                            placeholder="Filter employees…"
                            aria-label={`Search employee match for ${entry.employeeName || entry.employeeCode}`}
                            value={mapSearches.get(entry.key) ?? ''}
                            onChange={(e) => {
                              const next = new Map(mapSearches);
                              next.set(entry.key, e.target.value);
                              setMapSearches(next);
                            }}
                          />
                          <select
                            aria-label={`Map ${entry.employeeName || entry.employeeCode} to employee`}
                            value={selectedVal}
                            onChange={(e) => {
                              const next = new Map(manualMappings);
                              next.set(entry.key, e.target.value);
                              setManualMappings(next);
                            }}
                          >
                            <option value="__SKIP__">Skip this employee</option>
                            {filteredOptions.map((opt) => (
                              <option
                                key={'employeeRecordId' in opt && opt.employeeRecordId ? opt.employeeRecordId : opt.uid}
                                value={'employeeRecordId' in opt && opt.employeeRecordId ? opt.employeeRecordId : opt.uid}
                              >
                                {opt.name} ({opt.employeeId})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <label className="ta-import-toggle">
                <input
                  type="checkbox"
                  checked={allowHolidayWork}
                  onChange={(e) => setAllowHolidayWork(e.target.checked)}
                />
                <span>Import work done on holidays / weekly offs (only when file Status is Present)</span>
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="ta-import-panel">
              <div className="ta-import-filter-chips" role="tablist" aria-label="Filter preview rows">
                {(
                  [
                    { id: 'all', label: `All (${previewCounts.total})` },
                    { id: 'valid', label: `Valid (${previewCounts.valid})` },
                    { id: 'duplicate', label: `Duplicate (${previewCounts.duplicate})` },
                    { id: 'invalid', label: `Invalid (${previewCounts.invalid})` },
                    { id: 'unmapped', label: `Unmapped (${previewCounts.unmapped})` },
                    { id: 'holiday_off', label: `Holiday/Off (${previewCounts.holidayOff})` },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    role="tab"
                    aria-selected={previewFilter === chip.id}
                    className={`ta-import-chip ${previewFilter === chip.id ? 'is-active' : ''}`}
                    onClick={() => setPreviewFilter(chip.id)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <label className="ta-import-toggle">
                <input
                  type="checkbox"
                  checked={allowHolidayWork}
                  onChange={(e) => setAllowHolidayWork(e.target.checked)}
                />
                <span>Import work done on holidays / weekly offs</span>
              </label>

              {previewError && (
                <Alert tone="error">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <span>{previewError}</span>
                    <button type="button" className="btn subtle" onClick={() => void runPreview()}>
                      Retry
                    </button>
                  </div>
                </Alert>
              )}

              {previewLoading ? (
                <p className="leave-footnote">Validating rows against database rules and holidays…</p>
              ) : (
                <>
                  {filteredPreview.total > MAX_RENDERED_PREVIEW_ROWS && (
                    <p className="leave-footnote">
                      Showing first {MAX_RENDERED_PREVIEW_ROWS} of {filteredPreview.total.toLocaleString()} matching
                      rows. All valid rows will still be imported.
                    </p>
                  )}
                  <div className="ta-import-table-wrap">
                    <table className="ta-import-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Employee</th>
                          <th>Date</th>
                          <th>Times (IST)</th>
                          <th>Derived</th>
                          <th>Result</th>
                          <th>Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPreview.visible.map((r) => {
                          const badge = BADGE_BY_CLASS[r.classification];
                          return (
                            <tr key={`${r.rowNum}-${r.employeeName}`}>
                              <td>{r.rowNum}</td>
                              <td>
                                <div>{r.matchedEmployee?.name || r.employeeName || '—'}</div>
                                <div className="table-note">
                                  {r.matchedEmployee?.employeeId || r.employeeCode || ''}
                                </div>
                              </td>
                              <td>{r.attendanceDate ?? String(r.employeeCode ? 'Invalid' : '—')}</td>
                              <td>
                                <div>
                                  {r.checkInHHmm ?? '—'} – {r.checkOutHHmm ?? '—'}
                                </div>
                                {r.classification === 'duplicate' && r.existingClockInText && (
                                  <div className="table-note">
                                    Existing: {r.existingClockInText} – {r.existingClockOutText}
                                  </div>
                                )}
                              </td>
                              <td>{r.derivedStatus ?? (r.fileStatus || '—')}</td>
                              <td>
                                <Badge tone={badge.tone}>{badge.label}</Badge>
                              </td>
                              <td>{r.reason}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {step === 4 && summary && (
            <div className="ta-import-panel">
              <Alert tone={summary.undone ? 'error' : 'success'}>
                {summary.undone
                  ? `Batch undone: removed ${summary.undoResult?.deletedCount ?? 0} unedited record(s)${
                      (summary.undoResult?.keptCount ?? 0) > 0
                        ? ` (${summary.undoResult?.keptCount} edited/closed record(s) preserved).`
                        : '.'
                    }`
                  : `Import completed: ${summary.imported} attendance record(s) saved.`}
              </Alert>

              <div className="ta-import-done-grid">
                <div>
                  <span>Total rows</span>
                  <strong>{summary.total}</strong>
                </div>
                <div>
                  <span>Imported</span>
                  <strong>{summary.imported}</strong>
                </div>
                <div>
                  <span>Skipped duplicates</span>
                  <strong>{summary.skippedDuplicates}</strong>
                </div>
                <div>
                  <span>Invalid</span>
                  <strong>{summary.invalid}</strong>
                </div>
                <div>
                  <span>Unmapped</span>
                  <strong>{summary.unmapped}</strong>
                </div>
                <div>
                  <span>Skipped holiday/off</span>
                  <strong>{summary.skippedHolidayOff}</strong>
                </div>
              </div>
            </div>
          )}
        </div>
      </Dialog>

      <Dialog
        open={confirmOpen}
        title="Confirm attendance import"
        onClose={() => {
          if (!importing) setConfirmOpen(false);
        }}
        footer={
          <>
            <button type="button" className="btn ghost" disabled={importing} onClick={() => setConfirmOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={importing || previewCounts.valid === 0}
              onClick={() => void executeImport()}
            >
              {importing
                ? `Importing (${importProgress?.done ?? 0}/${importProgress?.total ?? previewCounts.valid})…`
                : 'Import'}
            </button>
          </>
        }
      >
        <div className="leave-form">
          <p style={{ margin: 0 }}>
            Import <strong>{previewCounts.valid}</strong> record{previewCounts.valid === 1 ? '' : 's'} into
            attendance? Existing records will not be changed.
          </p>
          {importError && (
            <Alert tone="error">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertCircle size={15} aria-hidden="true" />
                <span>{importError}</span>
              </span>
            </Alert>
          )}
        </div>
      </Dialog>
    </>
  );
}
