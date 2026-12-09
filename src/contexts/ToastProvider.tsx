import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Check, CircleAlert, X } from 'lucide-react';
import { ToastContext, type ToastTone } from './toastContext';

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const notify = useCallback((message: string, tone: ToastTone = 'success') => setToast({ message, tone }), []);
  const api = useMemo(() => ({ notify }), [notify]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {toast && (
        <div className={`toast ${toast.tone}`} role="status" aria-live="polite">
          {toast.tone === 'success' ? <Check size={16} /> : <CircleAlert size={16} />}
          {toast.message}
          <button onClick={() => setToast(null)} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}
    </ToastContext.Provider>
  );
}
