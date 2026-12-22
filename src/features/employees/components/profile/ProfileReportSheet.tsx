import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { monthFirst, monthLast } from '@/lib/time';
import { downloadCsv } from '@/services/reports/csv';
import type { WithId } from '@/services/supabase/realtime';
import type { DerivedLeaveDay, LeaveRecord, UserProfile } from '@/types';
import { formatDuration } from '@/utils/date';
import {
  buildAttendanceReportCsv,
  buildAttendanceReportData,
  getReportPeriodOptions,
  type AttendanceReportData,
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
  const periods = useMemo(() => getReportPeriodOptions(today), [today]);
  const [selectedMonth, setSelectedMonth] = useState(periods[0]?.monthKey ?? today.slice(0, 7));
  const [format, setFormat] = useState<'pdf' | 'csv'>('pdf');
  const [printReport, setPrintReport] = useState<AttendanceReportData | null>(null);
  const [downloadedNote, setDownloadedNote] = useState<string | null>(null);

  const { config, holidays, holidayRows, error: configError, retry: retryConfig } = useOfficeConfig();
  const first = monthFirst(selectedMonth);
  const last = monthLast(selectedMonth);
  const attendance = useEmployeeAttendance(open ? profile.uid : undefined, first, last);

  useEffect(() => {
    if (!open) {
      setDownloadedNote(null);
      setPrintReport(null);
    }
  }, [open]);

  const monthModel = useMemo(
    () =>
      buildMobileAttendanceMonthMap({
        month: selectedMonth,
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
    [
      selectedMonth,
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
    ],
  );

  const report = useMemo(
    () =>
      buildAttendanceReportData({
        monthModel,
        monthKey: selectedMonth,
        employeeId: profile.employeeId || 'employee',
        employeeName: profile.name,
      }),
    [monthModel, selectedMonth, profile.employeeId, profile.name],
  );

  const handleDownload = () => {
    setDownloadedNote(null);
    if (format === 'csv') {
      const csv = buildAttendanceReportCsv(report);
      downloadCsv(`${report.filenameBase}.csv`, csv);
      setDownloadedNote(`Downloaded ${report.filenameBase}.csv`);
      return;
    }

    // Use browser print view with dedicated @media print stylesheet (no external PDF library).
    setPrintReport(report);
    const previousTitle = typeof document !== 'undefined' ? document.title : '';
    if (typeof document !== 'undefined') {
      document.title = report.filenameBase;
    }
    const cleanup = () => {
      if (typeof document !== 'undefined') {
        document.title = previousTitle;
      }
      setPrintReport(null);
      window.removeEventListener('afterprint', cleanup);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('afterprint', cleanup);
      window.setTimeout(() => {
        try {
          window.print();
        } finally {
          window.setTimeout(cleanup, 1000);
        }
      }, 60);
    }
  };

  const loadError = attendance.error ?? configError;
  const isLoading = attendance.loading;

  return (
    <>
      <BottomSheet
        open={open}
        title="Attendance report"
        subtitle="Export your monthly attendance and leave summary"
        onClose={onClose}
        footer={
          <>
            <button type="button" className="m-pill-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="m-pill-btn primary"
              disabled={isLoading || Boolean(loadError)}
              onClick={handleDownload}
              data-testid="profile-report-download-btn"
            >
              <Download size={15} aria-hidden="true" />
              <span>Download {format.toUpperCase()}</span>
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
              {periods.map((opt) => {
                const active = selectedMonth === opt.monthKey;
                return (
                  <button
                    key={opt.monthKey}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`ta-pf-choice-chip${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setSelectedMonth(opt.monthKey);
                      setDownloadedNote(null);
                    }}
                    data-testid={`report-period-${opt.monthKey}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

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
                }}
                data-testid="report-format-pdf"
              >
                <FileText size={18} aria-hidden="true" />
                <div>
                  <strong>PDF</strong>
                  <span>Print view</span>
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

          <div className="ta-pf-report-preview" aria-live="polite">
            <div className="ta-pf-report-preview-head">
              <strong>{report.monthLabel}</strong>
              <span className="ta-pf-report-filename">{report.filenameBase}.{format}</span>
            </div>

            {loadError ? (
              <InlineError
                message={loadError}
                onRetry={() => {
                  attendance.retry();
                  retryConfig();
                }}
              />
            ) : isLoading ? (
              <SkeletonRows rows={2} />
            ) : (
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
                <div>
                  <span>Late mins</span>
                  <strong>{report.totals.totalLateMinutes}m</strong>
                </div>
              </div>
            )}
          </div>

          {downloadedNote && <Alert tone="success">{downloadedNote}</Alert>}
        </div>
      </BottomSheet>

      {printReport && (
        <section className="ta-pf-print-report" aria-label={`Printable attendance report for ${printReport.monthLabel}`}>
          <header className="ta-pf-print-head">
            <div>
              <h1>TeamAttend — Attendance Report</h1>
              <p>
                {printReport.employeeName} · {printReport.employeeId} · {printReport.monthLabel}
              </p>
            </div>
            <span className="ta-pf-print-file">{printReport.filenameBase}.pdf</span>
          </header>

          <div className="ta-pf-print-summary">
            <div><span>Present</span><strong>{fmtDays(printReport.totals.presentDays)}</strong></div>
            <div><span>Late days</span><strong>{printReport.totals.lateDays}</strong></div>
            <div><span>Absent</span><strong>{fmtDays(printReport.totals.absentDays)}</strong></div>
            <div><span>Leave</span><strong>{fmtDays(printReport.totals.leaveDays)}d</strong></div>
            <div><span>LOP</span><strong>{fmtDays(printReport.totals.lopDays)}d</strong></div>
            <div><span>Sandwich</span><strong>{fmtDays(printReport.totals.sandwichDays)}d</strong></div>
            <div><span>Worked</span><strong>{formatDuration(printReport.totals.totalWorkingMinutes)}</strong></div>
            <div><span>Late mins</span><strong>{printReport.totals.totalLateMinutes}m</strong></div>
          </div>

          <table className="ta-pf-print-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Check-in</th>
                <th>Check-out</th>
                <th>Late mins</th>
                <th>Status</th>
                <th>Leave / LOP</th>
                <th>Sandwich</th>
              </tr>
            </thead>
            <tbody>
              {printReport.rows.map((r) => (
                <tr key={r.date}>
                  <td>{r.date}</td>
                  <td>{r.checkIn}</td>
                  <td>{r.checkOut}</td>
                  <td>{r.lateMinutes}</td>
                  <td>{r.status}</td>
                  <td>{r.leaveLop}</td>
                  <td>{r.sandwich}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
