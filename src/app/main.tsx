import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import {
  bindServiceWorkerRegistration,
  clearReloadLoopGuard,
  syncWaitingWorker,
} from '@/services/pwa/appUpdateStore';
import {
  attemptChunkRecovery,
  clearChunkReloadGuardIfHealthy,
} from '@/services/pwa/chunkRecovery';
import App from './App';
import '@/styles/global.css';
import '@/styles/mobile.css';

if (typeof window !== 'undefined') {
  // Handle Vite dynamic import / CSS preload failures safely (e.g. stale HTML after deploy).
  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as Event & { payload?: unknown }).payload ?? new Error('Failed to fetch dynamically imported module');
    event.preventDefault();
    void attemptChunkRecovery(payload);
  });
}

if (import.meta.env.PROD) {
  let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
  updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      bindServiceWorkerRegistration({ updateSW, needRefresh: true });
    },
    onRegisteredSW(_swUrl, registration) {
      bindServiceWorkerRegistration({ registration, updateSW });
    },
    onRegisterError(err) {
      if (import.meta.env.DEV) {
        console.warn('[pwa] Service worker registration skipped:', err);
      }
    },
  });
  bindServiceWorkerRegistration({ updateSW });
} else if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  // Clean stale dev workers, while preserving simulated registrations if present.
  void navigator.serviceWorker.getRegistrations?.().then((regs) => {
    for (const reg of regs) {
      if (reg.waiting) syncWaitingWorker(reg);
      else void reg.unregister();
    }
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found in index.html');

createRoot(root).render(<App />);

if (typeof window !== 'undefined') {
  window.setTimeout(() => {
    clearReloadLoopGuard();
    // Only clear the chunk-reload guard when this boot completed without a chunk error.
    clearChunkReloadGuardIfHealthy();
  }, 5000);
}
