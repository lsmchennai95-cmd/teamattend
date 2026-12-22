import { useState } from 'react';
import { ArrowLeft, ChevronRight, FileText, FolderOpen } from 'lucide-react';
import { BottomSheet } from '@/components/mobile';
import type { CompanyLeavePolicySettings } from '@/lib/companyLeavePolicy';
import { buildCompanyRulesItems } from '../../utils/profileViewModel';

export interface ProfileDocumentsSheetProps {
  open: boolean;
  onClose: () => void;
  policyVersionLabel: string;
  policyEffectiveFrom: string;
  policySettings: CompanyLeavePolicySettings;
}

export function ProfileDocumentsSheet({
  open,
  onClose,
  policyVersionLabel,
  policyEffectiveFrom,
  policySettings,
}: ProfileDocumentsSheetProps) {
  const [viewingPolicy, setViewingPolicy] = useState(false);
  const rules = buildCompanyRulesItems(policySettings, policyVersionLabel);

  const handleClose = () => {
    setViewingPolicy(false);
    onClose();
  };

  return (
    <BottomSheet
      open={open}
      title={viewingPolicy ? `Leave and Attendance Policy v${policyVersionLabel}` : 'My documents'}
      subtitle={
        viewingPolicy
          ? `In force since ${policyEffectiveFrom}`
          : 'Policies and documents shared with you'
      }
      onClose={handleClose}
      footer={
        viewingPolicy ? (
          <button
            type="button"
            className="m-pill-btn"
            onClick={() => setViewingPolicy(false)}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to documents</span>
          </button>
        ) : (
          <button type="button" className="m-pill-btn primary" onClick={handleClose}>
            Done
          </button>
        )
      }
    >
      {viewingPolicy ? (
        <div className="ta-pf-policy-viewer" data-testid="profile-policy-viewer">
          {rules.map((item) => (
            <div key={item.key} className="ta-pf-policy-viewer-row">
              <strong>{item.title}</strong>
              <p>{item.detail}</p>
            </div>
          ))}
          <div className="ta-pf-policy-viewer-row">
            <strong>Half-day sessions</strong>
            <p>
              First half: {policySettings.half_day_sessions.first.start}–{policySettings.half_day_sessions.first.end}.
              Second half: {policySettings.half_day_sessions.second.start}–{policySettings.half_day_sessions.second.end}.
            </p>
          </div>
          <div className="ta-pf-policy-viewer-row">
            <strong>Deduction order</strong>
            <p>
              {policySettings.deduction_order
                .map((s) => (s === 'balance' ? 'Paid leave balance' : 'Loss of Pay (LOP)'))
                .join(' → ')}
              .
            </p>
          </div>
        </div>
      ) : (
        <div className="ta-pf-sheet-stack" data-testid="profile-documents-sheet">
          <button
            type="button"
            className="ta-pf-doc-row"
            onClick={() => setViewingPolicy(true)}
            data-testid="profile-doc-policy-btn"
          >
            <span className="ta-pf-doc-icon" aria-hidden="true">
              <FileText size={18} />
            </span>
            <span className="ta-pf-doc-copy">
              <strong>Leave and Attendance Policy v{policyVersionLabel}</strong>
              <span>Company rules · Effective {policyEffectiveFrom}</span>
            </span>
            <ChevronRight size={17} className="ta-pf-row-chevron" aria-hidden="true" />
          </button>

          <div className="ta-pf-doc-empty" data-testid="profile-documents-empty">
            <span className="ta-pf-doc-empty-icon" aria-hidden="true">
              <FolderOpen size={22} />
            </span>
            <strong>HR-shared documents</strong>
            <p>Documents HR shares with you will show up here.</p>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
