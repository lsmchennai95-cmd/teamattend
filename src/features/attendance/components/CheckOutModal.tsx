import { useEffect, useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { ConfirmModal, StatusChip } from '@/components/mobile';
import { OFFICE_TIMEZONE } from '@/lib/constants';
import type { HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { fetchServerTimeOffsetMs } from '@/services/supabase/serverTime';
import { dayjs } from '@/utils/date';
import { formatWorkedSoFarPadded, shouldShowBeforeShiftEndChip } from '../utils/checkOutHelpers';

export function CheckOutModal({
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
  onConfirm: () => Promise<string | null>;
  busy: boolean;
}) {
  const [offsetMs, setOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lockRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    lockRef.current = false;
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
  const earlyChip = shouldShowBeforeShiftEndChip(effectiveDate, today, config, holidays);
  const workedMinutes =
    clockInMs !== null ? Math.max(0, Math.floor((effectiveMs - clockInMs) / 60_000)) : 0;

  const handleClose = () => {
    if (submitting || busy) return;
    setErrorMsg(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (lockRef.current || submitting || busy) return;
    lockRef.current = true;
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
      lockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <ConfirmModal
      open={open}
      onClose={handleClose}
      onConfirm={handleConfirm}
      title="Check out now?"
      body={`It is ${istTimeText}. Once you confirm, your check-out time is saved.`}
      confirmLabel="Check out"
      confirmTone="purple"
      icon={<LogOut size={28} strokeWidth={2} />}
      iconTileBg="#EAE7FB"
      iconColor="#5B2FD1"
      busy={submitting || busy}
      error={errorMsg}
    >
      {earlyChip.show && (
        <div className="m-confirm-chip-row">
          <StatusChip label={`Before shift end · ${earlyChip.shiftEndLabel}`} tone="amber" />
        </div>
      )}
      <div className="m-confirm-info-strip">
        <div className="m-confirm-info-cell">
          <span className="m-confirm-info-lbl">Check-in</span>
          <strong className="m-confirm-info-val">{checkInText}</strong>
        </div>
        <div className="m-confirm-info-cell">
          <span className="m-confirm-info-lbl">Worked so far</span>
          <strong className="m-confirm-info-val">{formatWorkedSoFarPadded(workedMinutes)}</strong>
        </div>
      </div>
    </ConfirmModal>
  );
}
