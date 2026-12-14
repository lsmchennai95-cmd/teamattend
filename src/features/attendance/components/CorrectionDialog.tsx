import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { isHHmm, istInstant, monthOfKey } from '@/lib/time';
import type { UserProfile } from '@/types';
import { formatDate, officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { correctAttendance } from '@/services/supabase/attendance.service';

export interface CorrectionTarget {
  /** Preset employee and date (correcting an existing row); omit both to add a missing day. */
  employee?: Pick<UserProfile, 'uid' | 'employeeId' | 'name'>;
  date?: string;
  clockIn?: string;
  clockOut?: string;
}

type Employee = Pick<UserProfile, 'uid' | 'employeeId' | 'name'>;

/** Admin attendance correction: new times and a 10+ character reason; audited in the same batch. */
export function CorrectionDialog({
  target,
  employees,
  actorUid,
  onClose,
}: {
  target: CorrectionTarget | null;
  employees: Employee[];
  actorUid: string;
  onClose: () => void;
}) {
  const { config } = useOfficeConfig();
  const { notify } = useToast();
  const today = officeToday();
  const [uid, setUid] = useState(target?.employee?.uid ?? '');
  const [date, setDate] = useState(target?.date ?? today);
  const [clockIn, setClockIn] = useState(target?.clockIn ?? '10:00');
  const [clockOut, setClockOut] = useState(target?.clockOut ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = Boolean(target?.employee);
  const employee = target?.employee ?? employees.find((e) => e.uid === uid);
  const closed = Boolean(config.lastClosedMonth) && monthOfKey(date) <= config.lastClosedMonth;

  const save = async () => {
    setError(null);
    if (!employee) return setError('Choose an employee.');
    if (!date || date > today) return setError('Choose today or an earlier date.');
    if (!isHHmm(clockIn)) return setError('Enter the clock-in time.');
    if (clockOut && !isHHmm(clockOut)) return setError('Enter a valid clock-out time or leave it empty.');
    setBusy(true);
    try {
      await correctAttendance(
        {
          employee: { uid: employee.uid, employeeId: employee.employeeId },
          attendanceDate: date,
          clockInAt: istInstant(date, clockIn),
          clockOutAt: clockOut ? istInstant(date, clockOut) : null,
          reason,
        },
        actorUid,
      );
      notify(`Attendance for ${employee.name} on ${formatDate(date, 'MMM D')} corrected.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save the correction.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      title={preset ? `Correct attendance: ${target?.employee?.name}` : 'Add a missing attendance day'}
      description="Times are IST. The previous values, your reason and an audit log are saved with the change."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save correction'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        {!preset && (
          <div className="form-two">
            <label>
              Employee
              <select value={uid} onChange={(e) => setUid(e.target.value)} required>
                <option value="">Choose…</option>
                {employees.map((e) => (
                  <option key={e.uid} value={e.uid}>
                    {e.name} ({e.employeeId})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Date
              <input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} required />
            </label>
          </div>
        )}
        {preset && <p className="leave-footnote">Date: {formatDate(date, 'dddd, MMM D, YYYY')}</p>}
        <div className="form-two">
          <label>
            Clock in
            <input type="time" value={clockIn} onChange={(e) => setClockIn(e.target.value)} required />
          </label>
          <label>
            Clock out (optional)
            <input type="time" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
          </label>
        </div>
        <label>
          Reason (at least 10 characters)
          <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {closed && (
          <div className="confirm-note">
            {monthOfKey(date)} is closed. The correction updates the record, but the closed balance does not change.
            Add a balance adjustment if the employee&apos;s balance should change too.
          </div>
        )}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
