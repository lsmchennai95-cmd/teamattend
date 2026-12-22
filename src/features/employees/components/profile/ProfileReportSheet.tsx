import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { monthFirst, monthOfKey, monthRange } from '@/lib/time';
import { downloadCsv } from '@/services/reports/csv';
import type { WithId } from '@/services/supabase/realtime';
import type { DerivedLeaveDay, LeaveRecord, UserProfile } from '@/types';
import { formatDateTime } from '@/utils/date';
import {
  buildAttendanceRangeReportData,
  buildAttendanceReportCsv,
  buildReportRangeFilename,
  formatDateRangeLabel,
  resolveReportDateRange,
  validateReportDateRange,
  type ReportPeriodMode,
} from '../../utils/profileViewModel';

export interface ProfileReportSheetProps {
  open: boolean;
  onClose: () => void;
  profile: UserProfile;
  today: string;
  leaveRows: WithId<LeaveRecord>[];
  derivedDays: WithId<DerivedLeaveDay>[];
  earnedBalance: number | null;
  nonCountingLeaveTypeIds: ReadonlySet<string>;
}

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

const PERIOD_MODES: ReadonlyArray<{ id: ReportPeriodMode; label: string }> = [
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'custom', label: 'Custom range' },
];

export function ProfileReportSheet({
  open,
  onClose,
  profile,
  today,
  leaveRows,
  derivedDays,
  earnedBalance,
  nonCountingLeaveTypeIds,
}: ProfileReportSheetProps) {
  const [periodMode, setPeriodMode] = useState<ReportPeriodMode>('this_month');
  const [customStart, setCustomStart] = useState(() => monthFirst(monthOfKey(today)));
  const [customEnd, setCustomEnd] = useState(() => today);
  const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadedNote, setDownloadedNote] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const downloadingRef = useRef(false);

  const { config, holidays, holidayRows, error: configError, retry: retryConfig } = useOfficeConfig();

  const range = useMemo(
    () => resolveReportDateRange({ mode: periodMode, today, customStart, customEnd }),
    [periodMode, today, customStart, customEnd],
  );

  const validation = useMemo(
    () => validateReportDateRange(range.startDate, range.endDate, today),
    [range.startDate, range.endDate, today],
  );

  const shouldQuery = open && validation.ok;
  const attendance = useEmployeeAttendance(
    shouldQuery ? profile.uid : undefined,
    validation.ok ? range.startDate : today,
    validation.ok ? range.endDate : today,
  );

  useEffect(() => {
    if (!open) {
      setDownloadedNote(null);
      setDownloadError(null);
      setIsDownloading(false);
      downloadingRef.current = false;
    }
  }, [open]);

  const monthKeys = useMemo(() => {
    if (!validation.ok) return [];
    return monthRange(monthOfKey(range.startDate), monthOfKey(range.endDate));
  }, [validation.ok, range.startDate, range.endDate]);

  const monthModels = useMemo(() => {
    if (!validation.ok) return [];
    return monthKeys.map((monthKey) =>
      buildMobileAttendanceMonthMap({
        month: monthKey,
        today,
        joiningDate: profile.joiningDate,
        attendanceRows: attendance.data,
        leaveRows,
        allLeaveRows: leaveRows,
        derivedDays,
        earnedBalance,
        nonCountingLeaveTypeIds,
        holidayRows,
        holidaysMap: holidays,
        config,
      }),
    );
  }, [
    validation.ok,
    monthKeys,
    today,
    profile.joiningDate,
    attendance.data,
    leaveRows,
    derivedDays,
    earnedBalance,
    nonCountingLeaveTypeIds,
    holidayRows,
    holidays,
    config,
  ]);

  const report = useMemo(() => {
    if (!validation.ok) return null;
    return buildAttendanceRangeReportData({
      monthModels,
      startDate: range.startDate,
      endDate: range.endDate,
      employeeId: profile.employeeId || 'employee',
      employeeName: profile.name,
    });
  }, [validation.ok, monthModels, range.startDate, range.endDate, profile.employeeId, profile.name]);

  const previewPeriodLabel = validation.ok
    ? formatDateRangeLabel(range.startDate, range.endDate)
    : 'Invalid date range';
  const previewFilename = validation.ok
    ? `${buildReportRangeFilename(profile.employeeId || 'employee', range.startDate, range.endDate)}.${format}`
    : '—';

  const loadError = validation.ok ? attendance.error ?? configError : null;
  const isLoading = validation.ok && attendance.loading;
  const downloadDisabled = !validation.ok || isLoading || Boolean(loadError) || isDownloading;

  const handleSelectPeriod = (nextMode: ReportPeriodMode) => {
    setPeriodMode(nextMode);
    if (nextMode === 'custom' && (!customStart || !customEnd)) {
      setCustomStart(monthFirst(monthOfKey(today)));
      setCustomEnd(today);
    }
    setDownloadedNote(null);
    setDownloadError(null);
  };

  const handleDownload = async () => {
    if (downloadingRef.current || downloadDisabled || !report) return;
    downloadingRef.current = true;
    setIsDownloading(true);
    setDownloadedNote(null);
    setDownloadError(null);

    try {
      const exportReport = {
        ...report,
        generatedAtLabel: `${formatDateTime(new Date())} IST`,
      };

      if (format === 'csv') {
        const csv = buildAttendanceReportCsv(exportReport);
        const filename = `${exportReport.filenameBase}.csv`;
        downloadCsv(filename, csv);
        setDownloadedNote(`Downloaded ${filename}`);
        return;
      }

      const { downloadEmployeeAttendancePdf } = await import(
        '@/services/reports/employeeAttendancePdf'
      );
      const filename = downloadEmployeeAttendancePdf(exportReport);
      setDownloadedNote(`Downloaded ${filename}`);
    } catch {
      setDownloadError(
        format === 'pdf'
          ? 'Could not generate the PDF report. Please try again.'
          : 'Could not generate the CSV report. Please try again.',
      );
    } finally {
      downloadingRef.current = false;
      setIsDownloading(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title="Attendance report"
      subtitle="Export your attendance and leave summary."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={isDownloading}>
            Cancel
          </button>
          <button
            type="button"
            className="m-pill-btn primary"
            disabled={downloadDisabled}
            onClick={() => void handleDownload()}
            data-testid="profile-report-download-btn"
          >
            {isDownloading ? (
              <Loader2 size={15} className="ta-pf-spin" aria-hidden="true" />
            ) : (
              <Download size={15} aria-hidden="true" />
            )}
            <span>
              {isDownloading ? `Generating ${format.toUpperCase()}…` : `Download ${format.toUpperCase()}`}
            </span>
          </button>
        </>
      }
    >
      <div className="ta-pf-sheet-stack" data-testid="profile-report-sheet">
        <div>
          <div className="ta-pf-field-label" id="ta-pf-period-label">
            Period
          </div>
          <div className="ta-pf-chip-row" role="radiogroup" aria-labelledby="ta-pf-period-label">
            {PERIOD_MODES.map((opt) => {
              const active = periodMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ta-pf-choice-chip${active ? ' is-active' : ''}`}
                  onClick={() => handleSelectPeriod(opt.id)}
                  data-testid={`report-period-${opt.id}`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {periodMode === 'custom' && (
          <div className="ta-pf-date-grid" data-testid="report-custom-range-fields">
            <label className="ta-pf-date-field">
              <span>Start date</span>
              <input
                type="date"
                value={customStart}
                max={customEnd && customEnd <= today ? customEnd : today}
                onChange={(e) => {
                  setCustomStart(e.target.value);
                  setDownloadedNote(null);
                  setDownloadError(null);
                }}
                aria-invalid={!validation.ok}
                data-testid="report-custom-start"
              />
            </label>
            <label className="ta-pf-date-field">
              <span>End date</span>
              <input
                type="date"
                value={customEnd}
                min={customStart || undefined}
                max={today}
                onChange={(e) => {
                  setCustomEnd(e.target.value);
                  setDownloadedNote(null);
                  setDownloadError(null);
                }}
                aria-invalid={!validation.ok}
                data-testid="report-custom-end"
              />
            </label>
          </div>
        )}

        {!validation.ok && validation.error && (
          <Alert tone="error">{validation.error}</Alert>
        )}

        <div>
          <div className="ta-pf-field-label" id="ta-pf-format-label">
            Format
          </div>
          <div className="ta-pf-format-grid" role="radiogroup" aria-labelledby="ta-pf-format-label">
            <button
              type="button"
              role="radio"
              aria-checked={format === 'pdf'}
              className={`ta-pf-format-card${format === 'pdf' ? ' is-active' : ''}`}
              onClick={() => {
                setFormat('pdf');
                setDownloadedNote(null);
                setDownloadError(null);
              }}
              data-testid="report-format-pdf"
            >
              <FileText size={18} aria-hidden="true" />
              <div>
                <strong>PDF</strong>
                <span>Direct download</span>
              </div>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={format === 'csv'}
              className={`ta-pf-format-card${format === 'csv' ? ' is-active' : ''}`}
              onClick={() => {
                setFormat('csv');
                setDownloadedNote(null);
                setDownloadError(null);
              }}
              data-testid="report-format-csv"
            >
              <FileSpreadsheet size={18} aria-hidden="true" />
              <div>
                <strong>CSV</strong>
                <span>Spreadsheet</span>
              </div>
            </button>
          </div>
        </div>

        <div className="ta-pf-report-preview" aria-live="polite" data-testid="report-preview-card">
          <div className="ta-pf-report-preview-head">
            <strong>{previewPeriodLabel}</strong>
            <span className="ta-pf-report-filename" title={previewFilename}>
              {previewFilename}
            </span>
          </div>

          {!validation.ok ? (
            <p className="ta-pf-report-empty">Fix the date range above to preview totals.</p>
          ) : loadError ? (
            <InlineError
              message={loadError}
              onRetry={() => {
                attendance.retry();
                retryConfig();
              }}
            />
          ) : isLoading ? (
            <SkeletonRows rows={2} />
          ) : report && report.rows.length === 0 ? (
            <p className="ta-pf-report-empty">No attendance records found for this period.</p>
          ) : report ? (
            <div className="ta-pf-report-totals">
              <div>
                <span>Present</span>
                <strong>{fmtDays(report.totals.presentDays)}</strong>
              </div>
              <div>
                <span>Late</span>
                <strong>{report.totals.lateDays}</strong>
              </div>
              <div>
                <span>Absent</span>
                <strong>{fmtDays(report.totals.absentDays)}</strong>
              </div>
              <div>
                <span>Leave</span>
                <strong>{fmtDays(report.totals.leaveDays)}d</strong>
              </div>
              <div>
                <span>LOP</span>
                <strong>{fmtDays(report.totals.lopDays)}d</strong>
              </div>
              <div>
                <span>Sandwich</span>
                <strong>{fmtDays(report.totals.sandwichDays)}d</strong>
              </div>
            </div>
          ) : null}
        </div>

        {downloadError && <Alert tone="error">{downloadError}</Alert>}
        {downloadedNote && <Alert tone="success">{downloadedNote}</Alert>}
      </div>
    </BottomSheet>
  );
}
