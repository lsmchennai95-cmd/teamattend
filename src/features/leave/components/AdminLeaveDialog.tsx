import { useEffect, useMemo, useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import type { WithId } from '@/services/supabase/realtime';
import { useActiveLeaveTypes } from '../hooks/useLeave';
import { monthOfKey } from '@/lib/time';
import type { LeaveRecord, LeaveType, UserProfile } from '@/types';
import { formatDate, officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { correctLeave, previewLeave, reviewLeaveRequest, submitLeaveRequest } from '@/services/supabase/leave.service';

const LEAVE_TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/**
 * Admin leave entry for an employee, or correction of an existing record (cancel + re-record). A reason
 * of at least 10 characters is required; the write is audited.
 */
export function AdminLeaveDialog({
  employees,
  presetUid,
  correcting,
  actorUid,
  onClose,
}: {
  employees: UserProfile[];
  presetUid?: string;
  correcting?: WithId<LeaveRecord>;
  actorUid: string;
  onClose: () => void;
}) {
  const { config, holidays } = useOfficeConfig();
  const { notify } = useToast();
  const today = officeToday();
  const leaveTypes = useActiveLeaveTypes();
  const [leaveTypeId, setLeaveTypeId] = useState(correcting?.leaveTypeId ?? '');
  const [uid, setUid] = useState(correcting?.employeeUid ?? presetUid ?? '');
  const [type, setType] = useState<LeaveType>(correcting?.leaveType ?? 'Full Day');
  const [start, setStart] = useState(correcting?.startDate ?? today);
  const [end, setEnd] = useState(correcting?.endDate ?? today);
  const [session, setSession] = useState<'am' | 'pm'>(correcting?.session ?? 'am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const employee = employees.find((e) => e.uid === uid) ?? null;

  useEffect(() => {
    if (!leaveTypeId && leaveTypes.data.length > 0) {
      const def = leaveTypes.data.find((t) => t.code === 'annual') ?? leaveTypes.data[0];
      if (def) setLeaveTypeId(def.id);
    }
  }, [leaveTypeId, leaveTypes.data]);
  const policy = useEmployeePolicy(employee, monthOfKey(start || today));
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
  const ctx = { config, holidays, excludeHolidays };

  const preview = useMemo(() => {
    try {
      const plan = previewLeave({ type, startDate: start, endDate: end, reason }, { config, holidays, excludeHolidays });
      return {
        text: `${plan.duration} day${plan.duration === 1 ? '' : 's'} of leave: ${plan.days.map((d) => formatDate(d.date, 'MMM D')).join(', ')}`,
        error: null,
      };
    } catch (err) {
      return { text: null, error: toErrorMessage(err) };
    }
  }, [type, start, end, reason, config, holidays, excludeHolidays]);

  const save = async () => {
    setError(null);
    if (!employee) return setError('Choose an employee.');
    setBusy(true);
    const input = {
      type,
      leaveTypeId: leaveTypeId || undefined,
      startDate: start,
      endDate: end,
      reason,
      session: type === 'Half Day' ? session : undefined,
    };
    try {
      if (correcting) {
        await correctLeave(
          correcting.id,
          { employeeUid: employee.uid, employeeRecordId: employee.employeeRecordId, actorUid, input },
          ctx,
        );
        notify(`Leave for ${employee.name} corrected.`);
      } else {
        const newId = await submitLeaveRequest(
          { employeeUid: employee.uid, employeeRecordId: employee.employeeRecordId, actorUid, byAdmin: true, input },
          ctx,
        );
        await reviewLeaveRequest(newId, 'approved', reason.trim());
        notify(`Leave recorded & approved for ${employee.name}.`);
      }
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save the leave.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={correcting ? 'Correct leave' : 'Add leave'}
      description={
        correcting
          ? 'The original record is cancelled (its charge is reversed) and the corrected leave is recorded. Both steps are audited.'
          : 'Records leave for an employee. Sundays and, per policy, holidays are not counted.'
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || preview.error !== null} onClick={() => void save()}>
            {busy ? 'Saving…' : correcting ? 'Save correction' : 'Record leave'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Employee
            <select
              value={uid}
              onChange={(e) => setUid(e.target.value)}
              disabled={Boolean(correcting || presetUid)}
              required
            >
              <option value="">Choose…</option>
              {employees.map((e) => (
                <option key={e.uid} value={e.uid}>
                  {e.name} ({e.employeeId})
                </option>
              ))}
            </select>
          </label>
          {leaveTypes.data.length > 0 && (
            <label>
              Leave category
              <select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)}>
                {leaveTypes.data.map((lt) => (
                  <option key={lt.id} value={lt.id}>
                    {lt.name}
                    {lt.countsTowardBalance ? '' : ' (Unpaid)'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Duration
            <select value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
              {LEAVE_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-two">
          <label>
            {type === 'Multiple Days' ? 'Start date' : 'Date'}
            <input
              type="date"
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
                if (type !== 'Multiple Days') setEnd(e.target.value);
              }}
              required
            />
          </label>
          {type === 'Multiple Days' ? (
            <label>
              End date
              <input type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} required />
            </label>
          ) : type === 'Half Day' ? (
            <label>
              Session
              <select value={session} onChange={(e) => setSession(e.target.value as 'am' | 'pm')}>
                <option value="am">Morning</option>
                <option value="pm">Afternoon</option>
              </select>
            </label>
          ) : (
            <span />
          )}
        </div>
        <label>
          Reason (at least 10 characters, saved in the audit log)
          <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <p className="leave-footnote" aria-live="polite">
          {preview.text ?? preview.error}
        </p>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
