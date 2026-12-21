import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { PullToRefresh } from '@/components/mobile';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { InlineError } from '@/components/feedback/InlineError';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useIsMobile } from '@/hooks/useIsMobile';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { MonthCalendar } from '@/features/calendar/components/MonthCalendar';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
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
import { isDateKey, isMonthKey, monthFirst, monthOfKey } from '@/lib/time';
import { traineeCreditDatesForYear } from '@/lib/traineeLeave';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow } from '@/utils/date';
import { dayjs } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { MobileAttendanceCalendar, type AttendanceViewMode } from '../components/MobileAttendanceCalendar';
import { useEmployeeAttendance } from '../hooks/useAttendance';
import { useAttendanceCalendarData } from '../hooks/useAttendanceCalendarData';
import { currentWeekBounds } from '../utils/mobileCalendarMap';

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
  const { config, holidays, holidayRows } = useOfficeConfig();
  const today = useOfficeToday();
  const [searchParams] = useSearchParams();
  const initialMonthParam = searchParams.get('month');
  const initialDateParam = searchParams.get('date');
  const validInitialDate = initialDateParam && isDateKey(initialDateParam) ? initialDateParam : null;
  const [month, setMonth] = useState(() => {
    if (initialMonthParam && isMonthKey(initialMonthParam)) return dayjs(`${initialMonthParam}-01`);
    if (validInitialDate) return dayjs(`${monthOfKey(validInitialDate)}-01`);
    return officeNow();
  });
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const [mobileView, setMobileView] = useState<AttendanceViewMode>('month');
  const [selectedDate, setSelectedDate] = useState<string>(() => validInitialDate ?? today);
  const monthKey = month.format('YYYY-MM');

  const neededMonths = useMemo(() => {
    const set = new Set<string>([monthKey, monthOfKey(selectedDate)]);
    if (mobileView === 'week') {
      const wb = currentWeekBounds(selectedDate);
      set.add(monthOfKey(wb.startKey));
      set.add(monthOfKey(wb.endKey));
    }
    return [...set].sort();
  }, [monthKey, selectedDate, mobileView]);

  const neededYears = useMemo(() => {
    const set = new Set<string>(neededMonths.map((m) => m.slice(0, 4)));
    set.add(today.slice(0, 4));
    return [...set].sort();
  }, [neededMonths, today]);

  const mobileCalData = useAttendanceCalendarData({
    uid: isMobile ? profile?.uid : undefined,
    neededMonths,
    neededYears,
    config,
    today,
    initialHolidays: holidayRows,
  });

  const monthRange = monthBounds(month);
  const first = fromDate || monthRange.first;
  const last = toDate || monthRange.last;
  const { data, loading, error, retry } = useEmployeeAttendance(isMobile ? undefined : profile?.uid, first, last);
  const leave = useMyLeave(isMobile ? undefined : profile?.uid);
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, monthKey);
  const policySummary = policy.resolved
    ? {
        name: policy.resolved.policy.name,
        monthlyCredit: policy.resolved.version.monthlyLeaveCredit,
        carryForwardEnabled: policy.resolved.version.carryForwardEnabled,
        allowedLateCount: policy.resolved.version.allowedLateCount,
      }
    : null;
  const lateAllowance = policy.loading ? null : (policy.resolved?.version.allowedLateCount ?? 0);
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

  const mobileCalRetry = mobileCalData.retry;
  const balanceRetry = balance.retry;
  const policyRetry = policy.retry;
  const handleRefreshAttendance = useCallback(() => {
    clearHolidayYearCache();
    clearTamilCalendarCache();
    invalidateCalendarCache('all');
    mobileCalRetry();
    balanceRetry();
    policyRetry();
  }, [mobileCalRetry, balanceRetry, policyRetry]);

  if (isMobile) {
    const traineeCredit = balance.balance?.traineeCredit ?? null;
    const leaveUsedForCard = balance.balance
      ? balance.balance.used
      : traineeCredit
        ? traineeCredit.used
        : null;
    const leaveEarnedForCard = balance.balance?.earned
      ?? (traineeCredit
        ? traineeCredit.earned
        : balance.balance
          ? Math.max(balance.balance.balance + balance.balance.used, balance.balance.balance, 0)
          : null);

    const viewedYear = Number(monthKey.slice(0, 4));
    const todayYear = Number(today.slice(0, 4));
    const earnedBalanceForLop =
      viewedYear === todayYear
        ? leaveEarnedForCard
        : traineeCredit && profile?.joiningDate
          ? traineeCreditDatesForYear(
              profile.joiningDate,
              viewedYear,
              viewedYear < todayYear ? `${viewedYear}-12-31` : monthFirst(monthKey),
            ).length * traineeCredit.monthlyCredit
          : leaveEarnedForCard;

    const mergedDerivedDays =
      balance.derivedDays.length > 0 ? balance.derivedDays : mobileCalData.derivedDays;

    const cachedMonthModel = mobileCalData.getCachedMonthModel(monthKey, profile?.joiningDate, {
      allLeaveRows: balance.leaveRequests,
      derivedDays: mergedDerivedDays,
      earnedBalance: earnedBalanceForLop,
      nonCountingLeaveTypeIds: balance.nonCountingLeaveTypeIds,
    });
    return (
      <PullToRefresh onRefresh={handleRefreshAttendance}>
        <MobileAttendanceCalendar
          profile={profile}
          month={month}
          onChangeMonth={setMonth}
          today={today}
          attendanceRows={mobileCalData.attendanceRows}
          leaveRows={mobileCalData.leaveRows}
          allLeaveRows={balance.leaveRequests}
          derivedDays={mergedDerivedDays}
          nonCountingLeaveTypeIds={balance.nonCountingLeaveTypeIds}
          holidayRows={mobileCalData.holidayRows}
          holidaysMap={mobileCalData.holidaysMap}
          config={config}
          balanceAvailable={balance.balance?.balance ?? null}
          leaveUsed={leaveUsedForCard}
          leaveEarned={leaveEarnedForCard}
          earnedBalanceForLop={earnedBalanceForLop}
          lateAllowance={lateAllowance}
          policySummary={policySummary}
          monthModel={cachedMonthModel}
          tamilDaysByDate={mobileCalData.tamilDaysByDate}
          showTamilCalendar={config.showTamilCalendar}
          loading={mobileCalData.loading}
          error={mobileCalData.error}
          onRetry={mobileCalData.retry}
          view={mobileView}
          onChangeView={setMobileView}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
        />
      </PullToRefresh>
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
