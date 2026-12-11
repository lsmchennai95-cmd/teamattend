import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons row; rendered at the bottom. */
  footer?: ReactNode;
  wide?: boolean;
  variant?: 'modal' | 'drawer';
}

/**
 * Modal dialog / side drawer on the native <dialog> element: focus is trapped, Escape closes it,
 * the page behind is inert, and focus returns to the opener when closed.
 */
export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  wide,
  variant = 'modal',
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      const first = d.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (first && !d.contains(document.activeElement)) {
        first.focus();
      }
    }
    if (!open && d.open) d.close();
  }, [open]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const focusables = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => el.offsetParent !== null || el === document.activeElement,
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !ref.current.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !ref.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={ref}
      className={`dialog ${variant === 'drawer' ? 'drawer' : ''} ${wide ? 'wide' : ''}`.trim()}
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="dialog-head">
            <div>
              <h2 id={titleId}>{title}</h2>
              {description && <p>{description}</p>}
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
              <X size={18} />
            </button>
          </div>
          <div className="dialog-content">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export const Modal = (props: Omit<DialogProps, 'variant'>) => <Dialog {...props} variant="modal" />;
export const Drawer = (props: Omit<DialogProps, 'variant'>) => <Dialog {...props} variant="drawer" />;
