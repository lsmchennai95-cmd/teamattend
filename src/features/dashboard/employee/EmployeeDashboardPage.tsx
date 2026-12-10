import { useMemo, useState } from 'react';
import { AlarmClock, ArrowRight, CalendarDays, Clock3, Leaf, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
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

export default function EmployeeDashboardPage() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);

  const todayRow = useAttendanceDay(profile?.uid, today);
  const monthRows = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const clock = useClock();

  const stats = useMemo(() => attendanceStats(monthRows.data), [monthRows.data]);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);
  const leaveDays = useMemo(() => leaveDaysInRange(leave.data, first, last), [leave.data, first, last]);

  const attendance = todayRow.data;
  const clockedIn = Boolean(attendance?.clockInAt);
  const clockedOut = Boolean(attendance?.clockOutAt);
  const error = todayRow.error ?? monthRows.error ?? leave.error;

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
      {error && <Alert tone="error">{error}</Alert>}
      <div className="stats-grid">
        <StatCard
          icon={<CalendarDays />}
          label="Present days"
          value={String(stats.presentDays)}
          note="This month"
          tone="green"
        />
        <StatCard
          icon={<AlarmClock />}
          label="Late arrivals"
          value={String(stats.lateDays)}
          note="This month"
          tone="orange"
        />
        <StatCard icon={<Leaf />} label="Leave used" value={leaveDays.toFixed(1)} note="This month" tone="purple" />
        <StatCard icon={<Wallet />} label="Leave balance" value="—" note="Configure leave policy" tone="blue" />
      </div>
      <div className="content-grid">
        <TodayAttendanceCard attendance={attendance} />
        <LeaveBalanceCard />
        <AttendanceOverviewCard
          month={month}
          onMonthChange={setMonth}
          rows={monthRows.data}
          leaveByDate={leaveByDate}
          presentDays={stats.presentDays}
          lateDays={stats.lateDays}
          leaveDays={leaveDays}
        />
        <RecentActivityCard rows={monthRows.data} />
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Attendance and leave information is private to your account.
      </div>
    </>
  );
}
