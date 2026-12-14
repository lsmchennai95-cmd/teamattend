import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { cancelLeaveRequest } from '@/services/supabase/leave.service';

/** Admin cancels a leave record: its days are released and its charge reversed, with a reason and audit. */
export function CancelLeaveDialog({
  record,
  employeeName,
  actorUid,
  onClose,
}: {
  record: WithId<LeaveRecord>;
  employeeName: string;
  actorUid: string;
  onClose: () => void;
}) {
  const { config } = useOfficeConfig();
  const { notify } = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const range =
    record.endDate !== record.startDate
      ? `${formatDate(record.startDate, 'MMM D')} – ${formatDate(record.endDate, 'MMM D, YYYY')}`
      : formatDate(record.startDate, 'MMM D, YYYY');

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelLeaveRequest(record.id, reason, actorUid, config.lastClosedMonth);
      notify(`Leave for ${employeeName} cancelled; ${record.duration} day(s) returned.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not cancel the leave.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Cancel leave"
      description={`${employeeName}: ${record.leaveType}, ${range} (${record.duration} day${record.duration === 1 ? '' : 's'}).`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Keep leave
          </button>
          <button className="btn danger" disabled={busy} onClick={() => void confirm()}>
            {busy ? 'Cancelling…' : 'Cancel leave'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <label>
          Reason (at least 10 characters, saved in the audit log)
          <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <p className="leave-footnote">The days become free again and the charged days are returned to the balance.</p>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
