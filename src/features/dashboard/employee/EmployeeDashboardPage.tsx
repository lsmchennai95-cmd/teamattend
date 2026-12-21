import { useMemo, useState } from 'react';
import {
  AlarmClock,
  CalendarCheck,
  CalendarDays,
  Clock3,
  FileText,
  Fingerprint,
  Leaf,
  ShieldCheck,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { InlineError } from '@/components/feedback/InlineError';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Dialog';
import { HeroBanner } from '@/components/ui/HeroBanner';
import { QuickTile } from '@/components/ui/QuickTile';
import { StatCard } from '@/components/ui/StatCard';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import { useSession } from '@/features/auth/hooks/useSession';
import { MonthCalendar } from '@/features/calendar/components/MonthCalendar';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { workingMinutesBetween } from '@/services/attendance/lateness';
import { leaveDaysByDate, leaveDaysInRange } from '@/services/leave/leaveUsage';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow, toJsDate } from '@/utils/date';
import { useIsMobile } from '@/hooks/useIsMobile';
import EmployeeHomeMobile from './EmployeeHomeMobile';
import { LeaveBalanceCard } from './components/LeaveBalanceCard';
import { RecentActivityCard } from './components/RecentActivityCard';
import { findActiveLeaveForDate, isHalfDayLeaveOnDate } from './utils/todayLeaveState';

