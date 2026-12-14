import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { policyAssignments } from '@/lib/normalize';
import { earliestEffectiveFrom, type Policy } from '@/lib/policies';
import type { UserProfile } from '@/types';
import { formatDate, officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { assignPolicy } from '@/services/supabase/leave-policy.service';

/**
 * Adds a policy assignment from a date (e.g. trainee → permanent). Earlier assignments stay as history;
 * the assignment in force for a month is the latest one starting on or before its last day.
 */
export function AssignPolicyDialog({
  employee,
  policies,
  actorUid,
  onClose,
}: {
  employee: UserProfile;
  policies: Policy[];
  actorUid: string;
  onClose: () => void;
}) {
  const { config } = useOfficeConfig();
  const { notify } = useToast();
  const earliest = earliestEffectiveFrom(config.lastClosedMonth, officeToday());
  const active = policies.filter((p) => p.status === 'active');
  const [policyId, setPolicyId] = useState(
    active.find((p) => p.employmentType === employee.employmentType)?.id ?? active[0]?.id ?? '',
  );
  const [effectiveFrom, setEffectiveFrom] = useState(earliest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = policyAssignments(employee);

  const save = async () => {
    setError(null);
    if (effectiveFrom < earliest)
      return setError(`The earliest allowed date is ${formatDate(earliest, 'MMM D, YYYY')}; closed months cannot change.`);
    setBusy(true);
    try {
      await assignPolicy(employee.uid, current, { policyId, effectiveFrom }, actorUid);
      notify(`${policies.find((p) => p.id === policyId)?.name} assigned to ${employee.name}.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not assign the policy.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={`Assign leave policy: ${employee.name}`}
      description="Applies from the chosen date. Closed months are not affected."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !policyId} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Assign policy'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Policy
            <select value={policyId} onChange={(e) => setPolicyId(e.target.value)}>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.employmentType})
                </option>
              ))}
            </select>
          </label>
          <label>
            Effective from
            <input type="date" min={earliest} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </label>
        </div>
        {current.length > 0 && (
          <div>
            <p className="leave-footnote">Assignment history</p>
            <ul className="change-list">
              {current.map((a) => (
                <li key={a.effectiveFrom}>
                  {formatDate(a.effectiveFrom, 'MMM D, YYYY')}: {policies.find((p) => p.id === a.policyId)?.name ?? a.policyId}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!active.length && <Alert tone="error">No active policy exists. Create one on the Leave Policy page.</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
