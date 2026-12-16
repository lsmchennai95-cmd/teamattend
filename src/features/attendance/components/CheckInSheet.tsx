import { useEffect, useRef, useState } from 'react';
import { Clock3, Pencil } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { OFFICE_TIMEZONE } from '@/lib/constants';
import { dayType, lateInfo, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { formatHHmm, parseHHmm, weekdayOfKey } from '@/lib/time';
import { fetchServerTimeOffsetMs } from '@/services/supabase/serverTime';
import { dayjs, formatDate } from '@/utils/date';
import { validateEditedAttendanceTime } from '../utils/timeEditValidation';
import { TimeStepperEditor } from './TimeStepperEditor';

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
}: {
  open: boolean;
  onClose: () => void;
  today: string;
  config: OfficeConfig;
  holidays: HolidayMap;
  onConfirm: (customTime?: Date | string | null) => Promise<string | null>;
  busy: boolean;
}) {
  const [offsetMs, setOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [editMode, setEditMode] = useState(false);
  const [initialHHmm, setInitialHHmm] = useState('10:00');
  const [editedHHmm, setEditedHHmm] = useState('10:00');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setEditMode(false);
      return undefined;
    }
    let active = true;
    submitLockRef.current = false;
    setNowMs(Date.now());
    setErrorMsg(null);
    setEditMode(false);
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
  const currentHHmm = dayjs(effectiveMs).tz(OFFICE_TIMEZONE).format('HH:mm');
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

  const editValidation = validateEditedAttendanceTime({
    kind: 'check_in',
    dateKey: today,
    pickedHHmm: editedHHmm,
    initialHHmm,
    nowMs: effectiveMs,
  });

  const enterEditMode = () => {
    setInitialHHmm(currentHHmm);
    setEditedHHmm(currentHHmm);
    setErrorMsg(null);
    setEditMode(true);
  };

  const cancelEditOrClose = () => {
    if (submitting || busy) return;
    if (editMode) {
      setEditMode(false);
      setErrorMsg(null);
      return;
    }
    onClose();
  };

  const handleConfirm = async () => {
    if (submitLockRef.current || submitting || busy) return;
    if (editMode && !editValidation.valid) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const customTime = editMode ? editValidation.customTimeIso : null;
      const err = await onConfirm(customTime);
      if (err) {
        setErrorMsg(err);
      } else {
        setEditMode(false);
        onClose();
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const isDisabled = submitting || busy || dt.kind !== 'working' || (editMode && !editValidation.valid);

  return (
    <BottomSheet
      open={open}
      title={editMode ? 'Edit check-in time' : 'Confirm check-in'}
      subtitle={istDateHeading}
      onClose={cancelEditOrClose}
      footer={
        <div className="m-grid-2">
          <button
            type="button"
            className="m-pill-btn"
            onClick={cancelEditOrClose}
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
        {editMode ? (
          <TimeStepperEditor
            valueHHmm={editedHHmm}
            onChangeHHmm={setEditedHHmm}
            error={editValidation.error}
          />
        ) : (
          <>
            <div className="m-checkin-hero">
              <strong className="m-checkin-clock">{istTimeText}</strong>
              <span className="m-checkin-kicker">Your check-in time (IST)</span>
              <button type="button" className="m-edit-time-pill" onClick={enterEditMode}>
                <Pencil size={13} aria-hidden="true" />
                <span>Edit time</span>
              </button>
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
          </>
        )}

        <div aria-live="polite">
          {errorMsg && <Alert tone="error">{errorMsg}</Alert>}
        </div>
      </div>
    </BottomSheet>
  );
}
