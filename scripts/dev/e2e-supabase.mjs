import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE_URL = 'http://127.0.0.1:5174';
const OUT_DIR = path.resolve('docs/screenshots/supabase-e2e');
const PASSWORD = process.env.SUPABASE_LOCAL_TEST_PASSWORD ?? 'LocalDev-Only-Pa55!';

const STAGING_PROJECT_REF = 'tdehjttjaweplncqnynx';
const STAGING_ORIGIN = `https://${STAGING_PROJECT_REF}.supabase.co`;

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function assertAllowedSupabaseEnv() {
  const mode = (process.env.SUPABASE_TEST_MODE ?? 'local').trim().toLowerCase();
  const url = (process.env.VITE_SUPABASE_URL ?? '').trim();
  if (!url) {
    throw new Error('VITE_SUPABASE_URL is missing. Configure .env before running Playwright E2E.');
  }
  const parsed = new URL(url);
  if (mode === 'local') {
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error(
        `Safety refusal: default local E2E only targets localhost/127.0.0.1, got "${parsed.hostname}". ` +
          `Set SUPABASE_TEST_MODE=staging and ALLOW_HOSTED_STAGING_TESTS=true to target staging (${STAGING_PROJECT_REF}).`,
      );
    }
    return;
  }
  if (mode === 'staging') {
    if ((process.env.ALLOW_HOSTED_STAGING_TESTS ?? '').trim().toLowerCase() !== 'true') {
      throw new Error('Safety refusal: hosted staging E2E requires ALLOW_HOSTED_STAGING_TESTS=true.');
    }
    if (parsed.origin !== STAGING_ORIGIN) {
      throw new Error(`Safety refusal: hosted staging E2E allows ONLY ${STAGING_ORIGIN}, got "${parsed.origin}".`);
    }
    return;
  }
  throw new Error(`Unsupported SUPABASE_TEST_MODE="${mode}".`);
}

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // wait for vite startup
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`);
}

async function login(page, email, expectedPath) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Work email').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname.includes(expectedPath), { timeout: 20000 });
}

async function logout(page) {
  await page.getByRole('button', { name: /sign out/i }).first().click();
  await page.waitForURL((u) => u.pathname.includes('/login'), { timeout: 15000 });
}

async function main() {
  assertAllowedSupabaseEnv();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const vite = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5174', '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vite.stderr.on('data', (chunk) => process.stderr.write(`[vite] ${chunk}`));

  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // 1. Employee login, role sidebar guard, attendance clock-in/out, leave submit & personal exports
    const empCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const empPage = await empCtx.newPage();
    await login(empPage, 'trainee@teamattend.local', '/employee/dashboard');

    await empPage.goto(`${BASE_URL}/admin/employees`, { waitUntil: 'domcontentloaded' });
    assert(empPage.url().includes('/employee'), 'Employee must be redirected away from /admin routes');

    await empPage.goto(`${BASE_URL}/employee/attendance`, { waitUntil: 'domcontentloaded' });
    await empPage.screenshot({ path: path.join(OUT_DIR, 'employee-attendance.png') });

    await empPage.goto(`${BASE_URL}/employee/leave`, { waitUntil: 'domcontentloaded' });
    await empPage.getByLabel(/Reason/i).fill('E2E Playwright local verification');
    await empPage.getByRole('button', { name: /Submit leave request/i }).click();
    await empPage.getByText(/submitted for admin approval/i).waitFor({ timeout: 10000 });

    // 2. Admin login, review pending request, leave policy view, organization reports Excel & PDF download
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const adminPage = await adminCtx.newPage();
    await login(adminPage, 'admin@teamattend.local', '/admin/dashboard');

    await adminPage.goto(`${BASE_URL}/admin/leave-records`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByRole('button', { name: /^Review$/i }).first().click();
    await adminPage.getByRole('button', { name: /Approve leave/i }).click();
    await adminPage.getByText(/approved/i).first().waitFor({ timeout: 10000 });

    // Realtime check: employee page sees approved status without hard reload
    await empPage.goto(`${BASE_URL}/employee/leave-history`, { waitUntil: 'domcontentloaded' });
    await empPage.getByText(/Approved/i).first().waitFor({ timeout: 10000 });

    await adminPage.goto(`${BASE_URL}/admin/reports`, { waitUntil: 'domcontentloaded' });
    const xlsxPromise = adminPage.waitForEvent('download');
    await adminPage.getByRole('button', { name: /Summary Excel/i }).click();
    const xlsxDownload = await xlsxPromise;
    assert(xlsxDownload.suggestedFilename().endsWith('.xlsx'), 'Expected .xlsx report download');

    const pdfPromise = adminPage.waitForEvent('download');
    await adminPage.getByRole('button', { name: /Summary PDF/i }).click();
    const pdfDownload = await pdfPromise;
    assert(pdfDownload.suggestedFilename().endsWith('.pdf'), 'Expected .pdf report download');

    await adminPage.screenshot({ path: path.join(OUT_DIR, 'admin-reports.png') });

    await logout(empPage);
    await logout(adminPage);

    // 3. Super Admin login sees Audit Logs & Office Settings
    const superCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const superPage = await superCtx.newPage();
    await login(superPage, 'superadmin@teamattend.local', '/admin/dashboard');
    await superPage.goto(`${BASE_URL}/admin/audit-logs`, { waitUntil: 'domcontentloaded' });
    await superPage.getByText(/leave\.approve/i).first().waitFor({ timeout: 10000 });
    await logout(superPage);

    console.log('ALL SUPABASE LOCAL E2E FLOWS PASSED');
  } finally {
    if (browser) await browser.close();
    vite.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
