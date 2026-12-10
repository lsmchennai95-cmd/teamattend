import { Check, CircleAlert, X } from 'lucide-react';
import type { ToastTone } from '@/contexts/toastContext';

export function Toast({
  message,
  tone,
  onDismiss,
}: {
  message: string;
  tone: ToastTone;
  onDismiss: () => void;
}) {
  return (
    <div className={`toast ${tone}`} role="status" aria-live="polite">
      {tone === 'success' ? <Check size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
      <span>{message}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss notification">
        <X size={15} />
      </button>
    </div>
  );
}
