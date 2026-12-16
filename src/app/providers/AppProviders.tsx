import { StrictMode, Suspense, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { BootPreloaderGate } from '@/components/feedback/BootPreloaderGate';
import { Preloader } from '@/components/feedback/Preloader';
import { ToastProvider } from '@/contexts/ToastProvider';
import { SessionProvider } from '@/features/auth/components/SessionProvider';

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <ToastProvider>
            <BootPreloaderGate>
              <Suspense fallback={<Preloader />}>{children}</Suspense>
            </BootPreloaderGate>
          </ToastProvider>
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>
  );
}
