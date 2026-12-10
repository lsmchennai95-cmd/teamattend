import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Toast } from '@/components/feedback/Toast';
import { ToastContext, type ToastTone } from './toastContext';

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const notify = useCallback((message: string, tone: ToastTone = 'success') => setToast({ message, tone }), []);
  const api = useMemo(() => ({ notify }), [notify]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {toast && <Toast message={toast.message} tone={toast.tone} onDismiss={() => setToast(null)} />}
    </ToastContext.Provider>
  );
}
