import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  confirmTone?: 'purple' | 'danger';
  icon: ReactNode;
  iconTileBg: string;
  iconColor: string;
  busy?: boolean;
  error?: string | null;
  children?: ReactNode;
}

/**
 * Centered accessible confirmation dialog with focus trap, Esc/backdrop dismissal,
 * page scroll lock, inline error reporting, and double-submit protection.
 */
export function ConfirmModal({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  confirmTone = 'purple',
  icon,
  iconTileBg,
  iconColor,
  busy = false,
  error = null,
  children,
}: ConfirmModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const submitLockRef = useRef(false);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) {
      submitLockRef.current = false;
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        previousFocusRef.current?.focus();
        previousFocusRef.current = null;
      }
      return undefined;
    }

    wasOpenRef.current = true;
    submitLockRef.current = false;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const focusTarget = cancelBtnRef.current;
    if (focusTarget) focusTarget.focus();

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [open]);

  if (!open) return null;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!busy) onClose();
      return;
    }
    if (e.key !== 'Tab' || !cardRef.current) return;

    const focusables = Array.from(
      cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!active || active === first || !cardRef.current.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !cardRef.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const handleBackdropClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && !busy) {
      onClose();
    }
  };

  const handleConfirmClick = async () => {
    if (submitLockRef.current || busy) return;
    submitLockRef.current = true;
    try {
      await onConfirm();
    } finally {
      submitLockRef.current = false;
    }
  };

  return (
    <div
      className="m-confirm-overlay"
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={cardRef}
        className="m-confirm-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <div
          className="m-confirm-icon"
          style={{ background: iconTileBg, color: iconColor }}
          aria-hidden="true"
        >
          {icon}
        </div>

        <h2 id={titleId} className="m-confirm-title">
          {title}
        </h2>
        <p id={descId} className="m-confirm-body">
          {body}
        </p>

        {children && <div className="m-confirm-extra">{children}</div>}

        <div aria-live="polite">
          {error && (
            <div className="m-confirm-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="m-confirm-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="m-confirm-btn is-cancel"
            onClick={onClose}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`m-confirm-btn is-${confirmTone}`}
            onClick={() => void handleConfirmClick()}
            disabled={busy}
          >
            {busy && <span className="m-auth-spinner" aria-hidden="true" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
