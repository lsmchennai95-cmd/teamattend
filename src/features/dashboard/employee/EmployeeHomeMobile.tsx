import { useEffect, useMemo, useState } from 'react';
import { BellRing } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import { useSession } from '@/features/auth/hooks/useSession';
import { ApplyLeaveSheet } from '@/features/leave/components/ApplyLeaveSheet';
import { useActiveLeaveTypes, useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { monthFirst, monthLast, monthOfKey, parseHHmm, weekdayOfKey } from '@/lib/time';
import { leaveDaysInRange } from '@/services/leave/leaveUsage';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { formatDuration, formatTime, toJsDate } from '@/utils/date';
import { HeroCard, HomeHeader, LateCard, LeaveCard, type LeaveTypePill } from './components/home';

const NOTIF_SEEN_KEY = 'ta.homeNotifSeenCount';

function format12Hour(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${h12}:${String(mRaw).padStart(2, '0')} ${period}`;
}

function buildShiftText(today: string, config: OfficeConfig, holidays: ReadonlyMap<string, string>): string {
  const dt = dayType(today, config, holidays);
  if (dt.kind === 'holiday') return dt.name;
  const weekday = weekdayOfKey(today);
  const label = weekday === 6 ? 'Saturday' : 'General';
  return `${label} · ${format12Hour(dt.schedule.start)} – ${format12Hour(dt.schedule.end)}`;
}

export default function EmployeeHomeMobile() {
  const { profile, user } = useSession();
  const today = useOfficeToday();
  const currentMonth = monthOfKey(today);
  const first = monthFirst(currentMonth);
  const last = monthLast(currentMonth);

  const { config, holidays, loading: configLoading, error: configError, retry: retryConfig } = useOfficeConfig();
  const clock = useClock();
  const todayRow = useAttendanceDay(profile?.uid, today);
  const monthAttendance = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const leaveTypes = useActiveLeaveTypes();
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, currentMonth);

  const [applyOpen, setApplyOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [seenNotifCount, setSeenNotifCount] = useState<number>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(NOTIF_SEEN_KEY) : null;
      return raw ? Number(raw) || 0 : 0;
    } catch {
      return 0;
    }
  });

  const activeTodayRow = todayRow.data;
  const clockedIn = Boolean(activeTodayRow?.clockInAt);
  const clockedOut = Boolean(activeTodayRow?.clockOutAt);
  const isLiveClockedIn = clockedIn && !clockedOut;

  useEffect(() => {
    if (!isLiveClockedIn) return undefined;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isLiveClockedIn]);

  const shiftTargetMinutes = useMemo(() => {
    const dt = dayType(today, config, holidays);
    if (dt.kind !== 'working') return 9 * 60;
    return Math.max(60, parseHHmm(dt.schedule.end) - parseHHmm(dt.schedule.start));
  }, [today, config, holidays]);

  const workedSeconds = useMemo(() => {
    if (!activeTodayRow?.clockInAt) return 0;
    if (activeTodayRow.clockOutAt) return Math.max(0, activeTodayRow.workingMinutes * 60);
    const start = toJsDate(activeTodayRow.clockInAt);
    if (!start) return 0;
    return Math.max(0, Math.floor((nowMs - start.getTime()) / 1000));
  }, [activeTodayRow, nowMs]);

  const targetSeconds = shiftTargetMinutes * 60;
  const checkInText = activeTodayRow?.clockInAt ? formatTime(activeTodayRow.clockInAt) : '—:—';
  const checkOutText = activeTodayRow?.clockOutAt ? formatTime(activeTodayRow.clockOutAt) : '—:—';
  const totalText = activeTodayRow?.clockOutAt
    ? formatDuration(activeTodayRow.workingMinutes)
    : isLiveClockedIn
      ? formatDuration(Math.floor(workedSeconds / 60))
      : '—:—';

  const lateCount = useMemo(() => {
    const monthLates = attendanceStats(monthAttendance.data).lateDays;
    if (activeTodayRow?.isLate && !monthAttendance.data.some((r) => r.attendanceDate === today)) {
      return monthLates + 1;
    }
    return monthLates;
  }, [monthAttendance.data, activeTodayRow, today]);

  const freeAllowance = policy.resolved?.version.allowedLateCount ?? 0;

  const approvedLeaves = useMemo(
    () => leave.data.filter((r) => r.status === 'approved' || r.status === 'recorded'),
    [leave.data],
  );

  const takenThisMonth = useMemo(
    () => leaveDaysInRange(approvedLeaves, first, last),
    [approvedLeaves, first, last],
  );

  const remainingBalance = balance.balance?.balance ?? 0;
  const monthlyCredit = policy.resolved?.version.monthlyLeaveCredit ?? balance.balance?.current?.accrual ?? 0;
  const yearlyTotal =
    monthlyCredit > 0
      ? Math.max(monthlyCredit * 12, remainingBalance + (balance.balance?.used ?? 0))
      : Math.max(remainingBalance + (balance.balance?.used ?? 0), 0);

  const topLeaveTypes = useMemo<LeaveTypePill[]>(() => {
    if (!balance.balance || leaveTypes.data.length === 0) return [];
    const currentYear = today.slice(0, 4);
    const usedByType = new Map<string, number>();
    for (const r of approvedLeaves) {
      if (!r.startDate.startsWith(currentYear)) continue;
      if (r.leaveTypeId) {
        usedByType.set(r.leaveTypeId, (usedByType.get(r.leaveTypeId) ?? 0) + (r.duration || 0));
      }
    }
    return leaveTypes.data
      .map((lt) => {
        const used = usedByType.get(lt.id) ?? 0;
        const remaining = Math.max(0, remainingBalance - used);
        const shortName = lt.name.trim().split(/\s+/)[0] || lt.name;
        return { name: shortName, remaining };
      })
      .sort((a, b) => b.remaining - a.remaining)
      .slice(0, 2);
  }, [balance.balance, leaveTypes.data, approvedLeaves, remainingBalance, today]);

  const notifications = useMemo(() => {
    const items: Array<{ id: string; title: string; detail: string; status: string }> = [];
    for (const r of leave.data.slice(0, 4)) {
      if (r.status === 'approved' || r.status === 'rejected' || r.status === 'pending') {
        const label = r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending';
        items.push({
          id: r.id,
          title: `${r.leaveTypeName || r.leaveType} (${r.duration}d)`,
          detail: r.reason || 'Leave request update',
          status: label,
        });
      }
    }
    if (freeAllowance > 0 && lateCount > freeAllowance) {
      items.push({
        id: 'late-over-limit',
        title: 'Late allowance exceeded',
        detail: `${lateCount} of ${freeAllowance} free late arrivals used this month`,
        status: 'Late',
      });
    }
    return items;
  }, [leave.data, lateCount, freeAllowance]);

  const hasUnread = notifications.length > seenNotifCount;

  const openNotifications = () => {
    setNotifOpen(true);
    setSeenNotifCount(notifications.length);
    try {
      window.localStorage?.setItem(NOTIF_SEEN_KEY, String(notifications.length));
    } catch {
      // Ignore storage errors
    }
  };

  const photoUrl =
    typeof user?.user_metadata?.avatar_url === 'string' ? user.user_metadata.avatar_url : null;

  const shiftText = buildShiftText(today, config, holidays);

  return (
    <div className="m-home-page">
      <HomeHeader
        name={profile?.name}
        photoUrl={photoUrl}
        hasUnreadNotifications={hasUnread}
        onOpenNotifications={openNotifications}
        onOpenNewLeave={() => setApplyOpen(true)}
      />

      <div className="m-summary-row">
        <LateCard
          monthKey={currentMonth}
          lateCount={lateCount}
          freeAllowance={freeAllowance}
          loading={monthAttendance.loading || policy.loading}
          error={monthAttendance.error ?? policy.error}
          onRetry={() => {
            monthAttendance.retry();
            policy.retry();
          }}
        />
        <LeaveCard
          takenDays={takenThisMonth}
          remainingTotal={remainingBalance}
          yearlyTotal={yearlyTotal}
          topTypes={topLeaveTypes}
          loading={leave.loading || balance.loading || leaveTypes.loading}
          error={leave.error ?? balance.error ?? leaveTypes.error}
          onRetry={() => {
            leave.retry();
            balance.retry();
            leaveTypes.retry();
          }}
        />
      </div>

      <HeroCard
        shiftText={shiftText}
        clockedIn={clockedIn}
        clockedOut={clockedOut}
        isLate={Boolean(activeTodayRow?.isLate)}
        workedSeconds={workedSeconds}
        targetSeconds={targetSeconds}
        checkInText={checkInText}
        checkOutText={checkOutText}
        totalText={totalText}
        blockedReason={clock.blockedReason}
        busy={clock.busy}
        loading={todayRow.loading || configLoading}
        error={todayRow.error ?? configError}
        onRetry={() => {
          todayRow.retry();
          retryConfig();
        }}
        onCheckIn={() => void clock.clockIn()}
        onCheckOut={() => void clock.clockOut()}
      />

      {profile && <ApplyLeaveSheet open={applyOpen} onClose={() => setApplyOpen(false)} profile={profile} today={today} />}

      <BottomSheet open={notifOpen} title="Notifications" onClose={() => setNotifOpen(false)}>
        {notifications.length === 0 ? (
          <EmptyState text="You’re all caught up." />
        ) : (
          <div className="m-list">
            {notifications.map((n) => (
              <div key={n.id} className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="m-sum-tile" style={{ background: '#EAE7FB', color: '#3B2FA8' }} aria-hidden="true">
                  <BellRing size={16} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{n.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{n.detail}</div>
                </div>
                <StatusChip label={n.status} />
              </div>
            ))}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
