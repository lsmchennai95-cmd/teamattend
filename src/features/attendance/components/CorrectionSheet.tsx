import { useMemo, useState, type FormEvent } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import type { CorrectionTarget } from '@/features/attendance/components/CorrectionDialog';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { evaluateDay } from '@/lib/attendanceRules';
import { istInstant } from '@/lib/time';
import { correctAttendance } from '@/services/supabase/attendance.service';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

export interface MobileCorrectionTarget {
  employee: NonNullable<CorrectionTarget['employee']>;
  date: string;
  clockIn?: string;
  clockOut?: string;
}

export function CorrectionSheet({
  target,
  today,
  actorUid,
  onClose,
}: {
  target: MobileCorrectionTarget;
  today: string;
  actorUid: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const { config, holidays } = useOfficeConfig();
  const [clockIn, setClockIn] = useState(target?.clockIn || '10:00');
  const [clockOut, setClockOut] = useState(target?.clockOut || '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewStatus = useMemo(() => {
    if (!clockIn) return null;
    try {
      const inDate = istInstant(target.date, clockIn);
      const outDate = clockOut ? istInstant(target.date, clockOut) : null;
      return evaluateDay(
        { dateKey: target.date, today, record: { clockInAt: inDate, clockOutAt: outDate } },
        config,
        holidays,
      ).status;
    } catch {
      return null;
    }
  }, [target.date, clockIn, clockOut, today, config, holidays]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await correctAttendance(
        {
          employee: target.employee,
          attendanceDate: target.date,
          clockInAt: istInstant(target.date, clockIn),
          clockOutAt: clockOut ? istInstant(target.date, clockOut) : null,
          reason,
        },
        actorUid,
      );
      notify('Attendance correction saved to audit log.');
      onClose();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not save attendance correction.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open
      title="Correct attendance"
      subtitle={`${target.employee.name} · ${formatDate(target.date, 'ddd, D MMM YYYY')}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="m-correction-form" className="m-pill-btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save correction'}
          </button>
        </>
      }
    >
      <form id="m-correction-form" className="m-stack" onSubmit={submit}>
        <div className="m-grid-2">
          <label className="m-field">
            Clock in (IST)
            <input type="time" value={clockIn} onChange={(e) => setClockIn(e.target.value)} required />
          </label>
          <label className="m-field">
            Clock out (IST)
            <input type="time" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
          </label>
        </div>

        <div className="m-card" style={{ padding: 12 }}>
          <div className="m-row-between">
            <span style={{ fontSize: 13, color: 'var(--ta-m-muted)' }}>Resulting status</span>
            <StatusChip label={previewStatus || 'Present'} />
          </div>
        </div>

        <label className="m-field">
          Reason (required, saved to audit log)
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            minLength={10}
            maxLength={300}
            placeholder="Explain why this attendance record is being corrected"
            required
          />
        </label>

        {error && <Alert tone="error">{error}</Alert>}
      </form>
    </BottomSheet>
  );
}
