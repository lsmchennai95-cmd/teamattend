import { lazy, Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Leaf,
  Plus,
  RefreshCw,
  ShieldCheck,
  UserX,
  Users,
} from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useUsers } from '@/features/employees/hooks/useEmployees';
import { useAllLeave, useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import AdminOverviewMobile from './AdminOverviewMobile';
import { dayType } from '@/lib/attendanceRules';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDate, monthBounds, officeNow } from '@/utils/date';
import type { DistributionSlice, EmployeeBreakdownPoint, TrendPoint } from './components/AdminTrendChart';

const AdminTrendChart = lazy(() => import('./components/AdminTrendChart'));
const LeaveDistributionChart = lazy(() =>
  import('./components/AdminTrendChart').then((m) => ({ default: m.LeaveDistributionChart })),
);
const EmployeeBreakdownChart = lazy(() =>
  import('./components/AdminTrendChart').then((m) => ({ default: m.EmployeeBreakdownChart })),
);

export default function AdminDashboardPage() {
  const isMobile = useIsMobile();
  if (isMobile) return <AdminOverviewMobile />;
  return <AdminDashboardDesktop />;
}

function AdminDashboardDesktop() {
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const currentMonthKey = today.slice(0, 7);
  const selectedMonthKey = month.format('YYYY-MM');
  const queryLast = selectedMonthKey === currentMonthKey && last > today ? today : last;
  const { config, holidays } = useOfficeConfig();

  const users = useUsers();
  const monthAttendance = useTeamAttendance(first, queryLast);
  const todayAttendance = useTeamAttendance(today, today);
  const onLeave = useLeaveOn(today);
  const allLeave = useAllLeave();

  const employees = useMemo(
    () => users.data.filter((u) => u.role === 'employee' && u.accountStatus === 'active'),
    [users.data],
  );
  const inactiveCount = useMemo(
    () => users.data.filter((u) => u.role === 'employee' && u.accountStatus === 'inactive').length,
    [users.data],
  );
  const byUid = useMemo(() => new Map(users.data.map((u) => [u.uid || u.id, u])), [users.data]);

  const statsToday = useMemo(() => attendanceStats(todayAttendance.data), [todayAttendance.data]);
  const onLeaveUids = useMemo(() => new Set(onLeave.data.map((l) => l.employeeUid)), [onLeave.data]);
  const presentUids = useMemo(() => new Set(todayAttendance.data.map((a) => a.employeeUid)), [todayAttendance.data]);

  const isHolidayToday = dayType(today, config, holidays).kind === 'holiday';
  const absentToday = useMemo(() => {
    if (isHolidayToday) return 0;
    return employees.filter((e) => !presentUids.has(e.uid) && !onLeaveUids.has(e.uid)).length;
  }, [employees, presentUids, onLeaveUids, isHolidayToday]);

  const pendingLeaveCount = useMemo(
    () => allLeave.data.filter((l) => l.status === 'pending').length,
    [allLeave.data],
  );

  const monthTrendData = useMemo<TrendPoint[]>(() => {
    const byDate = new Map<string, { present: number; late: number }>();
    for (const row of monthAttendance.data) {
      const cur = byDate.get(row.attendanceDate) ?? { present: 0, late: 0 };
      if (row.isLate) cur.late += 1;
      else if (row.status === 'Present' || row.status === 'Half Day') cur.present += 1;
      byDate.set(row.attendanceDate, cur);
    }
    return [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => ({ day: date.slice(8), ...counts }));
  }, [monthAttendance.data]);

  const weeklyTrendData = useMemo<TrendPoint[]>(() => monthTrendData.slice(-7), [monthTrendData]);

  const monthLateTotal = useMemo(
    () => monthAttendance.data.filter((r) => r.isLate).length,
    [monthAttendance.data],
  );

  const leaveDistribution = useMemo<DistributionSlice[]>(() => {
    const scoped = allLeave.data.filter((l) => l.endDate >= first && l.startDate <= last);
    const counts = { approved: 0, pending: 0, rejected: 0, cancelled: 0 };
    for (const r of scoped) {
      if (r.status === 'approved' || r.status === 'recorded') counts.approved += 1;
      else if (r.status === 'pending') counts.pending += 1;
      else if (r.status === 'rejected') counts.rejected += 1;
      else if (r.status === 'cancelled') counts.cancelled += 1;
    }
    return [
      { name: 'Approved', value: counts.approved, color: '#16A36A' },
      { name: 'Pending', value: counts.pending, color: '#3157D5' },
      { name: 'Rejected', value: counts.rejected, color: '#DC4545' },
      { name: 'Cancelled', value: counts.cancelled, color: '#94A3B8' },
    ].filter((s) => s.value > 0);
  }, [allLeave.data, first, last]);

  const employeeBreakdown = useMemo<EmployeeBreakdownPoint[]>(() => {
    const byEmp = new Map<string, { onTime: number; late: number; leaveDays: number }>();
    for (const emp of employees) {
      byEmp.set(emp.uid, { onTime: 0, late: 0, leaveDays: 0 });
    }
    for (const row of monthAttendance.data) {
      const cur = byEmp.get(row.employeeUid);
      if (!cur) continue;
      if (row.isLate) cur.late += 1;
      else if (row.status === 'Present' || row.status === 'Half Day') cur.onTime += 1;
    }
    for (const lv of allLeave.data) {
      if (lv.status !== 'approved' && lv.status !== 'recorded') continue;
      if (lv.endDate < first || lv.startDate > last) continue;
      const cur = byEmp.get(lv.employeeUid);
      if (cur) cur.leaveDays += lv.duration || 0;
    }
    return [...byEmp.entries()]
      .map(([uid, counts]) => ({
        name: (byUid.get(uid)?.name ?? 'Employee').split(' ')[0],
        ...counts,
      }))
      .filter((r) => r.onTime + r.late + r.leaveDays > 0)
      .slice(0, 10);
  }, [employees, monthAttendance.data, allLeave.data, first, last, byUid]);

  const lateLeaderboard = useMemo(() => {
    const counts = new Map<string, { count: number; minutes: number }>();
    for (const row of monthAttendance.data) {
      if (!row.isLate) continue;
      const cur = counts.get(row.employeeUid) ?? { count: 0, minutes: 0 };
      cur.count += 1;
      cur.minutes += row.lateMinutes || 0;
      counts.set(row.employeeUid, cur);
    }
    return [...counts.entries()]
      .map(([uid, info]) => ({ uid, name: byUid.get(uid)?.name ?? 'Employee', ...info }))
      .sort((a, b) => b.count - a.count || b.minutes - a.minutes)
      .slice(0, 5);
  }, [monthAttendance.data, byUid]);

  const leaveTodayList = useMemo(
    () =>
      onLeave.data.map((l) => ({
        id: l.id,
        uid: l.employeeUid,
        name: byUid.get(l.employeeUid)?.name ?? 'Employee',
        type: l.leaveType,
        until: l.endDate,
      })),
    [onLeave.data, byUid],
  );

  const refreshAll = () => {
    users.retry();
    monthAttendance.retry();
    todayAttendance.retry();
    onLeave.retry();
    allLeave.retry();
  };

  return (
    <>
      <PageHeader
        compact={false}
        eyebrow="WORKSPACE"
        title="Dashboard"
        description="Overview of your organization's attendance and workforce activity."
        actions={
          <div className="action-row" style={{ flexWrap: 'wrap' }}>
            <MonthPicker month={month} onChange={setMonth} />
            <button type="button" className="btn ghost" onClick={refreshAll} title="Refresh dashboard data">
              <RefreshCw size={15} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <Link className="btn primary" to="/admin/employees">
              <Plus size={16} aria-hidden="true" />
              <span>Add employee</span>
            </Link>
          </div>
        }
      />

      <div className="stats-grid stats-grid-6">
        <StatCard
          icon={<Users size={22} />}
          label="Total employees"
          value={users.error ? '—' : String(employees.length)}
          note={users.error ? 'Could not load' : `${inactiveCount} inactive · active roster`}
          tone="blue"
        />
        <StatCard
          icon={<CheckCircle2 size={22} />}
          label="Present today"
          value={todayAttendance.error ? '—' : String(statsToday.presentDays)}
          note={
            todayAttendance.error
              ? 'Could not load'
              : `${employees.length ? Math.round((statsToday.presentDays / employees.length) * 100) : 0}% of active team`
          }
          tone="green"
        />
        <StatCard
          icon={<UserX size={22} />}
          label="Absent today"
          value={todayAttendance.error || users.error ? '—' : String(absentToday)}
          note={isHolidayToday ? 'Holiday / Sunday' : 'Not clocked in'}
          tone="danger"
        />
        <StatCard
          icon={<Leaf size={22} />}
          label="On leave"
          value={onLeave.error ? '—' : String(onLeaveUids.size)}
          note={onLeave.error ? 'Could not load' : formatDate(today, 'D MMM YYYY')}
          tone="purple"
        />
        <StatCard
          icon={<AlarmClock size={22} />}
          label="Late arrivals"
          value={todayAttendance.error ? '—' : String(statsToday.lateDays)}
          note={monthAttendance.error ? 'Could not load' : `${monthLateTotal} in ${month.format('MMM YYYY')}`}
          tone="orange"
        />
        <StatCard
          icon={<CalendarClock size={22} />}
          label="Pending leave requests"
          value={allLeave.error ? '—' : String(pendingLeaveCount)}
          note={allLeave.error ? 'Could not load' : 'Awaiting review'}
          tone="blue"
        />
      </div>

      <div className="dashboard-charts-grid">
        <Card
          title="Weekly attendance trends"
          subtitle="Most recent 7 recorded days (on-time vs. late)"
          action={
            <Link className="inline-link" to="/admin/attendance">
              View records <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {monthAttendance.error ? (
            <InlineError message={monthAttendance.error} onRetry={monthAttendance.retry} />
          ) : monthAttendance.loading ? (
            <SkeletonRows rows={4} />
          ) : weeklyTrendData.length ? (
            <Suspense fallback={<SkeletonRows rows={3} />}>
              <AdminTrendChart data={weeklyTrendData} />
            </Suspense>
          ) : (
            <EmptyState text="Weekly attendance trends will appear as employees clock in." />
          )}
        </Card>

        <Card
          title="Monthly attendance overview"
          subtitle={`${month.format('MMMM YYYY')} daily on-time vs. late arrivals`}
          action={
            <Link className="inline-link" to="/admin/reports">
              Reports <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {monthAttendance.error ? (
            <InlineError message={monthAttendance.error} onRetry={monthAttendance.retry} />
          ) : monthAttendance.loading ? (
            <SkeletonRows rows={4} />
          ) : monthTrendData.length ? (
            <Suspense fallback={<SkeletonRows rows={3} />}>
              <AdminTrendChart data={monthTrendData} />
            </Suspense>
          ) : (
            <EmptyState text="No attendance recorded for the selected month yet." />
          )}
        </Card>

        <Card
          title="Leave distribution"
          subtitle={`Requests overlapping ${month.format('MMMM YYYY')}`}
          action={
            <Link className="inline-link" to="/admin/leave-records">
              Manage leave <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {allLeave.error ? (
            <InlineError message={allLeave.error} onRetry={allLeave.retry} />
          ) : allLeave.loading ? (
            <SkeletonRows rows={4} />
          ) : leaveDistribution.length ? (
            <>
              <div className="cal-legend" style={{ marginBottom: 8 }}>
                {leaveDistribution.map((s) => (
                  <span key={s.name}>
                    <i className="dot" style={{ background: s.color }} aria-hidden="true" /> {s.name} ({s.value})
                  </span>
                ))}
              </div>
              <Suspense fallback={<SkeletonRows rows={3} />}>
                <LeaveDistributionChart data={leaveDistribution} />
              </Suspense>
            </>
          ) : (
            <EmptyState text="No leave requests recorded in this period." />
          )}
        </Card>

        <Card
          title="Employee attendance breakdown"
          subtitle={`On-time, late & leave days per employee (${month.format('MMM YYYY')})`}
          action={
            <Link className="inline-link" to="/admin/employees">
              Directory <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {monthAttendance.error || users.error ? (
            <InlineError
              message={monthAttendance.error ?? users.error ?? 'Could not load'}
              onRetry={() => {
                monthAttendance.retry();
                users.retry();
              }}
            />
          ) : monthAttendance.loading || users.loading ? (
            <SkeletonRows rows={4} />
          ) : employeeBreakdown.length ? (
            <Suspense fallback={<SkeletonRows rows={3} />}>
              <EmployeeBreakdownChart data={employeeBreakdown} />
            </Suspense>
          ) : (
            <EmptyState text="Employee attendance breakdown will appear as records are logged." />
          )}
        </Card>
      </div>

      <div className="admin-lower-grid">
        <Card
          title="Late arrivals this month"
          subtitle="Employees with the most late clock-ins"
          action={
            <Link className="inline-link" to="/admin/reports">
              Reports <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {monthAttendance.error || users.error ? (
            <InlineError
              message={monthAttendance.error ?? users.error ?? 'Could not load'}
              onRetry={() => {
                monthAttendance.retry();
                users.retry();
              }}
            />
          ) : lateLeaderboard.length ? (
            <div className="activity-list">
              {lateLeaderboard.map((row) => (
                <Link key={row.uid} className="activity-row link-row" to={`/admin/employees/${row.uid}`}>
                  <Avatar name={row.name} size={34} />
                  <div className="activity-copy">
                    <b>{row.name}</b>
                    <small>{row.minutes} min total</small>
                  </div>
                  <StatusBadge tone="orange">{row.count} late</StatusBadge>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState text="No late arrivals recorded this month." />
          )}
        </Card>

        <Card
          title="Who is on leave today"
          subtitle={formatDate(today, 'ddd, D MMM YYYY')}
          action={
            <Link className="inline-link" to="/admin/leave-records">
              Leave records <ArrowRight size={14} aria-hidden="true" />
            </Link>
          }
        >
          {onLeave.error || users.error ? (
            <InlineError
              message={onLeave.error ?? users.error ?? 'Could not load'}
              onRetry={() => {
                onLeave.retry();
                users.retry();
              }}
            />
          ) : leaveTodayList.length ? (
            <div className="activity-list">
              {leaveTodayList.map((item) => (
                <Link key={item.id} className="activity-row link-row" to={`/admin/employees/${item.uid}`}>
                  <Avatar name={item.name} size={34} />
                  <div className="activity-copy">
                    <b>{item.name}</b>
                    <small>Until {formatDate(item.until, 'D MMM')}</small>
                  </div>
                  <StatusBadge tone="purple">{item.type}</StatusBadge>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState text="Everyone else is scheduled to work today." />
          )}
        </Card>
      </div>

      <div className="data-note">
        <ShieldCheck size={15} aria-hidden="true" /> Admin data is available only to authorized TeamAttend
        administrators.
      </div>
    </>
  );
}
