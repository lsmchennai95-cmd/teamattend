import { useMemo, useState } from 'react';
import { AlarmClock, AlertCircle, Bell, BellRing, CheckCircle2, Leaf, UserX } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet, ListRow, PageHeader, StatTile, StatusChip } from '@/components/mobile';
import { Avatar } from '@/components/ui/Avatar';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useSession } from '@/features/auth/hooks/useSession';
import { useUsers } from '@/features/employees/hooks/useEmployees';
import { useAllLeave, useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useMyNotifications } from '@/features/notifications/useNotifications';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType } from '@/lib/attendanceRules';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDate, formatDateTime } from '@/utils/date';

export default function AdminOverviewMobile() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const { config, holidays } = useOfficeConfig();
  const users = useUsers();
  const todayAttendance = useTeamAttendance(today, today);
  const onLeave = useLeaveOn(today);
  const allLeave = useAllLeave();
  const notifications = useMyNotifications(profile?.uid);
  const [notifOpen, setNotifOpen] = useState(false);

  const employees = useMemo(
    () => users.data.filter((u) => u.role === 'employee' && u.accountStatus === 'active'),
    [users.data],
  );
  const byUid = useMemo(() => new Map(users.data.map((u) => [u.uid || u.id, u])), [users.data]);

  const statsToday = useMemo(() => attendanceStats(todayAttendance.data), [todayAttendance.data]);
  const onLeaveUids = useMemo(() => new Set(onLeave.data.map((l) => l.employeeUid)), [onLeave.data]);
  const presentUids = useMemo(() => new Set(todayAttendance.data.map((a) => a.employeeUid)), [todayAttendance.data]);

  const isHolidayToday = dayType(today, config, holidays).kind === 'holiday';
  const absentEmployees = useMemo(() => {
    if (isHolidayToday) return [];
    return employees.filter((e) => !presentUids.has(e.uid) && !onLeaveUids.has(e.uid));
  }, [employees, presentUids, onLeaveUids, isHolidayToday]);

  const upcomingLeaveCount = useMemo(
    () =>
      allLeave.data.filter(
        (l) => (l.status === 'approved' || l.status === 'recorded') && (l.endDate || l.startDate) >= today,
      ).length,
    [allLeave.data, today],
  );

  const lateToday = useMemo(
    () =>
      todayAttendance.data
        .filter((a) => a.isLate)
        .map((a) => ({
          uid: a.employeeUid,
          name: byUid.get(a.employeeUid)?.name ?? 'Employee',
          lateMinutes: a.lateMinutes,
        }))
        .sort((a, b) => b.lateMinutes - a.lateMinutes),
    [todayAttendance.data, byUid],
  );

  const presentOnly = Math.max(0, statsToday.presentDays - statsToday.lateDays);
  const lateCount = statsToday.lateDays;
  const leaveCount = onLeave.data.length;
  const absentCount = absentEmployees.length;
  const totalHeadcount = Math.max(employees.length, presentOnly + lateCount + leaveCount + absentCount, 1);
  const attendanceRate =
    employees.length > 0 ? Math.round(((presentOnly + lateCount) / employees.length) * 100) : 0;

  const loading = users.loading || todayAttendance.loading || onLeave.loading;
  const anyError = users.error ?? todayAttendance.error ?? onLeave.error ?? allLeave.error;

  return (
    <div className="m-stack">
      <PageHeader
        title="Overview"
        subtitle={formatDate(today, 'ddd, D MMM YYYY · IST')}
        action={
          <button
            type="button"
            className="m-home-bell-btn"
            aria-label={notifications.unreadCount > 0 ? `Notifications, ${notifications.unreadCount} unread` : 'Notifications'}
            onClick={() => {
              setNotifOpen(true);
              if (notifications.unreadCount > 0) void notifications.markAllRead();
            }}
          >
            <Bell size={19} aria-hidden="true" />
            {notifications.unreadCount > 0 && <span className="m-home-bell-dot" aria-hidden="true" />}
          </button>
        }
      />

      {anyError && (
        <InlineError
          message={anyError}
          onRetry={() => {
            users.retry();
            todayAttendance.retry();
            onLeave.retry();
            allLeave.retry();
          }}
        />
      )}

      <div className="m-grid-2">
        <StatTile
          label="Present"
          value={String(statsToday.presentDays)}
          icon={<CheckCircle2 size={15} />}
          tone="green"
        />
        <StatTile label="Late" value={String(lateCount)} icon={<AlarmClock size={15} />} tone="late" />
        <StatTile label="On leave" value={String(leaveCount)} icon={<Leaf size={15} />} tone="blue" />
        <StatTile label="Absent" value={String(absentCount)} icon={<UserX size={15} />} tone="red" />
      </div>

      <div className="m-card">
        <div className="m-card-head">
          <div>
            <h2 className="m-card-title">Attendance rate</h2>
            <p className="m-card-sub">
              {isHolidayToday ? 'Holiday / Weekly off today' : `${presentOnly + lateCount} of ${employees.length} active employees`}
            </p>
          </div>
          <strong style={{ fontSize: 18, color: 'var(--ta-m-accent)' }}>{attendanceRate}%</strong>
        </div>
        <div className="m-stacked-bar" aria-label="Today's attendance breakdown">
          <div className="m-seg-present" style={{ width: `${(presentOnly / totalHeadcount) * 100}%` }} />
          <div className="m-seg-late" style={{ width: `${(lateCount / totalHeadcount) * 100}%` }} />
          <div className="m-seg-leave" style={{ width: `${(leaveCount / totalHeadcount) * 100}%` }} />
          <div className="m-seg-absent" style={{ width: `${(absentCount / totalHeadcount) * 100}%` }} />
        </div>
      </div>

      <div className="m-card">
        <div className="m-card-head">
          <h2 className="m-card-title">Needs your attention</h2>
          <AlertCircle size={16} aria-hidden="true" style={{ color: 'var(--ta-m-amber)' }} />
        </div>
        {loading ? (
          <SkeletonRows rows={2} />
        ) : (
          <div className="m-stack">
            <ListRow
              to="/admin/leave-records"
              title="Leave records"
              subtitle={upcomingLeaveCount ? `${upcomingLeaveCount} active or upcoming` : 'Reference log'}
              trailing={<StatusChip label={String(upcomingLeaveCount)} tone="indigo" />}
              showChevron
            />
            <ListRow
              to="/admin/attendance"
              title="Absent without leave"
              subtitle={
                absentEmployees.length
                  ? absentEmployees
                      .slice(0, 3)
                      .map((e) => e.name)
                      .join(', ') + (absentEmployees.length > 3 ? ` +${absentEmployees.length - 3} more` : '')
                  : 'No unexcused absences today'
              }
              trailing={<StatusChip label={String(absentCount)} tone={absentCount ? 'red' : 'green'} />}
              showChevron
            />
          </div>
        )}
      </div>

      <div className="m-card">
        <div className="m-card-head">
          <h2 className="m-card-title">Late today</h2>
          <StatusChip label={String(lateToday.length)} tone={lateToday.length ? 'late' : 'green'} />
        </div>
        {loading ? (
          <SkeletonRows rows={2} />
        ) : lateToday.length === 0 ? (
          <EmptyState text="No late arrivals recorded today." />
        ) : (
          <div className="m-list">
            {lateToday.map((item) => (
              <ListRow
                key={item.uid}
                to={`/admin/employees/${item.uid}`}
                leading={<Avatar name={item.name} size={36} />}
                title={item.name}
                subtitle={`Arrived ${item.lateMinutes} min late`}
                trailing={<StatusChip label={`+${item.lateMinutes}m`} tone="late" />}
              />
            ))}
          </div>
        )}
      </div>

      <BottomSheet open={notifOpen} title="Notifications" onClose={() => setNotifOpen(false)}>
        {notifications.data.length === 0 ? (
          <EmptyState text="No leave updates yet." />
        ) : (
          <div className="m-list">
            {notifications.data.map((n) => (
              <div key={n.id} className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="m-notif-tile" aria-hidden="true">
                  <BellRing size={16} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{n.body}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--ta-m-muted)', marginTop: 2 }}>
                    {formatDateTime(n.createdAt)}
                  </div>
                </div>
                <StatusChip
                  label={
                    n.kind === 'leave_cancelled'
                      ? 'Cancelled'
                      : n.kind === 'auto_half_day'
                        ? 'Half day'
                        : n.kind === 'auto_absent_leave'
                          ? 'Absent'
                          : 'Applied'
                  }
                  tone={
                    n.kind === 'leave_cancelled'
                      ? 'grey'
                      : n.kind === 'auto_half_day'
                        ? 'amber'
                        : n.kind === 'auto_absent_leave'
                          ? 'red'
                          : 'green'
                  }
                />
              </div>
            ))}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
