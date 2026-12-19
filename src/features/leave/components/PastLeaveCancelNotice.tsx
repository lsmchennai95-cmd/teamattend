import { Lock } from 'lucide-react';

/**
 * Shared read-only lock notice + disabled Cancel button shown on Leave details views
 * once the leave start date has passed (IST).
 */
export function PastLeaveCancelNotice() {
  return (
    <div className="m-stack" style={{ gap: 10 }} data-testid="past-leave-cancel-locked">
      <div className="m-leave-past-locked-card" role="note">
        Cancel is not available. This leave date has passed. Leave can only be cancelled on the leave day or before
        it. Ask HR if a correction is needed.
      </div>
      <button
        type="button"
        className="m-leave-locked-cancel-btn"
        disabled
        aria-disabled="true"
        data-testid="past-leave-cancel-disabled-btn"
      >
        <Lock size={15} aria-hidden="true" />
        <span>Cancel leave</span>
      </button>
    </div>
  );
}
