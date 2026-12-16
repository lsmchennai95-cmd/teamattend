import { StrictMode, Suspense, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { BootPreloaderGate } from '@/components/feedback/BootPreloaderGate';
import { Preloader } from '@/components/feedback/Preloader';
import { RouteErrorBoundary } from '@/components/feedback/RouteErrorBoundary';
import { ToastProvider } from '@/contexts/ToastProvider';
import { SessionProvider } from '@/features/auth/components/SessionProvider';

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <ToastProvider>
            <BootPreloaderGate>
              <RouteErrorBoundary>
                <Suspense fallback={<Preloader />}>{children}</Suspense>
              </RouteErrorBoundary>
            </BootPreloaderGate>
          </ToastProvider>
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>
  );
}
