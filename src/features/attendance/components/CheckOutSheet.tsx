import { useEffect, useRef, useState } from 'react';
import { Clock3, LogOut, Pencil, Timer } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { OFFICE_TIMEZONE } from '@/lib/constants';
import type { HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { fetchServerTimeOffsetMs } from '@/services/supabase/serverTime';
import { dayjs, formatDate } from '@/utils/date';
import { formatWorkedSoFarPadded, shouldShowBeforeShiftEndChip } from '../utils/checkOutHelpers';
import { validateEditedAttendanceTime } from '../utils/timeEditValidation';
import { TimeStepperEditor } from './TimeStepperEditor';

export function CheckOutSheet({
  open,
  onClose,
  today,
  config,
  holidays,
  clockInMs,
  checkInText,
  onConfirm,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  today: string;
  config: OfficeConfig;
  holidays: HolidayMap;
  clockInMs: number | null;
  checkInText: string;
  onConfirm: (customTime?: Date | string | null) => Promise<string | null>;
  busy: boolean;
}) {
  const [offsetMs, setOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [editMode, setEditMode] = useState(false);
  const [initialHHmm, setInitialHHmm] = useState('19:00');
  const [editedHHmm, setEditedHHmm] = useState('19:00');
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

  const earlyChip = shouldShowBeforeShiftEndChip(effectiveDate, today, config, holidays);
  const workedMinutes =
    clockInMs !== null ? Math.max(0, Math.floor((effectiveMs - clockInMs) / 60_000)) : 0;

  const editValidation = validateEditedAttendanceTime({
    kind: 'check_out',
    dateKey: today,
    pickedHHmm: editedHHmm,
    initialHHmm,
    nowMs: effectiveMs,
    clockInMs,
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

  const isDisabled = submitting || busy || (editMode && !editValidation.valid);

  return (
    <BottomSheet
      open={open}
      title={editMode ? 'Edit check-out time' : 'Confirm check-out'}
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
            <LogOut size={16} aria-hidden="true" />
            <span>{submitting || busy ? 'Checking out…' : 'Confirm check-out'}</span>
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
              <span className="m-checkin-kicker">Your check-out time (IST)</span>
              <button type="button" className="m-edit-time-pill" onClick={enterEditMode}>
                <Pencil size={13} aria-hidden="true" />
                <span>Edit time</span>
              </button>
              {earlyChip.show && (
                <StatusChip label={`Before shift end · ${earlyChip.shiftEndLabel}`} tone="amber" />
              )}
            </div>

            <div className="m-list-card">
              <div className="m-list-row">
                <span className="m-checkin-row-ico" aria-hidden="true">
                  <Clock3 size={16} />
                </span>
                <div className="m-list-row-body">
                  <div className="m-list-row-title">Check-in</div>
                  <div className="m-list-row-sub">{checkInText}</div>
                </div>
              </div>

              <div className="m-list-row">
                <span className="m-checkin-row-ico" aria-hidden="true">
                  <Timer size={16} />
                </span>
                <div className="m-list-row-body">
                  <div className="m-list-row-title">Worked so far</div>
                  <div className="m-list-row-sub">{formatWorkedSoFarPadded(workedMinutes)}</div>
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
