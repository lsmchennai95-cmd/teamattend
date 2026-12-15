import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import {
  ListRow,
  PageHeader as MobilePageHeader,
  StatTile,
  StatusChip,
} from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useIsMobile } from '@/hooks/useIsMobile';
import { evaluateMonth } from '@/lib/attendanceRules';
import { attendanceFacts } from '@/lib/normalize';
import { addDays } from '@/lib/time';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { MonthCalendar } from '@/features/calendar/components/MonthCalendar';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import type { WithId } from '@/services/supabase/realtime';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type { Attendance } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { useEmployeeAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance> & { breakMinutes: number; earlyDepartureMinutes: number };

const COLUMNS: Column<Row>[] = [
  {
    key: 'date',
    header: 'Date',
    render: (r) => formatDate(r.attendanceDate),
    searchValue: (r) => formatDate(r.attendanceDate),
    sortValue: (r) => r.attendanceDate,
  },
  { key: 'in', header: 'Clock in', render: (r) => formatTime(r.clockInAt) },
  { key: 'out', header: 'Clock out', render: (r) => formatTime(r.clockOutAt) },
  { key: 'worked', header: 'Working hours', render: (r) => formatDuration(r.workingMinutes), sortValue: (r) => r.workingMinutes },
  {
    key: 'break',
    header: 'Break',
    render: (r) => (r.breakMinutes > 0 ? `${r.breakMinutes}m` : '—'),
  },
  {
    key: 'indicators',
    header: 'Indicators',
    render: (r) => (
      <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {r.isLate ? <Badge tone="orange">+{r.lateMinutes}m late</Badge> : <Badge tone="green">On time</Badge>}
        {r.earlyDepartureMinutes > 0 && <Badge tone="danger">-{r.earlyDepartureMinutes}m early</Badge>}
      </div>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    render: (r) => <AttendanceStatusBadge status={r.status} />,
    searchValue: (r) => r.status,
  },
];

export default function MyAttendancePage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const { notify } = useToast();
  const { config, holidays } = useOfficeConfig();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const monthRange = monthBounds(month);
  const first = fromDate || monthRange.first;
  const last = toDate || monthRange.last;
  const { data, loading, error, retry } = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);
  const rows = useMemo<Row[]>(
    () =>
      data
        .map((r) => ({ ...r, ...computeAttendanceTiming(r, config, holidays) }))
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)),
    [data, config, holidays],
  );
  const nameOf = () => profile?.name ?? 'Employee';
  const suffix = fromDate || toDate ? `${first}_to_${last}` : month.format('YYYY-MM');

  const evaluatedDays = useMemo(() => {
    const byDate = new Map(data.map((r) => [r.attendanceDate, attendanceFacts(r)]));
    const list = evaluateMonth(
      {
        month: month.format('YYYY-MM'),
        today,
        joiningDate: profile?.joiningDate,
        records: byDate,
        leave: leaveByDate,
      },
      config,
      holidays,
    );
    const recordMap = new Map(data.map((r) => [r.attendanceDate, r]));
    return list
      .filter((d) => d.status !== null && d.status !== 'Holiday')
      .map((d) => ({ ...d, record: recordMap.get(d.dateKey) ?? null }))
      .reverse();
  }, [data, month, today, profile?.joiningDate, leaveByDate, config, holidays]);

  const mobileSummary = useMemo(() => {
    let present = 0;
    let late = 0;
    let onLeave = 0;
    let absent = 0;
    for (const d of evaluatedDays) {
      if (d.status === 'Present' || d.status === 'Half Day') present += 1;
      else if (d.status === 'Late') late += 1;
      else if (d.status === 'On Leave') onLeave += 1;
      else if (d.status === 'Absent') absent += 1;
    }
    return { present, late, onLeave, absent };
  }, [evaluatedDays]);

  const dotStrip = useMemo(() => {
    const byDate = new Map(evaluatedDays.map((d) => [d.dateKey, d]));
    const weekStart = addDays(today, -6);
    return Array.from({ length: 7 }, (_, i) => {
      const dateKey = addDays(weekStart, i);
      const item = byDate.get(dateKey);
      const cls =
        item?.status === 'Present' || item?.status === 'Half Day'
          ? 'present'
          : item?.status === 'Late'
            ? 'late'
            : item?.status === 'On Leave'
              ? 'leave'
              : item?.status === 'Absent'
                ? 'absent'
                : '';
      return { dateKey, label: formatDate(dateKey, 'dd').slice(0, 1), cls };
    });
  }, [evaluatedDays, today]);

  const exportFile = async (kind: 'excel' | 'pdf') => {
    setExporting(true);
    try {
      const meta = {
        filename: `my-attendance-${suffix}.${kind === 'excel' ? 'xlsx' : 'pdf'}`,
        sheetName: 'My Attendance',
        title: `Attendance Report — ${profile?.name ?? 'Employee'}`,
        subtitle: `${first} to ${last} (${rows.length} record(s))`,
      };
      if (kind === 'excel') await downloadExcelReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
      else await downloadPdfReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export attendance report.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader title="Attendance" subtitle="IST office time" />

        <div className="m-month-switcher">
          <button
            type="button"
            className="m-icon-pill"
            aria-label="Previous month"
            onClick={() => setMonth((m) => m.subtract(1, 'month'))}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <strong>{month.format('MMMM YYYY')}</strong>
          <button
            type="button"
            className="m-icon-pill"
            aria-label="Next month"
            onClick={() => setMonth((m) => m.add(1, 'month'))}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="m-grid-2">
          <StatTile label="Present" value={String(mobileSummary.present)} tone="green" />
          <StatTile label="Late" value={String(mobileSummary.late)} tone="amber" />
          <StatTile label="Leave" value={String(mobileSummary.onLeave)} tone="blue" />
          <StatTile label="Absent" value={String(mobileSummary.absent)} tone="red" />
        </div>

        <div className="m-card">
          <div className="m-card-head">
            <h2 className="m-card-title">Last 7 days</h2>
          </div>
          <div className="m-dot-strip">
            {dotStrip.map((d) => (
              <div key={d.dateKey} className="m-dot-item" title={d.dateKey}>
                <span className={`m-dot ${d.cls}`.trim()} aria-hidden="true" />
                <span>{d.label}</span>
              </div>
            ))}
          </div>
        </div>

        {(error || leave.error) && <InlineError message={error ?? leave.error ?? ''} onRetry={retry} />}

        {loading ? (
          <div className="m-card">
            <SkeletonRows rows={4} />
          </div>
        ) : evaluatedDays.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No attendance days recorded for this month yet." />
          </div>
        ) : (
          <div className="m-list">
            {evaluatedDays.map((day) => {
              const inStr = day.record?.clockInAt ? formatTime(day.record.clockInAt) : '—:—';
              const outStr = day.record?.clockOutAt ? formatTime(day.record.clockOutAt) : '—:—';
              const hoursStr = day.workingMinutes ? formatDuration(day.workingMinutes) : '—';
              const statusLabel = day.status === 'On Leave' ? 'On leave' : day.status ?? '—';
              return (
                <ListRow
                  key={day.dateKey}
                  title={`${formatDate(day.dateKey, 'ddd, D MMM')}`}
                  subtitle={`${inStr} – ${outStr} · ${hoursStr}`}
                  trailing={<StatusChip label={statusLabel} />}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Attendance"
        description="Your clock-in history, working time and late arrivals."
        actions={
          <>
            <MonthPicker month={month} onChange={setMonth} />
            <button className="btn ghost" disabled={!rows.length || exporting} onClick={() => void exportFile('excel')}>
              <FileSpreadsheet size={15} /> Excel
            </button>
            <button className="btn ghost" disabled={!rows.length || exporting} onClick={() => void exportFile('pdf')}>
              <FileText size={15} /> PDF
            </button>
          </>
        }
      />
      <Card title={month.format('MMMM YYYY')} subtitle="Month view — Mon to Sun">
        {leave.error && <InlineError message={leave.error} onRetry={leave.retry} />}
        <MonthCalendar
          month={month}
          today={today}
          attendance={data}
          leaveByDate={leaveByDate}
          holidays={holidays}
          compact
        />
        <div className="cal-legend">
          <span>
            <i className="dot present" aria-hidden="true" /> Present
          </span>
          <span>
            <i className="dot late" aria-hidden="true" /> Late
          </span>
          <span>
            <i className="dot leave" aria-hidden="true" /> Leave
          </span>
          <span>
            <i className="dot holiday" aria-hidden="true" /> Holiday / Sun
          </span>
        </div>
      </Card>
      <DataTable
        rows={rows}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={retry}
        emptyText="No attendance recorded for this period."
        toolbar={
          <div className="filters">
            <label>
              From
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </label>
            {(fromDate || toDate) && (
              <button
                className="btn subtle"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                }}
              >
                Reset dates
              </button>
            )}
          </div>
        }
      />
    </>
  );
}
