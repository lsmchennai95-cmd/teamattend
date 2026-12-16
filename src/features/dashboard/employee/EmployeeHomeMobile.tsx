import { useEffect, useMemo, useState } from 'react';
import { BellRing, CalendarCheck2, Clock3, Leaf } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { CheckInSheet } from '@/features/attendance/components/CheckInSheet';
import { CheckOutModal } from '@/features/attendance/components/CheckOutModal';
import { DayDetailSheet } from '@/features/attendance/components/DayDetailSheet';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import {
  buildMobileWeekDays,
  currentWeekBounds,
  type MobileCalendarDayEntry,
} from '@/features/attendance/utils/mobileCalendarMap';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType, isWorkingDay } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { monthFirst, monthLast, monthOfKey, parseHHmm, weekdayOfKey } from '@/lib/time';
import { attendanceStats } from '@/services/reports/monthlyReport';
import { ThemeArt } from '@/components/home/themes';
import { formatTime, toJsDate } from '@/utils/date';
import {
  GreetingBlock,
  HeroCard,
  HomeHeader,
  StatCard,
  WeekStrip,
} from './components/home';
import { getHomeTheme } from './utils/homeTheme';

const NOTIF_SEEN_KEY = 'ta.homeNotifSeenCount';

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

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

function countWorkingDaysSoFar(
  firstKey: string,
  today: string,
  joiningDate: string | undefined,
  config: OfficeConfig,
  holidays: ReadonlyMap<string, string>,
): number {
  if (today < firstKey) return 0;
  const endDay = Number(today.slice(8, 10));
  const prefix = today.slice(0, 8);
  let count = 0;
  for (let d = 1; d <= endDay; d += 1) {
    const key = `${prefix}${String(d).padStart(2, '0')}`;
    if (joiningDate && key < joiningDate) continue;
    if (isWorkingDay(key, config, holidays)) count += 1;
  }
  return count;
}

export default function EmployeeHomeMobile() {
  const { profile, user } = useSession();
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

  const [notifOpen, setNotifOpen] = useState(false);
  const [checkInOpen, setCheckInOpen] = useState(false);
  const [checkOutOpen, setCheckOutOpen] = useState(false);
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

  const monthAttendanceRows = useMemo(
    () => rangeAttendance.data.filter((r) => r.attendanceDate.startsWith(`${currentMonth}-`)),
    [rangeAttendance.data, currentMonth],
  );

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

  const monthStats = useMemo(() => attendanceStats(monthAttendanceRows), [monthAttendanceRows]);
  const todayNotInRange = Boolean(
    activeTodayRow && !monthAttendanceRows.some((r) => r.attendanceDate === today),
  );
  const presentDays =
    monthStats.presentDays +
    (todayNotInRange && (activeTodayRow?.status === 'Present' || activeTodayRow?.status === 'Late') ? 1 : 0);
  const lateCount = monthStats.lateDays + (todayNotInRange && activeTodayRow?.isLate ? 1 : 0);

  const workingDaysSoFar = useMemo(
    () => countWorkingDaysSoFar(first, today, profile?.joiningDate, config, holidays),
    [first, today, profile?.joiningDate, config, holidays],
  );
  const attendancePct =
    workingDaysSoFar > 0 ? Math.min(100, Math.round((presentDays / workingDaysSoFar) * 100)) : 0;

  const freeAllowance = policy.resolved?.version.allowedLateCount ?? 0;
  const withinLateLimit = lateCount <= freeAllowance;
  const remainingBalance = balance.balance?.balance ?? 0;

  const weekModel = useMemo(
    () =>
      buildMobileWeekDays({
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows: rangeAttendance.data,
        leaveRows: leave.data,
        holidayRows,
        holidaysMap: holidays,
        config,
      }),
    [today, profile?.joiningDate, rangeAttendance.data, leave.data, holidayRows, holidays, config],
  );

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

  const shiftMeta = buildShiftMeta(today, config, holidays);
  const jobTitle = profile?.employmentType || profile?.department || 'Team Member';
  const themeMeta = useMemo(() => getHomeTheme(today, holidayRows), [today, holidayRows]);

  const checkInDateObj = activeTodayRow?.clockInAt ? toJsDate(activeTodayRow.clockInAt) : null;
  const clockInMs = checkInDateObj ? checkInDateObj.getTime() : null;
  const totalMinutes = activeTodayRow?.clockOutAt
    ? Math.max(0, activeTodayRow.workingMinutes)
    : Math.max(0, Math.floor(workedSeconds / 60));

  const handleSelectWeekDay = (entry: MobileCalendarDayEntry) => {
    setSelectedDay(entry);
    setDaySheetOpen(true);
  };

  return (
    <div className={`m-home-page theme-${themeMeta.theme}`}>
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
          value={workingDaysSoFar > 0 ? `${presentDays}/${workingDaysSoFar}` : String(presentDays)}
          subtext="Present Days"
          loading={rangeAttendance.loading || configLoading}
          error={rangeAttendance.error ?? configError}
          onRetry={() => {
            rangeAttendance.retry();
            retryConfig();
          }}
        />

        <StatCard
          to="/employee/leave"
          label="Leave Balance"
          tone="lavender"
          icon={<Leaf size={15} />}
          value={fmtDays(remainingBalance)}
          pill={{ label: 'Days Available', tone: 'neutral' }}
          loading={balance.loading}
          error={balance.error}
          onRetry={balance.retry}
        />

        <StatCard
          to={`/employee/attendance?month=${currentMonth}`}
          label="Late Count"
          tone="peach"
          icon={<Clock3 size={15} />}
          value={`${lateCount}/${freeAllowance}`}
          pill={{
            label: withinLateLimit ? 'Within Limit' : 'Over Limit',
            tone: withinLateLimit ? 'green' : 'red',
          }}
          loading={rangeAttendance.loading || policy.loading}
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
        busy={clock.busy}
        loading={todayRow.loading || configLoading}
        error={todayRow.error ?? configError}
        onRetry={() => {
          todayRow.retry();
          retryConfig();
        }}
        onCheckIn={() => setCheckInOpen(true)}
        onCheckOut={() => setCheckOutOpen(true)}
      />

      <CheckInSheet
        open={checkInOpen}
        onClose={() => setCheckInOpen(false)}
        today={today}
        config={config}
        holidays={holidays}
        busy={clock.busy}
        onConfirm={clock.clockIn}
      />

      <CheckOutModal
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

      <WeekStrip
        startKey={weekModel.startKey}
        endKey={weekModel.endKey}
        days={weekModel.days}
        selectedDateKey={selectedDay?.dateKey}
        onSelectDay={handleSelectWeekDay}
        loading={rangeAttendance.loading || leave.loading || configLoading}
      />

      <DayDetailSheet
        entry={selectedDay}
        open={daySheetOpen && selectedDay !== null}
        onClose={() => setDaySheetOpen(false)}
        balanceAvailable={balance.balance?.balance ?? null}
        config={config}
      />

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
