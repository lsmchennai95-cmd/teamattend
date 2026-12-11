import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE_URL = 'http://127.0.0.1:5173';
const OUT_DIR = path.resolve('docs/screenshots');
const PASSWORD = process.env.SEED_PASSWORD ?? 'Emulator-Only-Pa55!';

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, save: true },
  { name: '768', width: 768, height: 1024, save: true },
  { name: '1024', width: 1024, height: 768, save: false },
  { name: '1440', width: 1440, height: 900, save: true },
];

const EMPLOYEE_ROUTES = [
  { slug: 'employee-dashboard', path: '/employee/dashboard' },
  { slug: 'employee-attendance', path: '/employee/attendance' },
  { slug: 'employee-leave', path: '/employee/leave' },
  { slug: 'employee-leave-history', path: '/employee/leave-history' },
  { slug: 'employee-summary', path: '/employee/summary' },
  { slug: 'employee-calendar', path: '/employee/calendar' },
];

const ADMIN_ROUTES = [
  { slug: 'admin-dashboard', path: '/admin/dashboard' },
  { slug: 'admin-employees', path: '/admin/employees' },
  { slug: 'admin-attendance', path: '/admin/attendance' },
  { slug: 'admin-leave-records', path: '/admin/leave-records' },
  { slug: 'admin-reports', path: '/admin/reports' },
  { slug: 'admin-leave-policies', path: '/admin/leave-policies' },
  { slug: 'admin-month-close', path: '/admin/month-close' },
  { slug: 'admin-holidays', path: '/admin/holidays' },
  { slug: 'admin-office-settings', path: '/admin/office-settings' },
];

const ROLE_SUITES = [
  { role: 'trainee', email: 'arun@example.test', home: '/employee/dashboard', routes: EMPLOYEE_ROUTES },
  { role: 'permanent', email: 'priya@example.test', home: '/employee/dashboard', routes: EMPLOYEE_ROUTES },
  { role: 'admin', email: 'admin@example.test', home: '/admin/dashboard', routes: ADMIN_ROUTES },
  {
    role: 'super-admin',
    email: 'super@example.test',
    home: '/admin/dashboard',
    routes: [...ADMIN_ROUTES, { slug: 'admin-audit-logs', path: '/admin/audit-logs' }],
  },
];

const AUTH_ROUTES = [
  { slug: 'login', path: '/login' },
  { slug: 'forgot-password', path: '/forgot-password' },
  { slug: 'register', path: '/register' },
];

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // ignore until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for dev server at ${url}`);
}

function attachListeners(page, label, errors) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`[${label}] console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`[${label}] pageerror: ${err.message}`);
  });
}

async function checkPage(page, role, route, viewport, errors) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(`${BASE_URL}${route.path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.page, .auth-card', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('.skeleton').length === 0, { timeout: 10000 }).catch(() => {});
  // Allow Firestore live listeners and lazy charts to settle
  await page.waitForTimeout(500);

  const metrics = await page.evaluate(() => {
    const text = document.body.innerText || '';
    const scrollW = document.documentElement.scrollWidth;
    const innerW = window.innerWidth;
    const inlineErrors = Array.from(document.querySelectorAll('.inline-error, .error-alert')).map((el) =>
      (el.textContent || '').trim(),
    );
    return {
      scrollW,
      innerW,
      inlineErrors,
      hasPermissionDenied:
        /permission[- ]denied|you do not have permission/i.test(text),
      stuckLoading: /loading your balance/i.test(text),
    };
  });

  if (metrics.hasPermissionDenied) {
    errors.push(`[${role} ${route.path} @${viewport.name}] Page showed permission-denied text`);
  }
  if (metrics.stuckLoading) {
    errors.push(`[${role} ${route.path} @${viewport.name}] Stuck on "Loading your balance..."`);
  }
  if (metrics.inlineErrors.length > 0) {
    errors.push(
      `[${role} ${route.path} @${viewport.name}] Widget error shown: ${metrics.inlineErrors.join(' | ')}`,
    );
  }
  if (metrics.scrollW > metrics.innerW) {
    errors.push(
      `[${role} ${route.path} @${viewport.name}] Horizontal overflow: scrollWidth=${metrics.scrollW} > innerWidth=${metrics.innerW}`,
    );
  }

  if (viewport.save) {
    const outFile = path.join(OUT_DIR, `${role}-${route.slug}-${viewport.name}.png`);
    await page.screenshot({ path: outFile, fullPage: true });
  }
}

async function signIn(page, email, expectedPath) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Work email').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === expectedPath, { timeout: 20000 });
  await page.waitForSelector('h1', { timeout: 15000 });
  await page.waitForTimeout(800);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('Seeding local emulators via seed-emulator.mjs...');
  const seed = spawnSync(process.execPath, [path.resolve('scripts/dev/seed-emulator.mjs')], { stdio: 'inherit' });
  if (seed.status !== 0) {
    throw new Error(`npm run dev:seed failed with code ${seed.status}`);
  }

  console.log('Starting Vite emulator dev server on 127.0.0.1:5173...');
  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const vite = spawn(process.execPath, [viteBin, '--mode', 'emulator', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vite.stderr.on('data', (chunk) => process.stderr.write(`[vite] ${chunk}`));

  const errors = [];
  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // Auth routes
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      attachListeners(page, 'auth', errors);
      for (const route of AUTH_ROUTES) {
        for (const vp of VIEWPORTS) {
          await checkPage(page, 'auth', route, vp, errors);
        }
      }
      await ctx.close();
    }

    // Authenticated roles
    for (const suite of ROLE_SUITES) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      attachListeners(page, suite.role, errors);
      await signIn(page, suite.email, suite.home);
      for (const route of suite.routes) {
        for (const vp of VIEWPORTS) {
          await checkPage(page, suite.role, route, vp, errors);
        }
      }
      await ctx.close();
      console.log(`Verified ${suite.role} (${suite.routes.length} pages x ${VIEWPORTS.length} viewports)`);
    }
  } finally {
    if (browser) await browser.close();
    if (process.platform === 'win32' && vite.pid) {
      spawnSync('taskkill', ['/pid', String(vite.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      vite.kill();
    }
  }

  if (errors.length > 0) {
    console.error(`\nPlaywright verification failed with ${errors.length} error(s):`);
    for (const err of errors) console.error(' -', err);
    process.exit(1);
  }

  const files = fs.readdirSync(OUT_DIR);
  console.log(`\nPlaywright verification passed cleanly! Saved ${files.length} screenshots to ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
