/// <reference lib="webworker" />

import { addPlugins, cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import type { PrecacheEntry } from 'workbox-precaching';
import type { WorkboxPlugin } from 'workbox-core';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | PrecacheEntry>;
};

const INLINE_OFFLINE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#5B3FD6" />
    <title>Offline — TeamAttend</title>
    <style>
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;background:linear-gradient(180deg,#f6f4fd,#ffffff);color:#0f172a;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
      .card{width:100%;max-width:380px;background:#fff;border:1px solid #ece8f8;border-radius:20px;box-shadow:0 8px 28px rgba(91,63,214,.09);padding:32px 24px;text-align:center}
      .brand{display:inline-flex;align-items:center;gap:10px;margin-bottom:18px;font-size:18px;font-weight:700;letter-spacing:-.02em;color:#5b3fd6}
      .icon{width:56px;height:56px;margin:0 auto 16px;border-radius:16px;background:#f3eeff;color:#5b3fd6;display:grid;place-items:center}
      h1{margin:0 0 8px;font-size:21px;font-weight:700;letter-spacing:-.02em}
      p{margin:0 0 18px;font-size:14px;line-height:1.55;color:#5b6579}
      .status{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;margin:0 0 20px;border-radius:9999px;background:#fef2f2;color:#b91c1c;font-size:12.5px;font-weight:600}
      .status.ok{background:#ecfdf5;color:#047857}
      .dot{width:8px;height:8px;border-radius:9999px;background:currentColor}
      button{width:100%;min-height:46px;border:0;border-radius:9999px;background:#5b3fd6;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
      button:disabled{opacity:.65;cursor:default}
    </style>
  </head>
  <body>
    <main class="card" role="alert">
      <div class="brand">
        <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect width="32" height="32" rx="9" fill="#5B3FD6"/>
          <path d="M9.5 16.5l4.2 4.2 8.8-9.2" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>TeamAttend</span>
      </div>
      <div class="icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/>
          <path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/>
          <path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/>
          <path d="m2 2 20 20"/>
        </svg>
      </div>
      <h1>You're currently offline</h1>
      <p>Please check your internet connection. TeamAttend will reconnect automatically.</p>
      <div class="status" id="st"><span class="dot" aria-hidden="true"></span><span id="st-txt">Disconnected</span></div>
      <button type="button" id="retry">Retry</button>
    </main>
    <script>
      (function(){
        var st=document.getElementById('st'),tx=document.getElementById('st-txt'),bt=document.getElementById('retry');
        function setState(ok,msg){st.className=ok?'status ok':'status';tx.textContent=msg;}
        function probe(){
          bt.disabled=true;setState(false,'Checking connection…');
          fetch('/manifest.webmanifest?_='+Date.now(),{method:'HEAD',cache:'no-store'})
            .then(function(r){if(r.ok){setState(true,'Back online');window.location.reload();}else{setState(false,'Disconnected');bt.disabled=false;}})
            .catch(function(){setState(false,'Disconnected');bt.disabled=false;});
        }
        bt.addEventListener('click',probe);
        window.addEventListener('online',probe);
        window.addEventListener('offline',function(){setState(false,'Disconnected');bt.disabled=false;});
      })();
    </script>
  </body>
</html>`;

/**
 * Safari/WebKit strictly rejects any Response with `redirected === true` served
 * from a service worker FetchEvent.respondWith() for navigation requests.
 * Reconstructs a clean non-redirected Response preserving headers and body.
 */
async function ensureNonRedirectedResponse(response: Response): Promise<Response> {
  if (!response.redirected) return response;
  const headers = new Headers(response.headers);
  headers.delete('location');
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status >= 300 && response.status < 400 ? 200 : response.status,
    statusText: response.status >= 300 && response.status < 400 ? 'OK' : response.statusText,
    headers,
  });
}

function buildInlineOfflineResponse(): Response {
  return new Response(INLINE_OFFLINE_HTML, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function matchPrecachedHtml(urls: readonly string[]): Promise<Response | null> {
  for (const url of urls) {
    try {
      const hit = await matchPrecache(url);
      if (hit) {
        return await ensureNonRedirectedResponse(hit);
      }
    } catch {
      // Try next key or fallback cleanly
    }
  }
  return null;
}

const STATIC_ASSET_EXT_RE = /\.(?:m?js|css|png|jpe?g|webp|svg|ico|woff2?)$/i;

function isHtmlMimeMismatch(request: Request | undefined, response: Response | undefined): boolean {
  if (!request || !response) return false;
  try {
    const pathname = new URL(request.url).pathname;
    if (!STATIC_ASSET_EXT_RE.test(pathname)) return false;
  } catch {
    return false;
  }
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

/**
 * Prevents:
 *  1. Redirected responses (e.g. CDN rewriting /index.html -> /) from entering precache.
 *  2. Cloudflare Pages SPA fallback HTML (`200 text/html`) from ever being cached or
 *     executed under a missing hashed `.js` / `.mjs` / `.css` chunk URL.
 */
const stripRedirectsPlugin: WorkboxPlugin = {
  fetchDidSucceed: async ({ request, response }) => {
    if (isHtmlMimeMismatch(request, response)) {
      return new Response('', {
        status: 404,
        statusText: 'Asset not found',
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    return response;
  },
  cacheWillUpdate: async ({ request, response }) => {
    if (!response || response.status !== 200) return null;
    if (isHtmlMimeMismatch(request, response)) return null;
    if (response.redirected) {
      return await ensureNonRedirectedResponse(response);
    }
    return response;
  },
};

addPlugins([stripRedirectsPlugin]);

// Clean up obsolete Workbox precaches safely during activation (never during install).
cleanupOutdatedCaches();

// Safe unified navigation handler:
//   1. Serve cached /index.html app shell immediately (stripped of any redirect flag).
//   2. Fallback to network fetch (redirect: 'follow', stripped of redirect flag).
//   3. Fallback to cached /offline.html (stripped of redirect flag).
//   4. Final inline TeamAttend offline Response so respondWith() can NEVER reject on iOS Safari.
const NAVIGATION_DENYLIST = [
  /^\/auth\/v1\//,
  /^\/rest\/v1\//,
  /^\/functions\/v1\//,
  /^\/storage\/v1\//,
  /^\/realtime\/v1\//,
  /^\/manifest\.webmanifest$/,
  /^\/sw\.js$/,
  /^\/workbox-.*\.js$/,
  /^\/brand\//,
];

const handleNavigation = async ({ request }: { request: Request }): Promise<Response> => {
  try {
    const url = new URL(request.url);
    if (url.pathname === '/offline.html') {
      const cachedOffline = await matchPrecachedHtml(['/offline.html', 'offline.html']);
      if (cachedOffline) return cachedOffline;
      return buildInlineOfflineResponse();
    }

    const cachedShell = await matchPrecachedHtml(['/index.html', 'index.html']);
    if (cachedShell) return cachedShell;

    const networkRes = await fetch(request, { redirect: 'follow' });
    if (networkRes && networkRes.ok) {
      return await ensureNonRedirectedResponse(networkRes);
    }
  } catch {
    // Swallow network/cache errors and fall through to branded offline page.
  }

  const offlineFallback = await matchPrecachedHtml(['/offline.html', 'offline.html']);
  if (offlineFallback) return offlineFallback;

  return buildInlineOfflineResponse();
};

registerRoute(
  new NavigationRoute(handleNavigation, {
    denylist: NAVIGATION_DENYLIST,
  }),
);

// Registered AFTER the NavigationRoute on purpose: Workbox uses the first matching route, and the
// precache route also matches "/" and "/offline.html". If the precache is ever empty, that route would
// reject offline navigations instead of reaching the branded fallback above.
// Precache the essential static app shell (HTML, local JS, CSS, icons, manifest, offline.html).
precacheAndRoute(self.__WB_MANIFEST);

// Guard un-precached /assets/* requests (e.g. an already-open tab from a previous deployment
// requesting a deleted hashed chunk). Turns Cloudflare Pages' SPA `200 text/html` fallback
// into a clean 404 so browsers reject the dynamic import cleanly without MIME/cache poisoning.
registerRoute(
  ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/') && STATIC_ASSET_EXT_RE.test(url.pathname),
  async ({ request }) => {
    const response = await fetch(request);
    if (isHtmlMimeMismatch(request, response)) {
      return new Response('', {
        status: 404,
        statusText: 'Asset not found',
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    return response;
  },
);

// NOTE: Intentionally NO NetworkOnly / fetch route registered for Supabase (*.supabase.co),
// localhost:54321, or other external API origins. Letting them bypass FetchEvent.respondWith()
// prevents iOS Safari from throwing "FetchEvent.respondWith received an error: TypeError: Load failed"
// and guarantees zero caching of sensitive employee API responses.

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (data && data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});
