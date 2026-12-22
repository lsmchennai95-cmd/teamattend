import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OfflineScreen } from '@/components/pwa/OfflineScreen';
import { toErrorMessage } from '@/utils/errors';

describe('Offline PWA launch, Safari SW hardening & branded offline screen', () => {
  it('uses ONE unified injectManifest service worker with redirect stripping and no Supabase NetworkOnly interception', () => {
    const viteCfg = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    const swSrc = readFileSync(resolve(process.cwd(), 'src/sw.ts'), 'utf8');

    expect(existsSync(resolve(process.cwd(), 'public/sw.js'))).toBe(false);
    expect(existsSync(resolve(process.cwd(), 'public/firebase-messaging-sw.js'))).toBe(false);

    expect(viteCfg).toContain("strategies: 'injectManifest'");
    expect(viteCfg).toContain("filename: 'sw.ts'");
    expect(viteCfg).toContain("registerType: 'prompt'");
    expect(viteCfg).not.toContain("handler: 'NetworkOnly'");

    // Must NOT intercept cross-origin Supabase/API requests (prevents Safari "TypeError: Load failed")
    const swCode = swSrc
      .split(/\r?\n/)
      .filter((l) => !/^\s*\/\//.test(l))
      .join('\n');
    expect(swCode).not.toContain('NetworkOnly');
    expect(swCode).not.toMatch(/registerRoute\([\s\S]*supabase\.co/);

    // Must strip redirected responses both at precache write and at navigation serve time
    expect(swSrc).toContain('ensureNonRedirectedResponse');
    expect(swSrc).toContain('response.redirected');
    expect(swSrc).toContain("headers.delete('location')");
    expect(swSrc).toContain('addPlugins([stripRedirectsPlugin])');

    // Must keep safe offline navigation fallback chain ending in inline HTML Response
    expect(swSrc).toContain("matchPrecachedHtml(['/index.html', 'index.html'])");
    expect(swSrc).toContain("matchPrecachedHtml(['/offline.html', 'offline.html'])");
    expect(swSrc).toContain('buildInlineOfflineResponse()');

    // Must preserve SKIP_WAITING and Workbox cleanupOutdatedCaches() with zero unregister()
    expect(swSrc).toContain("data.type === 'SKIP_WAITING'");
    expect(swSrc).toContain('cleanupOutdatedCaches()');
    expect(swSrc).not.toContain('unregister(');
  });

  it('ships branded public/offline.html with exact copy, status indicator, retry probe, and auto-reconnect', () => {
    const html = readFileSync(resolve(process.cwd(), 'public/offline.html'), 'utf8');
    expect(html).toContain('TeamAttend');
    expect(html).toContain("You're currently offline");
    expect(html).toContain('Please check your internet connection. TeamAttend will reconnect automatically.');
    expect(html).toContain('Disconnected');
    expect(html).toContain('Retry');
    expect(html).toContain("addEventListener('online'");
    expect(html).toContain("addEventListener('offline'");
    expect(html).toContain('#5b3fd6');
    expect(html).not.toContain('window.location.href = \'http');
  });

  it('renders React OfflineScreen with exact brand copy, status states, and overlay mode', () => {
    const idleHtml = renderToStaticMarkup(createElement(OfflineScreen, { checking: false, overlay: false }));
    expect(idleHtml).toContain('You&#x27;re currently offline');
    expect(idleHtml).toContain('Please check your internet connection. TeamAttend will reconnect automatically.');
    expect(idleHtml).toContain('Disconnected');
    expect(idleHtml).toContain('Retry');
    expect(idleHtml).not.toContain('is-overlay');

    const checkingHtml = renderToStaticMarkup(createElement(OfflineScreen, { checking: true, overlay: true }));
    expect(checkingHtml).toContain('is-overlay');
    expect(checkingHtml).toContain('Checking connection…');
    expect(checkingHtml).toContain('disabled=""');
  });

  it('maps Safari/Chrome offline errors to friendly messages without leaking raw Load failed text', () => {
    expect(toErrorMessage(new TypeError('Load failed'))).toContain('You appear to be offline');
    expect(toErrorMessage(new TypeError('Failed to fetch'))).toContain('You appear to be offline');
    expect(toErrorMessage(new Error('NetworkError when attempting to fetch resource.'))).toContain(
      'You appear to be offline',
    );

    vi.stubGlobal('navigator', { onLine: false });
    try {
      expect(toErrorMessage(new Error('anything'))).toContain('You appear to be offline');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not wipe active Cache Storage before SKIP_WAITING inside activateWaitingAndReload', () => {
    const storeSrc = readFileSync(resolve(process.cwd(), 'src/services/pwa/appUpdateStore.ts'), 'utf8');
    const fnMatch = storeSrc.match(/export async function activateWaitingAndReload[\s\S]*?\n\}/);
    expect(fnMatch).not.toBeNull();
    expect(fnMatch?.[0]).not.toContain('await deleteOldAppCaches()');
  });
});
