import { useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/feedback/EmptyState';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader as MobilePageHeader } from '@/components/mobile';
import { Card } from '@/components/ui/Card';
import { useAttendanceDay } from '@/features/attendance/hooks/useAttendance';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { useSession } from '@/features/auth/hooks/useSession';
import { ApplyLeaveForm } from '@/features/leave/components/ApplyLeaveForm';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { clockInBlockedReason } from '@/services/supabase/attendance.service';
import { findActiveLeaveForDate } from '@/features/dashboard/employee/utils/todayLeaveState';

export default function TodayLeavePage() {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const { profile } = useSession();
  const today = useOfficeToday();
  const { config, holidays, loading: configLoading } = useOfficeConfig();
  const todayAttendance = useAttendanceDay(profile?.uid, today);
  const leave = useMyLeave(profile?.uid);
  const submittedRef = useRef(false);

  const blockedReason = useMemo(
    () => clockInBlockedReason(today, config, holidays),
    [today, config, holidays],
  );
  const clockedIn = Boolean(todayAttendance.data?.clockInAt);
  const existingTodayLeave = useMemo(
    () => findActiveLeaveForDate(leave.data, today),
    [leave.data, today],
  );

  const loading = !profile || configLoading || todayAttendance.loading || leave.loading;

  const unavailableMessage = !submittedRef.current
    ? clockedIn
      ? 'You have already checked in today, so Today’s leave is unavailable.'
      : existingTodayLeave
        ? 'You already have leave recorded for today.'
        : blockedReason
          ? `${blockedReason} No leave application is needed today.`
          : null
    : null;

  const formContent = loading ? (
    <SkeletonRows rows={4} />
  ) : unavailableMessage ? (
    <div className="m-stack" style={{ gap: 12 }}>
      <EmptyState text={unavailableMessage} />
      <Link to="/employee/dashboard" className="m-pill-btn primary">
        Back to Home
      </Link>
    </div>
  ) : (
    <ApplyLeaveForm
      profile={profile}
      today={today}
      initialStartDate={today}
      initialEndDate={today}
      initialHalfDay={false}
      reasonRequired
      showInlineActions
      cancelLabel="Cancel"
      onCancel={() => navigate('/employee/dashboard')}
      onApplied={() => {
        submittedRef.current = true;
        invalidateCalendarCache('all');
        navigate('/employee/dashboard', { replace: true });
      }}
    />
  );

  if (isMobile) {
    return (
      <div className="m-stack" data-testid="today-leave-page">
        <MobilePageHeader
          title="Today's leave"
          backTo="/employee/dashboard"
          backLabel="Back to Home"
        />
        <section className="m-card">{formContent}</section>
      </div>
    );
  }

  return (
    <div data-testid="today-leave-page">
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Today's leave"
        description="Apply leave starting today."
        actions={
          <Link to="/employee/dashboard" className="btn ghost">
            <ArrowLeft size={15} /> Back to Home
          </Link>
        }
      />
      <Card title="Leave details">{formContent}</Card>
    </div>
  );
}
