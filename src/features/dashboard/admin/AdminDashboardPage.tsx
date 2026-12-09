import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock,
  ArrowRight,
  Check,
  Download,
  Fingerprint,
  Leaf,
  Plus,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { StatCard } from '@/components/ui/StatCard';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useUsers } from '@/features/employees/hooks/useEmployees';
import { useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { attendanceStats } from '@/services/reports/monthlyReport';

const QUICK_ACTIONS = [
  { name: 'Employees', path: '/admin/employees', Icon: Users },
  { name: 'Attendance records', path: '/admin/attendance', Icon: Fingerprint },
  { name: 'Leave policies', path: '/admin/leave-policies', Icon: ShieldCheck },
  { name: 'Office settings', path: '/admin/office-settings', Icon: Settings2 },
  { name: 'Reports & exports', path: '/admin/reports', Icon: Download },
];

export default function AdminDashboardPage() {
  const today = useOfficeToday();
  const users = useUsers();
  const attendance = useTeamAttendance(today, today);
  const onLeave = useLeaveOn(today);

  const activeEmployees = useMemo(
    () => users.data.filter((u) => u.role === 'employee' && u.accountStatus === 'active').length,
    [users.data],
  );
  const stats = useMemo(() => attendanceStats(attendance.data), [attendance.data]);
  const onLeaveCount = useMemo(() => new Set(onLeave.data.map((l) => l.employeeUid)).size, [onLeave.data]);
  const error = users.error ?? attendance.error ?? onLeave.error;

  return (
    <>
      <PageHeader
        compact={false}
        eyebrow={
          <>
            <Sparkles size={14} /> ADMINISTRATION
          </>
        }
        title={
          <>
            Team overview <span className="wave">✦</span>
          </>
        }
        description="Here’s what’s happening across your team today."
        actions={
          <Link className="btn primary" to="/admin/employees">
            <Plus size={16} /> Add employee
          </Link>
        }
      />
      {error && <Alert tone="error">{error}</Alert>}
      <div className="stats-grid">
        <StatCard
          icon={<Users />}
          label="Active employees"
          value={String(activeEmployees)}
          note="Current team"
          tone="blue"
        />
        <StatCard
          icon={<Check />}
          label="Present today"
          value={String(stats.presentDays)}
          note="Live attendance"
          tone="green"
        />
        <StatCard
          icon={<AlarmClock />}
          label="Late today"
          value={String(stats.lateDays)}
          note="Needs attention"
          tone="orange"
        />
        <StatCard icon={<Leaf />} label="On leave" value={String(onLeaveCount)} note="Today" tone="purple" />
      </div>
      <div className="content-grid admin-grid">
        <Card
          title="Team attendance"
          subtitle="Daily attendance is shown once records are available."
          className="chart-card"
        >
          <div className="admin-chart">
            <EmptyState text="Attendance trends will appear as your team clocks in. See Reports for monthly totals." />
          </div>
        </Card>
        <Card title="Quick actions" subtitle="Common admin tasks" className="quick-card">
          {QUICK_ACTIONS.map(({ name, path, Icon }) => (
            <Link to={path} className="quick-action" key={path}>
              <span className="quick-icon">
                <Icon size={16} />
              </span>
              <b>{name}</b>
              <ArrowRight size={15} />
            </Link>
          ))}
        </Card>
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Admin data is available only to authorized accounts configured by your Firebase
        project.
      </div>
    </>
  );
}
