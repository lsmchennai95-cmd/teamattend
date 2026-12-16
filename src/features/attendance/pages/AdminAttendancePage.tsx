import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Plus, Upload } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { ListRow, PageHeader as MobilePageHeader, StatTile, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType } from '@/lib/attendanceRules';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import type { WithId } from '@/services/supabase/realtime';
import { addDays, formatHHmm, istMinutesOfDay } from '@/lib/time';
import type { Attendance, AttendanceStatus } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow, toJsDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { AttendanceImportWizard } from '../components/AttendanceImportWizard';
import { CorrectionDialog, type CorrectionTarget } from '../components/CorrectionDialog';
import { CorrectionSheet } from '../components/CorrectionSheet';
import { useTeamAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance> & {
  employeeName: string;
  breakMinutes: number;
  earlyDepartureMinutes: number;
};

const STATUSES: AttendanceStatus[] = ['Present', 'Late', 'Half Day', 'Incomplete', 'In Progress'];
const hhmm = (ts: Attendance['clockOutAt'] | undefined) => {
  const d = toJsDate(ts);
  return d ? formatHHmm(istMinutesOfDay(d)) : '';
};

/** Team clock-in records with break & early-departure timing, filters, exports, and admin corrections. */
export default function AdminAttendancePage() {
  const isMobile = useIsMobile();
  const today = useOfficeToday();
  const { user } = useSession();
  const { notify } = useToast();
  const canCorrect = useCan('correctAttendance');
  const isSuperAdmin = useCan('manageAdmins');
  const [importOpen, setImportOpen] = useState(false);
  const { config, holidays } = useOfficeConfig();
  const [mobileMode, setMobileMode] = useState<'daily' | 'monthly'>('daily');
  const [selectedDay, setSelectedDay] = useState(today);
  const [month, setMonth] = useState(officeNow);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const bounds = monthBounds(month);
  const first = isMobile && mobileMode === 'daily' ? selectedDay : fromDate || bounds.first;
  const last = isMobile && mobileMode === 'daily' ? selectedDay : toDate || bounds.last;
  const attendance = useTeamAttendance(first, last);
  const onLeaveDay = useLeaveOn(selectedDay);
  const directory = useEmployeeDirectory();
  const [params, setParams] = useSearchParams();
  const employeeFilter = params.get('employee') ?? '';
  const statusFilter = params.get('status') ?? '';
  const sourceFilter = params.get('source') ?? '';
  const setFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const [target, setTarget] = useState<CorrectionTarget | null>(null);
  const employees = useMemo(
    () => directory.data.filter((u) => u.role === 'employee').sort((a, b) => a.name.localeCompare(b.name)),
    [directory.data],
  );

  const rows = useMemo<Row[]>(
    () =>
      attendance.data
        .filter(
          (a) =>
            (!employeeFilter || a.employeeUid === employeeFilter) &&
            (!statusFilter || a.status === statusFilter) &&
            (!sourceFilter ||
              (sourceFilter === 'auto' && Boolean(a.autoCheckedOut || a.checkOutSource === 'auto')) ||
              (sourceFilter === 'flagged' && !a.clockOutAt && a.status === 'Incomplete')),
        )
        .map((a) => {
          const timing = computeAttendanceTiming(a, config, holidays);
          return {
            ...a,
            employeeName: directory.byUid.get(a.employeeUid)?.name ?? 'Unknown employee',
            breakMinutes: timing.breakMinutes,
            earlyDepartureMinutes: timing.earlyDepartureMinutes,
          };
        })
        .sort(
          (a, b) => b.attendanceDate.localeCompare(a.attendanceDate) || a.employeeName.localeCompare(b.employeeName),
        ),
    [attendance.data, directory.byUid, employeeFilter, statusFilter, sourceFilter, config, holidays],
  );

  const nameOf = (uid: string) => directory.byUid.get(uid)?.name ?? 'Unknown employee';

  const exportRecords = async (kind: 'excel' | 'pdf') => {
    setExporting(true);
    try {
      const suffix = fromDate || toDate ? `${first}_to_${last}` : month.format('YYYY-MM');
      const meta = {
        filename: `team-attendance-${suffix}.${kind === 'excel' ? 'xlsx' : 'pdf'}`,
        sheetName: 'Attendance',
        title: 'TeamAttend Team Attendance Report',
        subtitle: `${first} to ${last} · ${rows.length} record(s)`,
      };
      if (kind === 'excel') await downloadExcelReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
      else await downloadPdfReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export attendance records.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (isMobile) {
    const activeEmployees = employees.filter((e) => e.accountStatus === 'active' && (!employeeFilter || e.uid === employeeFilter));
    const dayLeaveUids = new Set(onLeaveDay.data.map((l) => l.employeeUid));
    const dayRecordByUid = new Map(attendance.data.filter((a) => a.attendanceDate === selectedDay).map((a) => [a.employeeUid, a]));
    const isHoliday = dayType(selectedDay, config, holidays).kind === 'holiday';

    const dailyItems = activeEmployees.map((emp) => {
      const rec = dayRecordByUid.get(emp.uid) ?? null;
      const status = rec
        ? rec.status
        : dayLeaveUids.has(emp.uid)
          ? 'On leave'
          : isHoliday
            ? 'Holiday'
            : 'Absent';
      return { emp, rec, status };
    });

    const dailyCounts = {
      present: dailyItems.filter((i) => i.rec && !i.rec.isLate && (i.rec.status === 'Present' || i.rec.status === 'Half Day' || i.rec.status === 'In Progress')).length,
      late: dailyItems.filter((i) => i.rec?.isLate).length,
      leave: dailyItems.filter((i) => i.status === 'On leave').length,
      absent: dailyItems.filter((i) => i.status === 'Absent').length,
    };

    const monthlyCounts = {
      present: rows.filter((r) => !r.isLate && (r.status === 'Present' || r.status === 'Half Day')).length,
      late: rows.filter((r) => r.isLate).length,
      halfOrProgress: rows.filter((r) => r.status === 'Half Day' || r.status === 'In Progress').length,
      total: rows.length,
    };

    const openCorrection = (empUid: string, date: string, rec: WithId<Attendance> | null) => {
      if (!canCorrect) return;
      const p = directory.byUid.get(empUid);
      setTarget({
        employee: { uid: empUid, employeeId: rec?.employeeId ?? p?.employeeId ?? '', name: p?.name ?? 'Employee' },
        date,
        clockIn: rec ? hhmm(rec.clockInAt) : '10:00',
        clockOut: rec ? hhmm(rec.clockOutAt) : '',
      });
    };

    return (
      <div className="m-stack">
        <MobilePageHeader
          title="Attendance"
          subtitle="Tap a row to correct"
          action={
            isSuperAdmin ? (
              <button type="button" className="m-icon-pill" aria-label="Import Excel" onClick={() => setImportOpen(true)}>
                <Upload size={17} aria-hidden="true" />
              </button>
            ) : undefined
          }
        />

        <div className="m-segmented" role="tablist" aria-label="Attendance view">
          <button
            type="button"
            role="tab"
            aria-selected={mobileMode === 'daily'}
            className={`m-seg-btn ${mobileMode === 'daily' ? 'is-active' : ''}`.trim()}
            onClick={() => setMobileMode('daily')}
          >
            Daily
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileMode === 'monthly'}
            className={`m-seg-btn ${mobileMode === 'monthly' ? 'is-active' : ''}`.trim()}
            onClick={() => setMobileMode('monthly')}
          >
            Monthly
          </button>
        </div>

        {mobileMode === 'daily' ? (
          <div className="m-month-switcher">
            <button
              type="button"
              className="m-icon-pill"
              aria-label="Previous day"
              onClick={() => setSelectedDay((d) => addDays(d, -1))}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <strong>{formatDate(selectedDay, 'ddd, D MMM YYYY')}</strong>
            <button
              type="button"
              className="m-icon-pill"
              aria-label="Next day"
              onClick={() => setSelectedDay((d) => addDays(d, 1))}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
        ) : (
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
        )}

        {mobileMode === 'daily' ? (
          <div className="m-grid-2">
            <StatTile label="Present" value={String(dailyCounts.present)} tone="green" />
            <StatTile label="Late" value={String(dailyCounts.late)} tone="amber" />
            <StatTile label="On leave" value={String(dailyCounts.leave)} tone="blue" />
            <StatTile label="Absent" value={String(dailyCounts.absent)} tone="red" />
          </div>
        ) : (
          <div className="m-grid-2">
            <StatTile label="On time" value={String(monthlyCounts.present)} tone="green" />
            <StatTile label="Late" value={String(monthlyCounts.late)} tone="amber" />
            <StatTile label="Half / Active" value={String(monthlyCounts.halfOrProgress)} tone="blue" />
            <StatTile label="Records" value={String(monthlyCounts.total)} tone="indigo" />
          </div>
        )}

        {(attendance.error || directory.error) && (
          <InlineError
            message={attendance.error ?? directory.error ?? ''}
            onRetry={() => {
              attendance.retry();
              directory.retry();
            }}
          />
        )}

        {attendance.loading || directory.loading ? (
          <div className="m-card">
            <SkeletonRows rows={4} />
          </div>
        ) : mobileMode === 'daily' ? (
          dailyItems.length === 0 ? (
            <div className="m-card">
              <EmptyState text="No active employees found." />
            </div>
          ) : (
            <div className="m-list">
              {dailyItems.map(({ emp, rec, status }) => {
                const isAuto = Boolean(rec?.autoCheckedOut || rec?.checkOutSource === 'auto');
                const isEdited = Boolean(rec?.checkInEdited || rec?.checkOutEdited);
                const isFlagged = Boolean(rec && !rec.clockOutAt && rec.status === 'Incomplete');
                const origParts: string[] = [];
                if (rec?.checkInEdited && rec.checkInOriginal) origParts.push(`Orig in ${formatTime(rec.checkInOriginal)}`);
                if (rec?.checkOutEdited && rec.checkOutOriginal) origParts.push(`Orig out ${formatTime(rec.checkOutOriginal)}`);
                const timeSummary = rec
                  ? `${formatTime(rec.clockInAt)} – ${rec.clockOutAt ? formatTime(rec.clockOutAt) : 'In progress'}${
                      isAuto ? ' · Auto' : isFlagged ? ' · Needs correction' : ''
                    }${origParts.length ? ` · ${origParts.join(', ')}` : ''}`
                  : status;
                return (
                  <ListRow
                    key={emp.uid}
                    leading={<Avatar name={emp.name} size={38} />}
                    title={emp.name}
                    subtitle={timeSummary}
                    trailing={
                      <StatusChip
                        label={isEdited ? 'Edited' : isAuto ? 'Auto' : status === 'On Leave' ? 'On leave' : status}
                        tone={isAuto || isFlagged ? 'amber' : isEdited ? 'indigo' : undefined}
                      />
                    }
                    onClick={canCorrect ? () => openCorrection(emp.uid, selectedDay, rec) : undefined}
                  />
                );
              })}
            </div>
          )
        ) : rows.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No attendance records for this month." />
          </div>
        ) : (
          <div className="m-list">
            {rows.map((r) => {
              const isAuto = Boolean(r.autoCheckedOut || r.checkOutSource === 'auto');
              const isEdited = Boolean(r.checkInEdited || r.checkOutEdited);
              const origParts: string[] = [];
              if (r.checkInEdited && r.checkInOriginal) origParts.push(`Orig in ${formatTime(r.checkInOriginal)}`);
              if (r.checkOutEdited && r.checkOutOriginal) origParts.push(`Orig out ${formatTime(r.checkOutOriginal)}`);
              return (
                <ListRow
                  key={r.id}
                  leading={<Avatar name={r.employeeName} size={38} />}
                  title={r.employeeName}
                  subtitle={`${formatDate(r.attendanceDate, 'ddd, D MMM')} · ${formatTime(r.clockInAt)} – ${formatTime(r.clockOutAt)}${isAuto ? ' · Auto' : ''}${origParts.length ? ` · ${origParts.join(', ')}` : ''}`}
                  trailing={
                    <StatusChip
                      label={isEdited ? 'Edited' : isAuto ? 'Auto' : r.status}
                      tone={isAuto ? 'amber' : isEdited ? 'indigo' : undefined}
                    />
                  }
                  onClick={canCorrect ? () => openCorrection(r.employeeUid, r.attendanceDate, r) : undefined}
                />
              );
            })}
          </div>
        )}

        {target && target.employee && target.date && (
          <CorrectionSheet
            key={`${target.employee.uid}_${target.date}`}
            target={{
              employee: target.employee,
              date: target.date,
              clockIn: target.clockIn,
              clockOut: target.clockOut,
            }}
            today={today}
            actorUid={user?.id ?? ''}
            onClose={() => setTarget(null)}
          />
        )}
        {isSuperAdmin && (
          <AttendanceImportWizard
            open={importOpen}
            employees={employees}
            onClose={() => setImportOpen(false)}
            onImported={() => attendance.retry()}
            onViewImportedRange={(firstDate, lastDate) => {
              setMobileMode('monthly');
              setFromDate(firstDate);
              setToDate(lastDate);
            }}
          />
        )}
      </div>
    );
  }

  const columns: Column<Row>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (r) => formatDate(r.attendanceDate),
      searchValue: (r) => r.attendanceDate,
      sortValue: (r) => r.attendanceDate,
    },
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => r.employeeName,
      searchValue: (r) => `${r.employeeName} ${r.employeeId ?? ''}`,
      sortValue: (r) => r.employeeName,
    },
    {
      key: 'id',
      header: 'Employee ID',
      render: (r) => r.employeeId ?? '—',
      sortValue: (r) => r.employeeId ?? '',
    },
    {
      key: 'in',
      header: 'Clock in',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{formatTime(r.clockInAt)}</span>
          {r.checkInEdited && <Badge tone="purple">Edited</Badge>}
          {r.checkInEdited && r.checkInOriginal && (
            <span className="table-note">Original: {formatTime(r.checkInOriginal)}</span>
          )}
        </span>
      ),
    },
    {
      key: 'out',
      header: 'Clock out',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{formatTime(r.clockOutAt)}</span>
          {r.checkOutEdited && <Badge tone="purple">Edited</Badge>}
          {r.checkOutEdited && r.checkOutOriginal && (
            <span className="table-note">Original: {formatTime(r.checkOutOriginal)}</span>
          )}
          {(r.autoCheckedOut || r.checkOutSource === 'auto') && <Badge tone="orange">Auto</Badge>}
          {!r.clockOutAt && r.status === 'Incomplete' && <Badge tone="orange">Needs correction</Badge>}
        </span>
      ),
    },
    {
      key: 'worked',
      header: 'Working hours',
      render: (r) => formatDuration(r.workingMinutes),
      sortValue: (r) => r.workingMinutes,
    },
    {
      key: 'break',
      header: 'Break',
      render: (r) => (r.breakMinutes > 0 ? `${r.breakMinutes}m` : '—'),
      sortValue: (r) => r.breakMinutes,
    },
    {
      key: 'timing',
      header: 'Indicators',
      render: (r) => (
        <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {r.isLate ? (
            <Badge tone="orange">+{r.lateMinutes}m late</Badge>
          ) : (
            <Badge tone="green">On time</Badge>
          )}
          {r.earlyDepartureMinutes > 0 && <Badge tone="danger">-{r.earlyDepartureMinutes}m early</Badge>}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <>
          <AttendanceStatusBadge status={r.status} />
          {r.corrections?.length ? <span className="table-note"> corrected</span> : null}
        </>
      ),
      searchValue: (r) => r.status,
      sortValue: (r) => r.status,
    },
    {
      key: 'fix',
      header: 'Actions',
      render: (r) =>
        canCorrect ? (
          <button
            type="button"
            className="btn subtle table-action"
            onClick={() => {
              const p = directory.byUid.get(r.employeeUid);
              setTarget({
                employee: { uid: r.employeeUid, employeeId: r.employeeId ?? p?.employeeId ?? '', name: r.employeeName },
                date: r.attendanceDate,
                clockIn: hhmm(r.clockInAt),
                clockOut: hhmm(r.clockOutAt),
              });
            }}
          >
            Correct
          </button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Attendance"
        description="Team clock-in records, working hours, break duration, late arrivals, and early departures."
        actions={
          <div className="action-row" style={{ flexWrap: 'wrap' }}>
            <MonthPicker month={month} onChange={setMonth} />
            <button
              type="button"
              className="btn ghost"
              disabled={!rows.length || exporting}
              onClick={() => void exportRecords('excel')}
            >
              <FileSpreadsheet size={15} aria-hidden="true" /> Excel
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!rows.length || exporting}
              onClick={() => void exportRecords('pdf')}
            >
              <FileText size={15} aria-hidden="true" /> PDF
            </button>
            {isSuperAdmin && (
              <button type="button" className="btn ghost" onClick={() => setImportOpen(true)}>
                <Upload size={15} aria-hidden="true" /> Import Excel
              </button>
            )}
            {canCorrect && (
              <button type="button" className="btn primary" onClick={() => setTarget({})}>
                <Plus size={16} aria-hidden="true" /> Add missing day
              </button>
            )}
          </div>
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={attendance.loading}
        error={attendance.error ?? directory.error}
        onRetry={() => {
          attendance.retry();
          directory.retry();
        }}
        searchPlaceholder="Search employee or ID"
        emptyText={
          employeeFilter || statusFilter || fromDate || toDate
            ? 'No attendance matches these filters.'
            : 'No attendance recorded for this period.'
        }
        toolbar={
          <div className="filters">
            <label>
              Employee
              <select value={employeeFilter} onChange={(e) => setFilter('employee', e.target.value)} aria-label="Employee">
                <option value="">All employees</option>
                {employees.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select value={statusFilter} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
                <option value="">Any status</option>
                {STATUSES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Check-out
              <select value={sourceFilter} onChange={(e) => setFilter('source', e.target.value)} aria-label="Check-out source">
                <option value="">All records</option>
                <option value="auto">Auto check-out</option>
                <option value="flagged">Open / needs correction</option>
              </select>
            </label>
            <label>
              From
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </label>
          </div>
        }
      />
      {target && (
        <CorrectionDialog
          key={`${target.employee?.uid ?? 'new'}-${target.date ?? ''}`}
          target={target}
          employees={employees}
          actorUid={user?.id ?? ''}
          onClose={() => setTarget(null)}
        />
      )}
      {isSuperAdmin && (
        <AttendanceImportWizard
          open={importOpen}
          employees={employees}
          onClose={() => setImportOpen(false)}
          onImported={() => attendance.retry()}
          onViewImportedRange={(firstDate, lastDate) => {
            setFromDate(firstDate);
            setToDate(lastDate);
          }}
        />
      )}
    </>
  );
}
