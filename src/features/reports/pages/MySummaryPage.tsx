import { useMemo, useState } from 'react';
import { AlarmClock, CalendarDays, Clock3, Leaf, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { leaveDaysInRange } from '@/services/leave/leaveUsage';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDuration, monthBounds, officeNow } from '@/utils/date';

export default function MySummaryPage() {
  const { profile } = useSession();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const attendance = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);

  const stats = useMemo(() => attendanceStats(attendance.data), [attendance.data]);
  const leaveDays = useMemo(() => leaveDaysInRange(leave.data, first, last), [leave.data, first, last]);
  const error = attendance.error ?? leave.error;

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="My summary"
        description="Your monthly totals, calculated from your attendance and leave records."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      {error && <Alert tone="error">{error}</Alert>}
      <div className="stats-grid">
        <StatCard
          icon={<CalendarDays />}
          label="Present days"
          value={String(stats.presentDays)}
          note={month.format('MMMM YYYY')}
          tone="green"
        />
        <StatCard
          icon={<AlarmClock />}
          label="Late arrivals"
          value={String(stats.lateDays)}
          note={`${stats.lateMinutes} min in total`}
          tone="orange"
        />
        <StatCard icon={<Leaf />} label="Leave used" value={leaveDays.toFixed(1)} note="Days" tone="purple" />
        <StatCard
          icon={<Clock3 />}
          label="Time worked"
          value={formatDuration(stats.workingMinutes)}
          note="Clocked hours"
          tone="blue"
        />
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Official balances, late deductions and carry-forward come from the monthly leave
        ledger once published by your administrator.
      </div>
    </>
  );
}
