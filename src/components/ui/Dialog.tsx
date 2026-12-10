import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface DialogProps {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons row; rendered at the bottom. */
  footer?: ReactNode;
  wide?: boolean;
}

/**
 * Modal dialog on the native <dialog> element: focus is trapped and Escape closes it (the browser does
 * both), the page behind is inert, and focus returns to the opener when it closes.
 */
export function Dialog({ open, title, description, onClose, children, footer, wide }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? 'wide' : ''}`}
      aria-labelledby="dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="dialog-head">
            <div>
              <h2 id="dialog-title">{title}</h2>
              {description && <p>{description}</p>}
            </div>
            <button type="button" className="more-btn" onClick={onClose} aria-label="Close dialog">
              <X />
            </button>
          </div>
          <div className="dialog-content">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
