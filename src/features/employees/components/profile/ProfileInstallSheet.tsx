import { PlusSquare, Share, Smartphone } from 'lucide-react';
import { BottomSheet } from '@/components/mobile';

export interface ProfileInstallSheetProps {
  open: boolean;
  onClose: () => void;
  isIos: boolean;
}

export function ProfileInstallSheet({ open, onClose, isIos }: ProfileInstallSheetProps) {
  return (
    <BottomSheet
      open={open}
      title="Install TeamAttend"
      subtitle={
        isIos
          ? 'Add TeamAttend to your iPhone Home Screen'
          : 'Install from your browser for quick daily access'
      }
      onClose={onClose}
      footer={
        <button type="button" className="m-pill-btn primary" onClick={onClose}>
          Got it
        </button>
      }
    >
      <div className="ta-pf-install-steps" data-testid="profile-install-sheet">
        {isIos ? (
          <>
            <div className="ta-pf-install-step">
              <span className="ta-pf-install-num" aria-hidden="true">
                <Share size={16} />
              </span>
              <div>
                <strong>1. Tap Share</strong>
                <p>Tap the Share button in Safari&apos;s toolbar.</p>
              </div>
            </div>
            <div className="ta-pf-install-step">
              <span className="ta-pf-install-num" aria-hidden="true">
                <PlusSquare size={16} />
              </span>
              <div>
                <strong>2. Add to Home Screen</strong>
                <p>Scroll down and select &ldquo;Add to Home Screen&rdquo;, then tap Add.</p>
              </div>
            </div>
          </>
        ) : (
          <div className="ta-pf-install-step">
            <span className="ta-pf-install-num" aria-hidden="true">
              <Smartphone size={16} />
            </span>
            <div>
              <strong>Use your browser menu</strong>
              <p>Open the browser menu and choose &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</p>
            </div>
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
