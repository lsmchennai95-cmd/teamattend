import { useEffect, useState } from 'react';
import { Clock3, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { OFFICE_TIMEZONE } from '@/lib/constants';
import { dayType, lateInfo, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { formatHHmm, parseHHmm, weekdayOfKey } from '@/lib/time';
import { fetchServerTimeOffsetMs } from '@/services/supabase/serverTime';
import { dayjs, formatDate } from '@/utils/date';

function to12Hour(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${String(h12).padStart(2, '0')}:${String(mRaw).padStart(2, '0')} ${period}`;
}

export function CheckInSheet({
  open,
  onClose,
  today,
  config,
  holidays,
  onConfirm,
  busy,
  autoWeekday = '19:10',
  autoSaturday = '15:10',
}: {
  open: boolean;
  onClose: () => void;
  today: string;
  config: OfficeConfig;
  holidays: HolidayMap;
  onConfirm: () => Promise<string | null>;
  busy: boolean;
  autoWeekday?: string;
  autoSaturday?: string;
}) {
  const [offsetMs, setOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setNowMs(Date.now());
    setErrorMsg(null);
    void fetchServerTimeOffsetMs().then((offset) => {
      if (active) setOffsetMs(offset);
    });
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 1000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        tick();
        void fetchServerTimeOffsetMs().then((offset) => {
          if (active) setOffsetMs(offset);
        });
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [open]);

  const effectiveMs = nowMs + offsetMs;
  const effectiveDate = new Date(effectiveMs);
  const istTimeText = dayjs(effectiveMs).tz(OFFICE_TIMEZONE).format('hh:mm A');
  const istDateHeading = formatDate(today, 'dddd, D MMMM YYYY');

  const dt = dayType(today, config, holidays);
  const weekday = weekdayOfKey(today);
  const shiftLabel =
    dt.kind === 'working'
      ? `${weekday === 6 ? 'Saturday Shift' : 'General Shift'} · ${to12Hour(dt.schedule.start)} – ${to12Hour(dt.schedule.end)}`
      : `${dt.name} · Office Closed`;

  const late = dt.kind === 'working' ? lateInfo(effectiveDate, dt.schedule) : { isLate: false, lateMinutes: 0 };
  const graceTimeText =
    dt.kind === 'working'
      ? to12Hour(formatHHmm(parseHHmm(dt.schedule.start) + dt.schedule.graceMinutes))
      : '10:15 AM';

  const statusChipLabel = late.isLate
    ? `Late (+${late.lateMinutes}m)`
    : `On time · grace till ${graceTimeText}`;

  const handleConfirm = async () => {
    if (submitting || busy) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const err = await onConfirm();
      if (err) {
        setErrorMsg(err);
      } else {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isDisabled = submitting || busy || dt.kind !== 'working';

  return (
    <BottomSheet
      open={open}
      title="Confirm check-in"
      subtitle={istDateHeading}
      onClose={submitting ? () => undefined : onClose}
      footer={
        <div className="m-grid-2">
          <button
            type="button"
            className="m-pill-btn"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="button"
            className="m-pill-btn primary"
            onClick={() => void handleConfirm()}
            disabled={isDisabled}
          >
            {submitting || busy ? 'Checking in…' : 'Confirm check-in'}
          </button>
        </div>
      }
    >
      <div className="m-stack">
        <div className="m-checkin-hero">
          <span className="m-checkin-kicker">Your check-in time (IST)</span>
          <strong className="m-checkin-clock">{istTimeText}</strong>
          <StatusChip label={statusChipLabel} tone={late.isLate ? 'amber' : 'green'} />
        </div>

        <div className="m-list-card">
          <div className="m-list-row">
            <span className="m-checkin-row-ico" aria-hidden="true">
              <Clock3 size={16} />
            </span>
            <div className="m-list-row-body">
              <div className="m-list-row-title">Shift</div>
              <div className="m-list-row-sub">{shiftLabel}</div>
            </div>
          </div>
        </div>

        <div className="m-checkin-auto-box">
          <div className="m-checkin-auto-head">
            <ShieldCheck size={16} aria-hidden="true" />
            <strong>Auto check-out</strong>
          </div>
          <p>
            If you forget to check out, the system automatically checks you out at{' '}
            <b>{to12Hour(autoWeekday)} IST</b> on weekdays or <b>{to12Hour(autoSaturday)} IST</b> on Saturdays.
          </p>
        </div>

        {errorMsg && <Alert tone="error">{errorMsg}</Alert>}
      </div>
    </BottomSheet>
  );
}
