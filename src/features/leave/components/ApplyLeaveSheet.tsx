import { useState } from 'react';
import { BottomSheet } from '@/components/mobile';
import type { UserProfile } from '@/types';
import { ApplyLeaveForm, type ApplyLeaveFormFooterState } from './ApplyLeaveForm';

export function ApplyLeaveSheet({
  open,
  onClose,
  profile,
  today,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  profile: UserProfile;
  today: string;
  onApplied?: () => void;
}) {
  const [footerState, setFooterState] = useState<ApplyLeaveFormFooterState>({
    busy: false,
    canSubmit: true,
    submitLabel: 'Apply leave',
    submitTone: 'primary',
  });

  return (
    <BottomSheet
      open={open}
      title="Apply for leave"
      subtitle="Working days exclude Sundays and configured holidays."
      onClose={() => {
        if (!footerState.busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={footerState.busy}>
            Cancel
          </button>
          <button
            type="submit"
            form="m-apply-leave-form"
            className={`m-pill-btn ${footerState.submitTone === 'danger-gradient' ? 'is-lop-danger' : 'primary'}`}
            disabled={!footerState.canSubmit}
            data-testid="submit-apply-leave-btn"
          >
            {footerState.submitLabel}
          </button>
        </>
      }
    >
      <ApplyLeaveForm
        profile={profile}
        today={today}
        resetToken={open}
        onFooterStateChange={setFooterState}
        onApplied={() => {
          onApplied?.();
          onClose();
        }}
      />
    </BottomSheet>
  );
}
