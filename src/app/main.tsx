import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import '@/styles/global.css';
import '@/styles/mobile.css';

if (import.meta.env.PROD) {
  registerSW({ immediate: true });
} else if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  // Ensure leftover localhost service workers from prior builds do not serve stale Vite dev modules.
  void navigator.serviceWorker.getRegistrations().then((regs) => {
    for (const reg of regs) void reg.unregister();
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found in index.html');

createRoot(root).render(<App />);

if (typeof window !== 'undefined') {
  window.setTimeout(() => {
    try {
      window.sessionStorage?.removeItem('ta.chunkReloaded');
    } catch {
      // Ignore storage error
    }
  }, 5000);
}
