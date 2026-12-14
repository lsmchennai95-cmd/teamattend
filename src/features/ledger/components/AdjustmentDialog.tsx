import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { monthOfKey } from '@/lib/time';
import { officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { addAdjustment } from '@/services/supabase/leave.service';

/** Signed balance adjustment with a mandatory reason (the way to fix a closed month). */
export function AdjustmentDialog({
  open,
  employee,
  actorUid,
  onClose,
}: {
  open: boolean;
  employee: { uid: string; name: string };
  actorUid: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [month, setMonth] = useState(monthOfKey(officeToday()));
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await addAdjustment({ employeeUid: employee.uid, month, amount: Number(amount), reason }, actorUid);
      notify(`Balance adjusted by ${amount} day(s) for ${employee.name}.`);
      setAmount('');
      setReason('');
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save the adjustment.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={`Adjust leave balance: ${employee.name}`}
      description="Adds a signed ledger entry. Use a negative number to remove days. Nothing earlier is changed."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save adjustment'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Month
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} required />
          </label>
          <label>
            Days (half-day steps, e.g. 1.5 or -0.5)
            <input type="number" step="0.5" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          </label>
        </div>
        <label>
          Reason (at least 10 characters)
          <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
