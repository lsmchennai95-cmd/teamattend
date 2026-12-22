import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BellRing, CalendarCheck2, Clock3, Leaf } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { BottomSheet, PullToRefresh, StatusChip } from '@/components/mobile';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { CheckInSheet } from '@/features/attendance/components/CheckInSheet';
import { CheckOutSheet } from '@/features/attendance/components/CheckOutSheet';
import { DayDetailSheet } from '@/features/attendance/components/DayDetailSheet';
import { CancelLeaveSheet } from '@/features/leave/components/CancelLeaveSheet';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import {
  buildMobileWeekDays,
  computeMonthlyAttendanceSummary,
  currentWeekBounds,
  type MobileCalendarDayEntry,
} from '@/features/attendance/utils/mobileCalendarMap';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { useProfilePhotoUrl } from '@/hooks/useProfilePhotoUrl';
import { dayType } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { formatTraineeLeaveDisplay } from '@/lib/traineeLeave';
import { monthFirst, monthLast, monthOfKey, parseHHmm, weekdayOfKey } from '@/lib/time';
import {
  ChristmasBackground,
  ChristmasHeroDecor,
  ChristmasSummarySprig,
  ChristmasTopPine,
  ThemeArt,
} from '@/components/home/themes';
import { formatTime, toJsDate } from '@/utils/date';
import {
  GreetingBlock,
  HeroCard,
  HomeHeader,
  StatCard,
  WeekStrip,
} from './components/home';
import { resolveHomeTheme } from './utils/homeTheme';
import { resolveHomeShiftLeaveState } from './utils/todayLeaveState';

const NOTIF_SEEN_KEY = 'ta.homeNotifSeenCount';

