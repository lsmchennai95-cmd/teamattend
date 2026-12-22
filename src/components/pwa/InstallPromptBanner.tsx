import { Download, Share, X } from 'lucide-react';
import { usePwaInstall } from '@/hooks/usePwaInstall';

export function InstallPromptBanner() {
  const { canPromptInstall, showIosHint, promptInstall, dismiss } = usePwaInstall();

  if (!canPromptInstall && !showIosHint) return null;

  return (
    <aside className="m-install-banner" aria-label="Install TeamAttend">
      <div className="m-install-logo">
        <img src="/brand/christmas-icon-v2-64.png" alt="TeamAttend" width={30} height={30} decoding="async" />
      </div>
      <div className="m-install-copy">
        <strong>Install TeamAttend</strong>
        <span>
          {canPromptInstall ? (
            'Add to your home screen for quick daily check-ins.'
          ) : (
            <>
              Tap <Share size={13} style={{ display: 'inline', verticalAlign: '-2px' }} aria-hidden="true" /> Share →{' '}
              <b>Add to Home Screen</b>
            </>
          )}
        </span>
      </div>
      {canPromptInstall && (
        <button type="button" className="m-pill-btn primary" onClick={() => void promptInstall()}>
          <Download size={14} aria-hidden="true" />
          <span>Install app</span>
        </button>
      )}
      <button type="button" className="m-install-close" onClick={dismiss} aria-label="Dismiss install hint">
        <X size={16} aria-hidden="true" />
      </button>
    </aside>
  );
}