const greeting = () => {
  const h = officeNow().hour();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export default function EmployeeDashboardPage() {
  const isMobile = useIsMobile();
  if (isMobile) return <EmployeeHomeMobile />;
  return <EmployeeDashboardDesktop />;
}

function EmployeeDashboardDesktop() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const [profileOpen, setProfileOpen] = useState(false);
  const { first, last } = monthBounds(month);

  const { holidays } = useOfficeConfig();
  const todayRow = useAttendanceDay(profile?.uid, today);
  const monthRows = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const clock = useClock();
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, today.slice(0, 7));

  const stats = useMemo(() => attendanceStats(monthRows.data), [monthRows.data]);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);
  const leaveDays = useMemo(() => {
    const base = leaveDaysInRange(leave.data, first, last);
    const derivedPaid = balance.derivedDays.reduce(
      (sum, d) =>
        d.status === 'active' && d.chargeDate >= first && d.chargeDate <= last
          ? sum + d.paidPortion
          : sum,
      0,
    );
    return Math.round((base + derivedPaid) * 100) / 100;
  }, [leave.data, balance.derivedDays, first, last]);
  const holidayList = useMemo(
    () => [...holidays.entries()].map(([date, name]) => ({ date, name, active: true })),
    [holidays],
  );

  const attendance = todayRow.data;
  const clockedIn = Boolean(attendance?.clockInAt);
  const clockedOut = Boolean(attendance?.clockOutAt);
  const firstName = profile?.name?.trim().split(' ')[0] ?? 'there';
  const todayLeave = useMemo(() => findActiveLeaveForDate(leave.data, today), [leave.data, today]);
  const isFullLeaveToday = Boolean(
    !clockedIn && todayLeave && !isHalfDayLeaveOnDate(todayLeave, today),
  );

  const statusLine = todayRow.error
    ? 'Could not check today’s clock-in status.'
    : clock.blockedReason
      ? clock.blockedReason
      : isFullLeaveToday
        ? 'You are on leave today. Cancel your leave to check in.'
        : clockedOut
          ? `Day complete · clocked out at ${formatTime(attendance?.clockOutAt)}.`
          : clockedIn
            ? attendance?.isLate
              ? `Clocked in late (${attendance.lateMinutes} min after threshold).`
              : 'You clocked in on time today.'
            : 'You haven’t clocked in yet today.';

  const elapsedMinutes = useMemo(() => {
    if (!attendance?.clockInAt) return 0;
    if (attendance.clockOutAt) return attendance.workingMinutes;
    const clockInDate = toJsDate(attendance.clockInAt);
    return clockInDate ? workingMinutesBetween(clockInDate, new Date()) : 0;
  }, [attendance]);

  const clockCaption = clockedOut ? 'CLOCKED OUT AT' : clockedIn ? 'CLOCKED IN AT' : 'TODAY’S CLOCK';
  const clockTime = clockedOut
    ? formatTime(attendance?.clockOutAt)
    : clockedIn
      ? formatTime(attendance?.clockInAt)
      : '--:--';
  const elapsedLine = clockedOut
    ? `${formatDuration(attendance?.workingMinutes)} worked`
    : clockedIn
      ? `${formatDuration(elapsedMinutes)} elapsed`
      : clock.blockedReason ?? 'Ready to clock in';

  const actionLabel = clock.busy
    ? 'Updating…'
    : clockedOut
      ? 'Day complete'
      : clockedIn
        ? 'Clock out'
        : isFullLeaveToday
          ? 'Locked · on leave'
          : clock.blockedReason
            ? 'Holiday'
            : 'Clock in';
  const actionDisabled =
    clock.busy ||
    clockedOut ||
    todayRow.loading ||
    (!clockedIn && (clock.blockedReason !== null || isFullLeaveToday));

  const curMonth = balance.balance?.current;
  const freeLeft = curMonth ? Math.max(0, curMonth.freeLates - curMonth.lateCount) : null;
  const monthlyEntitlement = policy.resolved?.version.monthlyLeaveCredit ?? curMonth?.accrual ?? null;

  const policySentence = policy.resolved
    ? `${days(policy.resolved.version.monthlyLeaveCredit)}d/month · ${policy.resolved.version.allowedLateCount} free lates · ${days(policy.resolved.version.lateDeduction)}d per extra late`
    : null;

  const balanceValue =
    !balance.error && !balance.noPolicyAssigned && balance.balance ? days(balance.balance.balance) : '—';
  const balanceNote = balance.error
    ? 'Could not load'
    : balance.loading
      ? 'Loading…'
      : balance.noPolicyAssigned
        ? 'No policy assigned'
        : 'days available';

  return (
    <>
      {/* Desktop Hero Banner (>= 768px) */}
      <HeroBanner
        greeting={`${greeting()}, ${firstName}`}
        statusLine={statusLine}
        clockCaption={clockCaption}
        clockTime={clockTime}
        elapsedLine={elapsedLine}
        actionLabel={actionLabel}
        actionDisabled={actionDisabled}
        actionTitle={!clockedIn ? (isFullLeaveToday ? 'You are on leave today. Cancel your leave to check in.' : clock.blockedReason ?? undefined) : undefined}
        onAction={() => {
          if (clockedIn) {
            void clock.clockOut();
          } else {
            void clock.clockIn().then((err) => {
              if (err) {
                todayRow.retry();
                leave.retry();
                balance.retry();
              }
            });
          }
        }}
        extra={todayRow.error ? <InlineError message={todayRow.error} onRetry={todayRow.retry} /> : undefined}
      />

      {/* Mobile Overlapping Clock Card (< 768px) */}
      <section className="mobile-clock-card" aria-label="Clock in and out">
        <div className="mobile-clock-head">
          <div>
            <span className="mobile-clock-caption">{clockCaption}</span>
            <strong className="mobile-clock-time" aria-live="polite">
              {clockTime}
            </strong>
          </div>
          <span className={`badge ${attendance?.isLate ? 'orange' : clockedIn ? 'green' : 'grey'}`}>
            {attendance ? attendance.status : 'Not clocked in'}
          </span>
        </div>
        <p className="mobile-clock-status" aria-live="polite">
          {statusLine}
        </p>
        {todayRow.error && <InlineError message={todayRow.error} onRetry={todayRow.retry} />}
        <Button
          variant="primary"
          fullWidth
          className="mobile-clock-btn"
          disabled={actionDisabled}
          onClick={() => (clockedIn ? void clock.clockOut() : void clock.clockIn())}
        >
          <Clock3 size={18} aria-hidden="true" />
          <span>{actionLabel}</span>
        </Button>
      </section>

      {/* Mobile Quick Access 3-column pastel tiles (< 768px) */}
      <section className="mobile-quick-section" aria-label="Quick access">
        <h2 className="mobile-section-title">Quick access</h2>
        <div className="quick-tile-grid">
          <QuickTile
            icon={<Clock3 size={18} />}
            title="Clock"
            subtitle={clockedOut ? 'Done today' : clockedIn ? 'Clock out' : 'Clock in'}
            tone="green"
            onClick={() => {
              if (!actionDisabled) void (clockedIn ? clock.clockOut() : clock.clockIn());
            }}
          />
          <QuickTile
            to="/employee/attendance"
            icon={<Fingerprint size={18} />}
            title="Attendance"
            subtitle="Logs & hours"
            tone="blue"
          />
          <QuickTile
            to="/employee/leave"
            icon={<Leaf size={18} />}
            title="Leave"
            subtitle="Record or view"
            tone="purple"
          />
          <QuickTile
            to="/employee/summary"
            icon={<FileText size={18} />}
            title="Summary"
            subtitle="Monthly ledger"
            tone="orange"
          />
          <QuickTile
            to="/employee/calendar"
            icon={<CalendarDays size={18} />}
            title="Calendar"
            subtitle="Holidays & off"
            tone="blue"
          />
          <QuickTile
            icon={<UserCheck size={18} />}
            title="Profile"
            subtitle={profile?.employeeId ?? 'Details'}
            tone="neutral"
            onClick={() => setProfileOpen(true)}
          />
        </div>
      </section>

      {/* KPI Row */}
      <div className="stats-grid desktop-kpis">
        <StatCard
          icon={<CalendarCheck size={22} />}
          label="Present days"
          value={monthRows.error ? '—' : String(stats.presentDays)}
          note={monthRows.error ? 'Could not load' : month.format('MMMM YYYY')}
          tone="green"
        />
        <StatCard
          icon={<AlarmClock size={22} />}
          label="Late arrivals"
          value={monthRows.error ? '—' : String(stats.lateDays)}
          note={
            monthRows.error
              ? 'Could not load'
              : freeLeft !== null
                ? `${freeLeft} free lates left`
                : 'This month'
          }
          tone="orange"
        />
        <StatCard
          icon={<Leaf size={22} />}
          label="Leave used"
          value={leave.error ? '—' : days(leaveDays)}
          note={
            leave.error
              ? 'Could not load'
              : monthlyEntitlement !== null
                ? `of ${days(monthlyEntitlement)} this month`
                : 'This month'
          }
          tone="purple"
        />
        <StatCard icon={<Wallet size={22} />} label="Leave balance" value={balanceValue} note={balanceNote} tone="blue" />
      </div>

      {/* Lower Row */}
      <div className="dashboard-lower-grid">
        <Card
          title="Month calendar"
          subtitle={month.format('MMMM YYYY')}
          className="dashboard-calendar-card"
          action={<MonthPicker month={month} onChange={setMonth} />}
        >
          {(monthRows.error || leave.error) && (
            <InlineError
              message={monthRows.error ?? leave.error ?? 'Could not load calendar'}
              onRetry={() => {
                monthRows.retry();
                leave.retry();
              }}
            />
          )}
          <MonthCalendar
            month={month}
            today={today}
            attendance={monthRows.data}
            leaveByDate={leaveByDate}
            holidays={holidayList}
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

        <div className="dashboard-balance-wrap">
          <div className="desktop-only-block">
            <LeaveBalanceCard
              balance={balance.balance}
              loading={balance.loading}
              error={balance.error}
              noPolicyAssigned={balance.noPolicyAssigned}
              policySummary={policySentence}
              onRetry={balance.retry}
            />
          </div>
          <div className="mobile-only-block">
            <LeaveBalanceCard
              balance={balance.balance}
              loading={balance.loading}
              error={balance.error}
              noPolicyAssigned={balance.noPolicyAssigned}
              policySummary={policySentence}
              onRetry={balance.retry}
              compact
            />
          </div>
        </div>

        <RecentActivityCard
          rows={monthRows.data}
          loading={monthRows.loading}
          error={monthRows.error}
          onRetry={monthRows.retry}
        />
      </div>

      <div className="data-note">
        <ShieldCheck size={15} aria-hidden="true" /> Attendance and leave information is private to your account.
      </div>

      <Modal open={profileOpen} title="My profile" onClose={() => setProfileOpen(false)}>
        <dl className="kv-list">
          <div className="kv-row">
            <dt>Name</dt>
            <dd>{profile?.name ?? '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Employee ID</dt>
            <dd>{profile?.employeeId ?? '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Email</dt>
            <dd>{profile?.email ?? '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Employment</dt>
            <dd>{profile?.employmentType ?? '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Joining date</dt>
            <dd>{profile?.joiningDate ? formatDate(profile.joiningDate, 'D MMM YYYY') : '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Policy in force</dt>
            <dd>{policy.resolved ? `${policy.resolved.policy.name} (${policy.resolved.version.id})` : 'None'}</dd>
          </div>
        </dl>
      </Modal>
    </>
  );
}
