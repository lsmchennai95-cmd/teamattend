import { StrictMode, Suspense, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { LoadingScreen } from '@/components/feedback/LoadingScreen';
import { ToastProvider } from '@/contexts/ToastProvider';
import { SessionProvider } from '@/features/auth/components/SessionProvider';

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <ToastProvider>
            <Suspense fallback={<LoadingScreen />}>{children}</Suspense>
          </ToastProvider>
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>
  );
}
