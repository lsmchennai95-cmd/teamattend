import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function BottomSheet({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (first && !dialog.contains(document.activeElement)) {
        first.focus();
      }
    }
    if (!open && dialog.open) {
      dialog.close();
    }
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
      className="m-sheet-dialog"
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
        <div className="m-sheet">
          <div className="m-sheet-handle-row" aria-hidden="true">
            <span className="m-sheet-handle" />
          </div>
          <div className="m-sheet-head">
            <div>
              <h2 id={titleId}>{title}</h2>
              {subtitle && <p>{subtitle}</p>}
            </div>
            <button type="button" className="m-sheet-close" onClick={onClose} aria-label={`Close ${title}`}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="m-sheet-body">{children}</div>
          {footer && <div className="m-sheet-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