const fmtDays = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function format12Hour(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${String(h12).padStart(2, '0')}:${String(mRaw).padStart(2, '0')} ${period}`;
}

function buildShiftMeta(
  today: string,
  config: OfficeConfig,
  holidays: ReadonlyMap<string, string>,
): { title: string; range: string } {
  const dt = dayType(today, config, holidays);
  const weekday = weekdayOfKey(today);
  if (dt.kind === 'holiday') {
    return {
      title: dt.name,
      range: 'Office Closed',
    };
  }
  const title = weekday === 6 ? 'Saturday Shift' : 'General Shift';
  return {
    title,
    range: `${format12Hour(dt.schedule.start)} – ${format12Hour(dt.schedule.end)}`,
  };
}

export default function EmployeeHomeMobile() {
  const navigate = useNavigate();
  const { profile, user, claims } = useSession();
  const [searchParams] = useSearchParams();
  const today = useOfficeToday();
  const currentMonth = monthOfKey(today);
  const first = monthFirst(currentMonth);
  const last = monthLast(currentMonth);
  const weekBounds = useMemo(() => currentWeekBounds(today), [today]);

  const rangeStart = weekBounds.startKey < first ? weekBounds.startKey : first;
  const rangeEnd = weekBounds.endKey > last ? weekBounds.endKey : last;

  const {
    config,
    holidays,
    holidayRows,
    loading: configLoading,
    error: configError,
    retry: retryConfig,
  } = useOfficeConfig();
  const clock = useClock();
  const todayRow = useAttendanceDay(profile?.uid, today);
  const rangeAttendance = useEmployeeAttendance(profile?.uid, rangeStart, rangeEnd);
  const leave = useMyLeave(profile?.uid);
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, currentMonth);
  const { photoUrl: profilePhotoUrl, retry: retryPhoto } = useProfilePhotoUrl(profile?.uid);

  const [notifOpen, setNotifOpen] = useState(false);
  const [checkInOpen, setCheckInOpen] = useState(false);
  const [checkOutOpen, setCheckOutOpen] = useState(false);
  const [cancelLeaveOpen, setCancelLeaveOpen] = useState(false);
  const [leaveCancelledNotice, setLeaveCancelledNotice] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<MobileCalendarDayEntry | null>(null);
  const [daySheetOpen, setDaySheetOpen] = useState(false);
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

  const homeLeaveState = useMemo(
    () =>
      resolveHomeShiftLeaveState({
        today,
        clockedIn,
        blockedReason: clock.blockedReason,
        leaveRows: leave.data,
      }),
    [today, clockedIn, clock.blockedReason, leave.data],
  );

  useEffect(() => {
    if (!isLiveClockedIn) return undefined;
    const syncNow = () => setNowMs(Date.now());
    syncNow();
    const id = window.setInterval(syncNow, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLiveClockedIn]);

  const monthAttendanceRows = useMemo(() => {
    const inMonth = rangeAttendance.data.filter((r) => r.attendanceDate.startsWith(`${currentMonth}-`));
    if (!activeTodayRow || !activeTodayRow.attendanceDate.startsWith(`${currentMonth}-`)) {
      return inMonth;
    }
    const idx = inMonth.findIndex((r) => r.attendanceDate === today);
    if (idx === -1) return [...inMonth, activeTodayRow];
    return inMonth.map((r, i) => (i === idx ? activeTodayRow : r));
  }, [rangeAttendance.data, activeTodayRow, currentMonth, today]);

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

  const monthSummary = useMemo(
    () =>
      computeMonthlyAttendanceSummary({
        month: currentMonth,
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows: monthAttendanceRows,
        leaveRows: leave.data,
        allLeaveRows: balance.leaveRequests,
        derivedDays: balance.derivedDays,
        earnedBalance:
          balance.balance?.earned ??
          (balance.balance ? balance.balance.balance + balance.balance.used : null),
        nonCountingLeaveTypeIds: balance.nonCountingLeaveTypeIds,
        holidayRows,
        holidaysMap: holidays,
        config,
      }),
    [
      currentMonth,
      today,
      profile?.joiningDate,
      monthAttendanceRows,
      leave.data,
      balance.leaveRequests,
      balance.derivedDays,
      balance.balance,
      balance.nonCountingLeaveTypeIds,
      holidayRows,
      holidays,
      config,
    ],
  );

  const presentDays = monthSummary.summary.present;
  const totalWorkingDays = monthSummary.workingDays;
  const attendancePct = monthSummary.attendancePct;
  const lateCount = monthSummary.summary.late;
  const leaveTakenThisMonth = monthSummary.summary.leave;

  const freeAllowance = policy.resolved?.version.allowedLateCount ?? 0;
  const withinLateLimit = lateCount <= freeAllowance;
  const remainingBalance = balance.balance?.balance ?? 0;
  const traineeCredit = balance.balance?.traineeCredit ?? null;
  const traineeLeaveDisplay = traineeCredit
    ? formatTraineeLeaveDisplay(traineeCredit, Number(today.slice(0, 4)))
    : null;

  const weekModel = useMemo(
    () =>
      buildMobileWeekDays({
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows: rangeAttendance.data,
        leaveRows: leave.data,
        allLeaveRows: balance.leaveRequests,
        derivedDays: balance.derivedDays,
        earnedBalance:
          balance.balance?.earned ??
          (balance.balance ? balance.balance.balance + balance.balance.used : null),
        nonCountingLeaveTypeIds: balance.nonCountingLeaveTypeIds,
        holidayRows,
        holidaysMap: holidays,
        config,
      }),
    [
      today,
      profile?.joiningDate,
      rangeAttendance.data,
      leave.data,
      balance.leaveRequests,
      balance.derivedDays,
      balance.balance,
      balance.nonCountingLeaveTypeIds,
      holidayRows,
      holidays,
      config,
    ],
  );

  const notifications = useMemo(() => {
    const items: Array<{ id: string; title: string; detail: string; status: string }> = [];
    for (const r of leave.data.slice(0, 4)) {
      if (r.status === 'approved' || r.status === 'recorded' || r.status === 'cancelled') {
        const label = r.status === 'cancelled' ? 'Cancelled' : 'Applied';
        items.push({
          id: r.id,
          title: `${r.leaveTypeName || r.leaveType} (${r.duration}d)`,
          detail:
            r.status === 'cancelled'
              ? r.cancelReason || r.reviewNote || 'Leave cancelled'
              : r.reason || 'Leave applied',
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

  const metadataPhotoUrl =
    typeof user?.user_metadata?.avatar_url === 'string' ? user.user_metadata.avatar_url : null;
  const photoUrl = profilePhotoUrl ?? metadataPhotoUrl;

  const shiftMeta = buildShiftMeta(today, config, holidays);
  const jobTitle = profile?.employmentType || profile?.department || 'Team Member';
  const allowThemePreview = import.meta.env.DEV || claims.isSuperAdmin;
  const previewThemeParam = searchParams.get('theme');
  const themeMeta = useMemo(
    () =>
      resolveHomeTheme(today, holidayRows, {
        previewParam: previewThemeParam,
        allowPreview: allowThemePreview,
      }),
    [today, holidayRows, previewThemeParam, allowThemePreview],
  );
  const isChristmasTheme = themeMeta.theme === 'christmas';

  const checkInDateObj = activeTodayRow?.clockInAt ? toJsDate(activeTodayRow.clockInAt) : null;
  const clockInMs = checkInDateObj ? checkInDateObj.getTime() : null;
  const totalMinutes = activeTodayRow?.clockOutAt
    ? Math.max(0, activeTodayRow.workingMinutes)
    : Math.max(0, Math.floor(workedSeconds / 60));

  const handleSelectWeekDay = (entry: MobileCalendarDayEntry) => {
    setSelectedDay(entry);
    setDaySheetOpen(true);
  };

  const rangeRetry = rangeAttendance.retry;
  const todayRetry = todayRow.retry;
  const leaveRetry = leave.retry;
  const policyRetry = policy.retry;
  const balanceRetry = balance.retry;
  const handleRefreshHome = useCallback(() => {
    clearHolidayYearCache();
    clearTamilCalendarCache();
    invalidateCalendarCache('all');
    rangeRetry();
    todayRetry();
    leaveRetry();
    policyRetry();
    balanceRetry();
    retryPhoto(true);
  }, [rangeRetry, todayRetry, leaveRetry, policyRetry, balanceRetry, retryPhoto]);

  const handleClockIn = useCallback(
    async (customTime?: Date | string | null) => {
      const err = await clock.clockIn(customTime);
      if (err) {
        handleRefreshHome();
      } else {
        setLeaveCancelledNotice(null);
      }
      return err;
    },
    [clock, handleRefreshHome],
  );

  return (
    <div className={`m-home-page theme-${themeMeta.theme}`}>
      {isChristmasTheme && <ChristmasBackground />}
      {isChristmasTheme && <ChristmasTopPine />}
      <PullToRefresh onRefresh={handleRefreshHome}>
        <HomeHeader
          name={profile?.name}
          photoUrl={photoUrl}
          hasUnreadNotifications={hasUnread}
          onOpenNotifications={openNotifications}
        />

        <GreetingBlock
          name={profile?.name}
          jobTitle={jobTitle}
          festivalBadge={themeMeta.festivalChip}
          illustration={<ThemeArt theme={themeMeta.theme} />}
        />

        <div className="m-hstat-row">
          <StatCard
            to={`/employee/attendance?month=${currentMonth}`}
            label="This Month"
            icon={<CalendarCheck2 size={15} />}
            ringPercent={attendancePct}
            value={fmtDays(presentDays)}
            total={String(totalWorkingDays)}
            subtext="Present Days"
            cornerArt={isChristmasTheme ? <ChristmasSummarySprig /> : undefined}
            loading={rangeAttendance.loading || todayRow.loading || leave.loading || configLoading}
            error={rangeAttendance.error ?? todayRow.error ?? configError}
            onRetry={() => {
              rangeAttendance.retry();
              todayRow.retry();
              retryConfig();
            }}
          />

          <StatCard
            to="/employee/leave"
            label="Leave Balance"
            tone="lavender"
            icon={<Leaf size={15} />}
            value={traineeLeaveDisplay ? traineeLeaveDisplay.usedText : fmtDays(leaveTakenThisMonth)}
            total={
              traineeLeaveDisplay
                ? traineeLeaveDisplay.earnedText
                : balance.balance
                  ? fmtDays(remainingBalance)
                  : '—'
            }
            unit={traineeLeaveDisplay ? 'used' : undefined}
            pill={
              traineeLeaveDisplay
                ? { label: traineeLeaveDisplay.chipLabel, tone: traineeLeaveDisplay.chipTone }
                : { label: 'Taken / Available', tone: 'neutral' }
            }
            loading={balance.loading || leave.loading || configLoading}
            error={balance.error ?? leave.error}
            onRetry={() => {
              balance.retry();
              leave.retry();
            }}
          />

          <StatCard
            to={`/employee/attendance?month=${currentMonth}`}
            label="Late Count"
            tone="late"
            icon={<Clock3 size={15} />}
            value={String(lateCount)}
            total={String(freeAllowance)}
            pill={{
              label: withinLateLimit ? 'Within Limit' : 'Over Limit',
              tone: withinLateLimit ? 'green' : 'red',
            }}
            loading={rangeAttendance.loading || todayRow.loading || policy.loading || configLoading}
            error={rangeAttendance.error ?? policy.error}
            onRetry={() => {
              rangeAttendance.retry();
              policy.retry();
            }}
          />
        </div>

        <HeroCard
          shiftTitle={shiftMeta.title}
          shiftRange={shiftMeta.range}
          clockedIn={clockedIn}
          clockedOut={clockedOut}
          workedSeconds={workedSeconds}
          targetSeconds={targetSeconds}
          checkInText={checkInText}
          checkOutText={checkOutText}
          totalMinutes={totalMinutes}
          blockedReason={clock.blockedReason}
          leaveState={homeLeaveState}
          decorations={isChristmasTheme ? <ChristmasHeroDecor /> : undefined}
          busy={clock.busy}
          loading={todayRow.loading || leave.loading || configLoading}
          error={todayRow.error ?? leave.error ?? configError}
          onRetry={() => {
            todayRow.retry();
            leave.retry();
            retryConfig();
          }}
          onCheckIn={() => {
            if (!homeLeaveState.showOnLeaveCard) setCheckInOpen(true);
          }}
          onCheckOut={() => setCheckOutOpen(true)}
          onTodayLeave={() => navigate('/employee/dashboard/today-leave')}
          onCancelLeave={() => setCancelLeaveOpen(true)}
        />

        {leaveCancelledNotice && !homeLeaveState.showOnLeaveCard && !clockedIn && (
          <div className="m-leave-refund-note" role="status" data-testid="home-leave-cancelled-banner">
            {leaveCancelledNotice}
          </div>
        )}

        <WeekStrip
          startKey={weekModel.startKey}
          endKey={weekModel.endKey}
          days={weekModel.days}
          selectedDateKey={selectedDay?.dateKey}
          onSelectDay={handleSelectWeekDay}
          loading={rangeAttendance.loading || leave.loading || configLoading}
        />
      </PullToRefresh>

      <CheckInSheet
        open={checkInOpen}
        onClose={() => setCheckInOpen(false)}
        today={today}
        config={config}
        holidays={holidays}
        busy={clock.busy}
        onConfirm={handleClockIn}
      />

      <CheckOutSheet
        open={checkOutOpen}
        onClose={() => setCheckOutOpen(false)}
        today={today}
        config={config}
        holidays={holidays}
        clockInMs={clockInMs}
        checkInText={checkInText}
        busy={clock.busy}
        onConfirm={clock.clockOut}
      />

      <DayDetailSheet
        entry={selectedDay}
        open={daySheetOpen && selectedDay !== null}
        onClose={() => setDaySheetOpen(false)}
        balanceAvailable={balance.balance?.balance ?? null}
      />

      {profile && (
        <CancelLeaveSheet
          open={cancelLeaveOpen}
          record={homeLeaveState.todayLeave}
          availableBalance={balance.balance?.balance ?? null}
          lastClosedMonth={config.lastClosedMonth}
          actorUid={profile.uid}
          unlockCheckInToday={homeLeaveState.showOnLeaveCard}
          onClose={() => setCancelLeaveOpen(false)}
          onCancelled={() => {
            setLeaveCancelledNotice('Leave cancelled. Check-in is open now.');
            handleRefreshHome();
          }}
        />
      )}

      <BottomSheet open={notifOpen} title="Notifications" onClose={() => setNotifOpen(false)}>
        {notifications.length === 0 ? (
          <EmptyState text="You’re all caught up." />
        ) : (
          <div className="m-list">
            {notifications.map((n) => (
              <div key={n.id} className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="m-notif-tile" aria-hidden="true">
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
