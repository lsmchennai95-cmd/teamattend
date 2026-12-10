import { lazy, Suspense, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, ArrowRight, CheckCircle2, Leaf, Plus, ShieldCheck, UserX } from 'lucide-react';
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
import { useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType } from '@/lib/attendanceRules';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDate, monthBounds, officeNow } from '@/utils/date';
import type { TrendPoint } from './components/AdminTrendChart';

const AdminTrendChart = lazy(() => import('./components/AdminTrendChart'));

export default function AdminDashboardPage() {
  const today = useOfficeToday();
  const { first } = monthBounds(officeNow());
  const { config, holidays } = useOfficeConfig();

  const users = useUsers();
  const monthAttendance = useTeamAttendance(first, today);
  const onLeave = useLeaveOn(today);

  const employees = useMemo(
    () => users.data.filter((u) => u.role === 'employee' && u.accountStatus === 'active'),
    [users.data],
  );
  const byUid = useMemo(() => new Map(users.data.map((u) => [u.uid || u.id, u])), [users.data]);

  const todayRows = useMemo(
    () => monthAttendance.data.filter((a) => a.attendanceDate === today),
    [monthAttendance.data, today],
  );
  const statsToday = useMemo(() => attendanceStats(todayRows), [todayRows]);
  const onLeaveUids = useMemo(() => new Set(onLeave.data.map((l) => l.employeeUid)), [onLeave.data]);
  const presentUids = useMemo(() => new Set(todayRows.map((a) => a.employeeUid)), [todayRows]);

  const isHolidayToday = dayType(today, config, holidays).kind === 'holiday';
  const absentToday = useMemo(() => {
    if (isHolidayToday) return 0;
    return employees.filter((e) => !presentUids.has(e.uid) && !onLeaveUids.has(e.uid)).length;
  }, [employees, presentUids, onLeaveUids, isHolidayToday]);

  const trendData = useMemo<TrendPoint[]>(() => {
    const byDate = new Map<string, { present: number; late: number }>();
    for (const row of monthAttendance.data) {
      const cur = byDate.get(row.attendanceDate) ?? { present: 0, late: 0 };
      if (row.isLate) cur.late += 1;
      else if (row.status === 'Present' || row.status === 'Half Day') cur.present += 1;
      byDate.set(row.attendanceDate, cur);
    }
    return [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, counts]) => ({ day: date.slice(8), ...counts }));
  }, [monthAttendance.data]);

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

  return (
    <>
      <PageHeader
        compact={false}
        eyebrow="ADMINISTRATION"
        title="Team overview"
        description="Live attendance, late arrivals, and leave across your team today."
        actions={
          <Link className="btn primary" to="/admin/employees">
            <Plus size={16} aria-hidden="true" />
            <span>Add employee</span>
          </Link>
        }
      />

      <div className="stats-grid">
        <StatCard
          icon={<CheckCircle2 size={22} />}
          label="Present today"
          value={monthAttendance.error ? '—' : String(statsToday.presentDays)}
          note={monthAttendance.error ? 'Could not load' : `${employees.length} active employees`}
          tone="green"
        />
        <StatCard
          icon={<UserX size={22} />}
          label="Absent"
          value={monthAttendance.error || users.error ? '—' : String(absentToday)}
          note={isHolidayToday ? 'Holiday / Sunday' : 'Not clocked in'}
          tone="danger"
        />
        <StatCard
          icon={<AlarmClock size={22} />}
          label="Late"
          value={monthAttendance.error ? '—' : String(statsToday.lateDays)}
          note={monthAttendance.error ? 'Could not load' : 'Today'}
          tone="orange"
        />
        <StatCard
          icon={<Leaf size={22} />}
          label="On leave"
          value={onLeave.error ? '—' : String(onLeaveUids.size)}
          note={onLeave.error ? 'Could not load' : 'Today'}
          tone="purple"
        />
      </div>

      <div className="admin-lower-grid">
        <Card
          title="Attendance trend"
          subtitle="Daily on-time vs. late arrivals this month"
          className="admin-trend-card"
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
          ) : trendData.length ? (
            <>
              <div className="cal-legend" style={{ marginBottom: 12 }}>
                <span>
                  <i className="dot present" aria-hidden="true" /> On time
                </span>
                <span>
                  <i className="dot late" aria-hidden="true" /> Late
                </span>
              </div>
              <Suspense fallback={<SkeletonRows rows={3} />}>
                <AdminTrendChart data={trendData} />
              </Suspense>
            </>
          ) : (
            <EmptyState
              text="Attendance trends will appear as your team clocks in."
              action={
                <Link className="btn subtle" to="/admin/reports">
                  Open reports
                </Link>
              }
            />
          )}
        </Card>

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
        <ShieldCheck size={15} aria-hidden="true" /> Admin data is available only to authorized accounts configured by
        your Firebase project.
      </div>
    </>
  );
}
