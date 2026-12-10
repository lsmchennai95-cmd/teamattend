import { useMemo, useState } from 'react';
import { AlarmClock, ArrowRight, CalendarDays, Clock3, Leaf, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { leaveDaysByDate, leaveDaysInRange } from '@/services/leave/leaveUsage';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { monthBounds, officeNow } from '@/utils/date';
import { AttendanceOverviewCard } from './components/AttendanceOverviewCard';
import { LeaveBalanceCard } from './components/LeaveBalanceCard';
import { RecentActivityCard } from './components/RecentActivityCard';
import { TodayAttendanceCard } from './components/TodayAttendanceCard';

const greeting = () => {
  const h = officeNow().hour();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export default function EmployeeDashboardPage() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);

  const todayRow = useAttendanceDay(profile?.uid, today);
  const monthRows = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const clock = useClock();
  const balance = useLeaveBalance(profile);

  const stats = useMemo(() => attendanceStats(monthRows.data), [monthRows.data]);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);
  const leaveDays = useMemo(() => leaveDaysInRange(leave.data, first, last), [leave.data, first, last]);

  const attendance = todayRow.data;
  const clockedIn = Boolean(attendance?.clockInAt);
  const clockedOut = Boolean(attendance?.clockOutAt);
  const balanceValue = !balance.error && !balance.noPolicyAssigned && balance.balance ? days(balance.balance.balance) : '—';
  const balanceNote = balance.error
    ? 'Could not load'
    : balance.loading
      ? 'Loading…'
      : balance.noPolicyAssigned
        ? 'No policy assigned'
        : 'Days available';

  return (
    <>
      <PageHeader
        compact={false}
        eyebrow={
          <>
            <Sparkles size={14} /> YOUR WORKSPACE
          </>
        }
        title={
          <>
            {greeting()}, {profile?.name?.split(' ')[0] ?? 'there'} <span className="wave">✦</span>
          </>
        }
        description="Here’s your attendance overview for today."
        actions={
          <>
            <span className="status-pill">
              <span className={`status-dot ${attendance ? 'green' : ''}`} />
              {attendance ? attendance.status : 'Not clocked in'}
            </span>
            <button
              className="btn primary"
              onClick={() => (clockedIn ? clock.clockOut(today) : clock.clockIn())}
              disabled={clock.busy || clockedOut || todayRow.loading || (!clockedIn && clock.blockedReason !== null)}
              title={!clockedIn && clock.blockedReason ? clock.blockedReason : undefined}
            >
              <Clock3 size={16} />
              {clock.busy
                ? 'Updating…'
                : clockedOut
                  ? 'Day complete'
                  : clockedIn
                    ? 'Clock out'
                    : clock.blockedReason
                      ? 'Holiday'
                      : 'Clock in'}
              <ArrowRight size={15} />
            </button>
          </>
        }
      />
      <div className="stats-grid">
        <StatCard
          icon={<CalendarDays />}
          label="Present days"
          value={monthRows.error ? '—' : String(stats.presentDays)}
          note={monthRows.error ? 'Could not load' : 'This month'}
          tone="green"
        />
        <StatCard
          icon={<AlarmClock />}
          label="Late arrivals"
          value={monthRows.error ? '—' : String(stats.lateDays)}
          note={monthRows.error ? 'Could not load' : 'This month'}
          tone="orange"
        />
        <StatCard
          icon={<Leaf />}
          label="Leave used"
          value={leave.error ? '—' : leaveDays.toFixed(1)}
          note={leave.error ? 'Could not load' : 'This month'}
          tone="purple"
        />
        <StatCard icon={<Wallet />} label="Leave balance" value={balanceValue} note={balanceNote} tone="blue" />
      </div>
      <div className="content-grid">
        <TodayAttendanceCard attendance={attendance} error={todayRow.error} onRetry={todayRow.retry} />
        <LeaveBalanceCard
          balance={balance.balance}
          loading={balance.loading}
          error={balance.error}
          noPolicyAssigned={balance.noPolicyAssigned}
          onRetry={balance.retry}
        />
        <AttendanceOverviewCard
          month={month}
          onMonthChange={setMonth}
          rows={monthRows.data}
          leaveByDate={leaveByDate}
          presentDays={stats.presentDays}
          lateDays={stats.lateDays}
          leaveDays={leaveDays}
          error={monthRows.error ?? leave.error}
          onRetry={() => {
            monthRows.retry();
            leave.retry();
          }}
        />
        <RecentActivityCard rows={monthRows.data} error={monthRows.error} onRetry={monthRows.retry} />
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Attendance and leave information is private to your account.
      </div>
    </>
  );
}
