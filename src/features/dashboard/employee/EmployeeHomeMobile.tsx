import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, Clock3, Home, LogOut, MapPin, Plus } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { DayStrip, MobileProgressRing, PageHeader, StatTile, StatusChip } from '@/components/mobile';
import { useAttendanceDay, useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useClock } from '@/features/attendance/hooks/useClock';
import { useSession } from '@/features/auth/hooks/useSession';
import { ApplyLeaveSheet } from '@/features/leave/components/ApplyLeaveSheet';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { dayType } from '@/lib/attendanceRules';
import { addDays, parseHHmm } from '@/lib/time';
import { dayjs, formatDuration, formatTime, officeNow, toJsDate } from '@/utils/date';

const WFH_STORAGE_KEY = 'ta.wfhToday';

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export default function EmployeeHomeMobile() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const { config, holidays } = useOfficeConfig();
  const clock = useClock();

  const [selectedDate, setSelectedDate] = useState(today);
  const [applyOpen, setApplyOpen] = useState(false);
  const [wfhToday, setWfhToday] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem(WFH_STORAGE_KEY) === today;
    } catch {
      return false;
    }
  });
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setSelectedDate((prev) => (prev > today ? today : prev));
  }, [today]);

  const weekFirst = useMemo(() => addDays(today, -6), [today]);
  const weekAttendance = useEmployeeAttendance(profile?.uid, weekFirst, today);
  const todayAttendance = useAttendanceDay(profile?.uid, today);

  const byDate = useMemo(() => {
    const map = new Map(weekAttendance.data.map((r) => [r.attendanceDate, r]));
    if (todayAttendance.data) map.set(today, todayAttendance.data);
    return map;
  }, [weekAttendance.data, todayAttendance.data, today]);

  const stripDays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const dateKey = addDays(weekFirst, i);
        const row = byDate.get(dateKey);
        return { dateKey, worked: Boolean(row?.clockInAt) };
      }),
    [weekFirst, byDate],
  );

  const selectedRow = byDate.get(selectedDate) ?? null;
  const activeTodayRow = todayAttendance.data;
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
  const remainingMinutes = Math.max(0, Math.ceil((targetSeconds - workedSeconds) / 60));
  const progress = targetSeconds > 0 ? Math.min(1, workedSeconds / targetSeconds) : 0;

  const toggleWfh = () => {
    setWfhToday((prev) => {
      const next = !prev;
      try {
        if (next) window.localStorage?.setItem(WFH_STORAGE_KEY, today);
        else window.localStorage?.removeItem(WFH_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const monthHeading = dayjs(selectedDate || today).isValid()
    ? dayjs(selectedDate || today).format('MMMM YYYY')
    : officeNow().format('MMMM YYYY');

  const viewingToday = selectedDate === today;
  const tileCheckIn = selectedRow?.clockInAt ? formatTime(selectedRow.clockInAt) : '—:—';
  const tileCheckOut = selectedRow?.clockOutAt ? formatTime(selectedRow.clockOutAt) : '—:—';
  const tileHours = selectedRow?.clockOutAt
    ? formatDuration(selectedRow.workingMinutes)
    : viewingToday && isLiveClockedIn
      ? formatDuration(Math.floor(workedSeconds / 60))
      : '—:—';

  return (
    <div className="m-stack">
      <PageHeader
        leading={
          <span className="m-icon-pill" aria-hidden="true">
            <CalendarDays size={18} />
          </span>
        }
        title={monthHeading}
        subtitle={profile?.name ? `Hi, ${profile.name.split(' ')[0]}` : undefined}
        action={
          <button type="button" className="m-pill-btn primary" onClick={() => setApplyOpen(true)}>
            <Plus size={15} aria-hidden="true" />
            <span>Request</span>
          </button>
        }
      />

      <DayStrip days={stripDays} selectedDate={selectedDate} onSelect={setSelectedDate} />

      <div className="m-location-bar">
        <MapPin size={16} aria-hidden="true" style={{ color: 'var(--ta-m-accent)', flexShrink: 0 }} />
        <span>
          Registered location ·{' '}
          <strong>{wfhToday ? 'Working from home (IST)' : `Head Office (${config.timezone})`}</strong>
        </span>
      </div>

      {todayAttendance.error && <InlineError message={todayAttendance.error} onRetry={todayAttendance.retry} />}

      {todayAttendance.loading ? (
        <div className="m-card">
          <SkeletonRows rows={3} />
        </div>
      ) : (
        <section className="m-ring-section" aria-label="Daily check-in">
          {!viewingToday && (
            <button type="button" className="m-pill-btn" onClick={() => setSelectedDate(today)}>
              Viewing {dayjs(selectedDate).format('ddd, D MMM')} · Back to today
            </button>
          )}

          {!clockedIn ? (
            <MobileProgressRing dashed label="Check-in">
              <button
                type="button"
                className="m-checkin-circle-btn"
                disabled={clock.busy || clock.blockedReason !== null}
                onClick={() => void clock.clockIn()}
              >
                <span className="m-checkin-icon-pill" aria-hidden="true">
                  <Clock3 size={22} />
                </span>
                <span>{clock.busy ? 'Checking in…' : clock.blockedReason ? 'Holiday' : 'Check-in'}</span>
                {clock.blockedReason && (
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--ta-m-muted)' }}>
                    {clock.blockedReason}
                  </span>
                )}
              </button>
            </MobileProgressRing>
          ) : (
            <>
              <MobileProgressRing progress={progress} label="Work duration">
                <span className="m-timer-kicker">Work duration</span>
                <strong className="m-timer-value" aria-live="off">
                  {formatHms(workedSeconds)}
                </strong>
                <span className="m-timer-kicker">{clockedOut ? 'Day complete' : 'Remaining time'}</span>
                <span className="m-remaining-pill">
                  {clockedOut
                    ? `Out at ${formatTime(activeTodayRow?.clockOutAt)}`
                    : remainingMinutes > 0
                      ? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m left today`
                      : 'Shift target met'}
                </span>
              </MobileProgressRing>

              {!clockedOut && (
                <button
                  type="button"
                  className="m-checkout-btn"
                  disabled={clock.busy}
                  onClick={() => void clock.clockOut()}
                >
                  <LogOut size={17} aria-hidden="true" />
                  <span>{clock.busy ? 'Checking out…' : 'Check-out'}</span>
                </button>
              )}

              {activeTodayRow?.isLate && <StatusChip label={`Late (+${activeTodayRow.lateMinutes}m)`} tone="amber" />}
            </>
          )}
        </section>
      )}

      <div className="m-grid-3">
        <StatTile label="Check-in" value={tileCheckIn} tone="green" />
        <StatTile label="Check-out" value={tileCheckOut} tone="indigo" />
        <StatTile label="Total hours" value={tileHours} tone="blue" />
      </div>

      <button
        type="button"
        className={`m-wfh-btn ${wfhToday ? 'is-active' : ''}`.trim()}
        aria-pressed={wfhToday}
        onClick={toggleWfh}
      >
        {wfhToday ? <Check size={16} aria-hidden="true" /> : <Home size={16} aria-hidden="true" />}
        <span>{wfhToday ? 'Working from home today (active)' : 'Working from home today'}</span>
      </button>

      {profile && <ApplyLeaveSheet open={applyOpen} onClose={() => setApplyOpen(false)} profile={profile} today={today} />}
    </div>
  );
}
