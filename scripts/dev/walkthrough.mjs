// Role-by-role browser walkthrough of the app running against the LOCAL emulators, in the installed Chrome.
//
//   1. npx firebase emulators:start --only auth,firestore --project demo-teamattend
//   2. npm run emulators:seed
//   3. npm run dev:emulator          (http://localhost:5173)
//   4. npm run walkthrough           (screenshots + results in walkthrough-output/, git-ignored)
//
// Every step is recorded as ok / failed with the text it found, so the report can separate what was
// seen on screen from what was only tested in code. Uses playwright-core with channel "chrome": no browser
// is downloaded.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.WALKTHROUGH_URL ?? 'http://localhost:5173';
const OUT = 'walkthrough-output';
const PASSWORD = 'Emulator-Only-Pa55!';
mkdirSync(OUT, { recursive: true });

const results = [];
let shot = 0;

async function step(page, name, fn) {
  const entry = { step: name, ok: false };
  try {
    entry.seen = (await fn()) ?? null;
    entry.ok = true;
  } catch (e) {
    entry.error = String(e?.message ?? e).split('\n')[0];
  }
  shot += 1;
  const file = `${String(shot).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: true }).catch(() => undefined);
  entry.screenshot = file;
  results.push(entry);
  console.log(`${entry.ok ? 'ok  ' : 'FAIL'} ${name}${entry.error ? ` — ${entry.error}` : ''}`);
}

const heading = async (page) => (await page.locator('h1').first().textContent({ timeout: 8000 }))?.trim();
const alerts = async (page) =>
  (await page.locator('[role="alert"], .alert, .toast').allTextContents()).map((t) => t.trim()).filter(Boolean);
const dialog = (page) => page.locator('dialog[open]');

async function login(page, email) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Work email').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL(/\/(employee|admin)\//, { timeout: 15000 });
  return page.url().replace(BASE, '');
}

async function logout(context) {
  await context.clearCookies();
  for (const p of context.pages()) await p.close();
}

async function visit(page, path, waitText) {
  await page.goto(`${BASE}${path}`);
  if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 10000 });
  else await page.locator('h1').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
  return { url: page.url().replace(BASE, ''), h1: await heading(page).catch(() => null) };
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const consoleErrors = [];
  const newPage = async (viewport = { width: 1366, height: 900 }) => {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => consoleErrors.push(`${page.url()} pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`${page.url()} console: ${m.text()}`));
    return { context, page };
  };

  // ------------------------------------------------------------------ Employee (Priya, Permanent)
  {
    const { context, page } = await newPage();
    await step(page, 'employee login', () => login(page, 'priya@example.test'));
    await step(page, 'employee dashboard', async () => {
      await page.getByText('Leave balance', { exact: false }).first().waitFor({ timeout: 10000 });
      return { h1: await heading(page), balanceCard: (await page.locator('.card').filter({ hasText: /balance/i }).first().innerText()).slice(0, 400) };
    });
    await step(page, 'employee clock in', async () => {
      const btn = page.getByRole('button', { name: /^clock in$/i });
      await btn.click();
      await page.getByRole('button', { name: /clock out/i }).waitFor({ timeout: 10000 });
      return { after: 'Clock out button shown', alerts: await alerts(page) };
    });
    await step(page, 'employee record leave (3 days)', async () => {
      await visit(page, '/employee/leave', 'Leave details');
      await page.getByLabel('Leave type').selectOption('Multiple Days');
      await page.getByLabel('Start date').fill('2026-12-14');
      await page.getByLabel('End date').fill('2026-12-16');
      await page.getByLabel('Reason').fill('Family wedding');
      const preview = await page.locator('.leave-footnote[aria-live]').innerText();
      await page.getByRole('button', { name: /record leave/i }).click();
      await page.waitForTimeout(2500);
      return { preview, alerts: await alerts(page) };
    });
    await step(page, 'employee leave over the length limit', async () => {
      await page.getByLabel('Leave type').selectOption('Multiple Days');
      await page.getByLabel('Start date').fill('2027-01-01');
      await page.getByLabel('End date').fill('2027-02-05');
      await page.waitForTimeout(400);
      const preview = await page.locator('.leave-footnote[aria-live]').innerText();
      const disabled = await page.getByRole('button', { name: /record leave/i }).isDisabled();
      return { preview, submitDisabled: disabled };
    });
    await step(page, 'employee overlapping leave refused', async () => {
      await page.getByLabel('Leave type').selectOption('Full Day');
      await page.getByLabel('Start date').fill('2026-12-15');
      await page.getByLabel('Reason').fill('Overlap check');
      await page.getByRole('button', { name: /record leave/i }).click();
      await page.waitForTimeout(2000);
      return { alerts: await alerts(page) };
    });
    await step(page, 'employee leave history', () => visit(page, '/employee/leave-history', 'Family wedding'));
    await step(page, 'employee attendance', () => visit(page, '/employee/attendance'));
    await step(page, 'employee summary', () => visit(page, '/employee/summary'));
    await step(page, 'employee calendar', () => visit(page, '/employee/calendar'));
    await step(page, 'employee blocked from admin area', async () => {
      await page.goto(`${BASE}/admin/employees`);
      await page.waitForTimeout(1500);
      return { url: page.url().replace(BASE, ''), h1: await heading(page).catch(() => null) };
    });
    await logout(context);
  }
  {
    const { context, page } = await newPage({ width: 390, height: 844 });
    await step(page, 'employee dashboard mobile 390px', async () => {
      await login(page, 'arun@example.test');
      await page.waitForTimeout(1500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      return { h1: await heading(page), horizontalOverflow: overflow };
    });
    await logout(context);
  }
  {
    const { context, page } = await newPage();
    await step(page, 'inactive employee login', async () => {
      await page.goto(`${BASE}/login`);
      await page.getByLabel('Work email').fill('meera@example.test');
      await page.locator('input[type="password"]').fill(PASSWORD);
      await page.getByRole('button', { name: /sign in/i }).click();
      await page.waitForTimeout(3000);
      return { url: page.url().replace(BASE, ''), alerts: await alerts(page), text: (await page.locator('main, body').first().innerText()).slice(0, 300) };
    });
    await logout(context);
  }

  // ------------------------------------------------------------------ Admin (no extra perms)
  {
    const { context, page } = await newPage();
    await step(page, 'admin login', () => login(page, 'admin@example.test'));
    await step(page, 'admin dashboard', () => visit(page, '/admin/dashboard'));
    await step(page, 'admin employees list', async () => {
      const r = await visit(page, '/admin/employees', 'Priya Permanent');
      return { ...r, rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 120)) };
    });
    await step(page, 'admin filter employees inactive', async () => {
      const selects = page.locator('.filters select, select');
      const n = await selects.count();
      for (let i = 0; i < n; i += 1) {
        const opts = await selects.nth(i).locator('option').allTextContents();
        if (opts.some((o) => /inactive/i.test(o))) await selects.nth(i).selectOption({ label: opts.find((o) => /inactive/i.test(o)) });
      }
      await page.waitForTimeout(500);
      return { rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 120)) };
    });
    await step(page, 'admin employee profile', async () => {
      const r = await visit(page, '/admin/employees/priya', 'Leave balance');
      await page.waitForTimeout(1500);
      return { ...r, balance: (await page.locator('.card').filter({ hasText: 'Leave balance' }).first().innerText()).slice(0, 500) };
    });
    await step(page, 'admin profile attendance correction', async () => {
      await page.getByRole('tab', { name: /attendance/i }).click();
      await page.getByRole('button', { name: /^correct$/i }).first().click();
      const d = dialog(page);
      await d.getByLabel('Clock in').fill('09:45');
      await d.getByLabel(/reason/i).fill('Biometric device was offline');
      await d.getByRole('button', { name: /save correction/i }).click();
      await d.waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
      await page.waitForTimeout(1000);
      return { dialogStillOpen: await d.count(), alerts: await alerts(page) };
    });
    await step(page, 'admin profile leave tab', async () => {
      await page.getByRole('tab', { name: /leave/i }).click();
      await page.waitForTimeout(1000);
      return { rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 140)) };
    });
    await step(page, 'admin cancel employee leave', async () => {
      const row = page.locator('tbody tr').filter({ hasText: 'Family wedding' }).first();
      await row.getByRole('button', { name: /^cancel$/i }).click();
      const d = dialog(page);
      await d.locator('textarea').fill('Wedding postponed, employee will work');
      await d.getByRole('button', { name: /cancel leave/i }).click();
      await d.waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      return { alerts: await alerts(page), row: (await page.locator('tbody tr').filter({ hasText: 'Family wedding' }).first().innerText()).replace(/\s+/g, ' ') };
    });
    await step(page, 'admin adjust balance', async () => {
      await page.getByRole('button', { name: /adjust balance/i }).click();
      const d = dialog(page);
      await d.getByLabel(/days/i).fill('0.5');
      await d.locator('textarea, input[type="text"]').last().fill('Worked on the foundation day holiday');
      await d.getByRole('button', { name: /save adjustment/i }).click();
      await d.waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      return { alerts: await alerts(page), balance: (await page.locator('.card').filter({ hasText: 'Leave balance' }).first().innerText()).slice(0, 500) };
    });
    await step(page, 'admin profile monthly summaries tab (before close)', async () => {
      await page.getByRole('tab', { name: /summar/i }).click();
      await page.waitForTimeout(800);
      return { text: (await page.locator('.tabs').innerText()).slice(0, 400) };
    });
    await step(page, 'admin attendance page', () => visit(page, '/admin/attendance'));
    await step(page, 'admin leave records page', () => visit(page, '/admin/leave-records'));
    await step(page, 'admin policies (no policies perm)', async () => {
      const r = await visit(page, '/admin/leave-policies', 'Permanent');
      return { ...r, editButtons: await page.getByRole('button', { name: /^edit$/i }).count(), notes: (await page.locator('.data-note').allInnerTexts()).slice(0, 3) };
    });
    await step(page, 'admin month close preview', async () => {
      await visit(page, '/admin/month-close', 'Next to close');
      await page.getByRole('button', { name: /preview 2026-11/i }).click();
      await page.getByText('Preview of 2026-11').waitFor({ timeout: 15000 });
      return { rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')) };
    });
    await step(page, 'admin month close commit', async () => {
      await page.getByRole('button', { name: /^close 2026-11$/i }).first().click();
      await dialog(page).getByRole('button', { name: /^close 2026-11$/i }).click();
      await page.waitForTimeout(4000);
      return { alerts: await alerts(page), kv: (await page.locator('dl').first().innerText()).replace(/\s+/g, ' ') };
    });
    await step(page, 'admin profile summaries after close', async () => {
      await visit(page, '/admin/employees/priya', 'Leave balance');
      await page.getByRole('tab', { name: /summar/i }).click();
      await page.waitForTimeout(1500);
      return { rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')) };
    });
    await step(page, 'admin holidays', () => visit(page, '/admin/holidays', 'Christmas'));
    await step(page, 'admin office settings (read-only)', async () => {
      const r = await visit(page, '/admin/office-settings');
      return { ...r, editButton: await page.getByRole('button', { name: /edit/i }).count() };
    });
    await step(page, 'admin blocked from audit logs', async () => {
      await page.goto(`${BASE}/admin/audit-logs`);
      await page.waitForTimeout(1500);
      return { url: page.url().replace(BASE, ''), h1: await heading(page).catch(() => null), navHasAudit: await page.getByRole('link', { name: 'Audit Logs' }).count() };
    });
    await logout(context);
  }

  // ------------------------------------------------------------------ Super Admin
  {
    const { context, page } = await newPage();
    await step(page, 'super admin login', () => login(page, 'super@example.test'));
    await step(page, 'super admin policies (can edit)', async () => {
      const r = await visit(page, '/admin/leave-policies', 'Permanent');
      return { ...r, editButtons: await page.getByRole('button', { name: /^edit$/i }).count() };
    });
    await step(page, 'super admin policy edit confirm step', async () => {
      await page.getByRole('button', { name: /^edit$/i }).first().click();
      const d = dialog(page);
      await d.waitFor({ timeout: 5000 });
      const credit = d.getByLabel(/monthly/i);
      await credit.fill('2');
      const eff = d.getByLabel(/effective/i).first();
      await eff.fill((await eff.getAttribute('type')) === 'month' ? '2027-01' : '2027-01-01');
      await d.getByRole('button', { name: /review|next|continue/i }).first().click();
      await page.waitForTimeout(600);
      const text = (await d.innerText()).replace(/\s+/g, ' ');
      await d.getByRole('button', { name: /save|confirm|publish/i }).last().click();
      await page.waitForTimeout(2000);
      return { confirmText: text.slice(0, 700), alerts: await alerts(page) };
    });
    await step(page, 'super admin policy history', async () => {
      await page.getByRole('button', { name: /history/i }).first().click();
      await page.waitForTimeout(800);
      const text = (await dialog(page).innerText()).replace(/\s+/g, ' ').slice(0, 600);
      await page.keyboard.press('Escape');
      return { text };
    });
    await step(page, 'super admin office settings editor', async () => {
      await visit(page, '/admin/office-settings');
      await page.getByRole('button', { name: /edit/i }).first().click();
      await page.waitForTimeout(800);
      return { inputs: await page.locator('input').count() };
    });
    await step(page, 'super admin audit logs', async () => {
      const r = await visit(page, '/admin/audit-logs');
      await page.waitForTimeout(1500);
      return { ...r, rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 160)) };
    });
    await step(page, 'super admin audit filter by action', async () => {
      const sel = page.getByLabel('Action');
      const opts = await sel.locator('option').allTextContents();
      const pick = opts.find((o) => /leave\.cancel/.test(o)) ?? opts[1];
      await sel.selectOption({ label: pick });
      await page.waitForTimeout(1500);
      return { picked: pick, rows: (await page.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 160)) };
    });
    await step(page, 'super admin audit details', async () => {
      await page.getByRole('button', { name: /details/i }).first().click();
      await page.waitForTimeout(500);
      const text = (await dialog(page).innerText()).slice(0, 600);
      await page.keyboard.press('Escape');
      return { text };
    });
    await step(page, 'super admin month close (nothing to close)', async () => {
      await visit(page, '/admin/month-close', 'Next to close');
      return { kv: (await page.locator('dl').first().innerText()).replace(/\s+/g, ' ') };
    });
    await logout(context);
  }

  await browser.close();
  writeFileSync(`${OUT}/results.json`, JSON.stringify({ base: BASE, results, consoleErrors }, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} steps ok; ${consoleErrors.length} console errors. See ${OUT}/results.json`);
}

run().catch((e) => {
  console.error(e);
  writeFileSync(`${OUT}/results.json`, JSON.stringify({ fatal: String(e), results }, null, 2));
  process.exit(1);
});
