import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { reviewLeaveRequest } from '@/services/supabase/leave.service';
import type { LeaveRecord } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

/** Admin dialog to approve or reject a pending employee leave request (audited). */
export function ReviewLeaveDialog({
  record,
  employeeName,
  onClose,
}: {
  record: LeaveRecord & { id: string };
  employeeName: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const range =
    record.endDate !== record.startDate
      ? `${formatDate(record.startDate, 'MMM D')} – ${formatDate(record.endDate, 'MMM D, YYYY')}`
      : formatDate(record.startDate, 'MMM D, YYYY');

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await reviewLeaveRequest(record.id, decision, note);
      notify(`Leave request for ${employeeName} ${decision}.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not update leave request.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Review leave request"
      description={`${employeeName}: ${record.leaveTypeName ?? record.leaveType}, ${range} (${record.duration} day${record.duration === 1 ? '' : 's'}).`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Close
          </button>
          <button
            className={decision === 'rejected' ? 'btn danger' : 'btn primary'}
            disabled={busy || (decision === 'rejected' && note.trim().length < 5)}
            onClick={() => void submit()}
          >
            {busy ? 'Saving…' : decision === 'approved' ? 'Approve leave' : 'Reject leave'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Decision
            <select value={decision} onChange={(e) => setDecision(e.target.value as 'approved' | 'rejected')}>
              <option value="approved">Approve request</option>
              <option value="rejected">Reject request</option>
            </select>
          </label>
          <div className="leave-footnote" style={{ alignSelf: 'end', marginBottom: 6 }}>
            Employee reason: {record.reason || '—'}
          </div>
        </div>
        <label>
          {decision === 'rejected' ? 'Rejection reason (at least 5 characters)' : 'Reviewer note (optional)'}
          <textarea
            rows={3}
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={decision === 'rejected' ? 'Explain why the request cannot be approved…' : 'Optional note'}
          />
        </label>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
