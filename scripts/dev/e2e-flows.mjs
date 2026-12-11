import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE_URL = 'http://127.0.0.1:5174';
const OUT_DIR = path.resolve('docs/screenshots');
const PASSWORD = process.env.SEED_PASSWORD ?? 'Emulator-Only-Pa55!';

function istTodayKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // wait for Vite startup
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for Vite emulator server at ${url}`);
}

async function login(page, email, expectedUrlPart) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Work email').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname.includes(expectedUrlPart), { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('.skeleton').length === 0, { timeout: 10000 }).catch(
    () => {},
  );
  await page.waitForTimeout(500);
}

async function runFlow(name, results, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, error: err instanceof Error ? err.message : String(err) });
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('Seeding local emulators via seed-emulator.mjs...');
  const seed = spawnSync(process.execPath, [path.resolve('scripts/dev/seed-emulator.mjs')], { stdio: 'inherit' });
  if (seed.status !== 0) {
    throw new Error(`npm run dev:seed failed with code ${seed.status}`);
  }

  console.log('Starting Vite emulator server on 127.0.0.1:5174...');
  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const vite = spawn(process.execPath, [viteBin, '--mode', 'emulator', '--host', '127.0.0.1', '--port', '5174', '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vite.stderr.on('data', (chunk) => process.stderr.write(`[vite] ${chunk}`));

  const results = [];
  const runtimeErrors = [];
  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // =========================================================================
    // Flow Group A: Employee (Arun, Trainee) — clock in/out, record leave, balance, overlap
    // =========================================================================
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => runtimeErrors.push(`employee pageerror: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && runtimeErrors.push(`employee console.error: ${m.text()}`));

      await login(page, 'arun@example.test', '/employee/dashboard');

      // 1. Trainee clock in then clock out
      await runFlow('trainee clock in then clock out', results, async () => {
        const clockInBtn = page.locator('.hero-banner').getByRole('button', { name: /clock in/i });
        await clockInBtn.waitFor({ state: 'visible', timeout: 10000 });
        await clockInBtn.click();

        const clockOutBtn = page.locator('.hero-banner').getByRole('button', { name: /clock out/i });
        await clockOutBtn.waitFor({ state: 'visible', timeout: 12000 });
        const inCaption = (await page.locator('.hero-caption').innerText()).trim();
        assert(/CLOCKED IN AT/i.test(inCaption), `Expected CLOCKED IN AT, got "${inCaption}"`);

        await clockOutBtn.click();
        const doneBtn = page.locator('.hero-banner').getByRole('button', { name: /day complete/i });
        await doneBtn.waitFor({ state: 'visible', timeout: 12000 });
        const outCaption = (await page.locator('.hero-caption').innerText()).trim();
        assert(/CLOCKED OUT AT/i.test(outCaption), `Expected CLOCKED OUT AT, got "${outCaption}"`);

        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-trainee-clock-in-out.png'), fullPage: true });
        return `${inCaption} -> ${outCaption}`;
      });

      // 2. Record leave and see the balance change
      await runFlow('record leave and see the balance change', results, async () => {
        const balanceLoc = page.locator('.desktop-kpis .metric').filter({ hasText: 'Leave balance' }).locator('.metric-value');
        await balanceLoc.waitFor({ state: 'visible', timeout: 10000 });
        await page.waitForFunction(
          () => {
            const el = Array.from(document.querySelectorAll('.desktop-kpis .metric')).find((m) =>
              m.textContent?.includes('Leave balance'),
            );
            const v = el?.querySelector('.metric-value')?.textContent?.trim();
            return v && v !== '—';
          },
          { timeout: 12000 },
        );
        const beforeText = (await balanceLoc.innerText()).trim();
        const beforeVal = Number(beforeText);
        assert(Number.isFinite(beforeVal), `Expected numeric balance before leave, got "${beforeText}"`);

        await page.goto(`${BASE_URL}/employee/leave`, { waitUntil: 'domcontentloaded' });
        await page.getByLabel('Leave type').selectOption('Full Day');
        await page.getByLabel('Start date').fill('2026-12-14');
        await page.getByLabel('Reason').fill('Doctor appointment');
        const preview = (await page.locator('.leave-footnote[aria-live]').innerText()).trim();
        assert(/1 day of leave/i.test(preview), `Unexpected preview text: "${preview}"`);

        await page.getByRole('button', { name: /record leave/i }).click();
        await page.locator('.success-alert').waitFor({ state: 'visible', timeout: 12000 });

        await page.goto(`${BASE_URL}/employee/dashboard`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(
          (prev) => {
            const el = Array.from(document.querySelectorAll('.desktop-kpis .metric')).find((m) =>
              m.textContent?.includes('Leave balance'),
            );
            const v = el?.querySelector('.metric-value')?.textContent?.trim();
            return v && v !== '—' && Number(v) !== prev;
          },
          beforeVal,
          { timeout: 15000 },
        );
        const afterText = (await balanceLoc.innerText()).trim();
        const afterVal = Number(afterText);
        assert(afterVal === beforeVal - 1, `Expected balance ${beforeVal - 1}, got ${afterVal}`);

        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-leave-balance-change.png'), fullPage: true });
        return `balance ${beforeVal} -> ${afterVal}`;
      });

      // 3. Duplicate or overlapping leave is refused with a readable message
      await runFlow('duplicate or overlapping leave is refused with a readable message', results, async () => {
        await page.goto(`${BASE_URL}/employee/leave`, { waitUntil: 'domcontentloaded' });
        await page.getByLabel('Leave type').selectOption('Multiple Days');
        await page.getByLabel('Start date').fill('2026-12-12');
        await page.getByLabel('End date').fill('2026-12-15');
        await page.getByLabel('Reason').fill('Overlapping test');
        await page.getByRole('button', { name: /record leave/i }).click();

        const alert = page.locator('.leave-form .error-alert[role="alert"]');
        await alert.waitFor({ state: 'visible', timeout: 12000 });
        const msg = (await alert.innerText()).trim();
        assert(/already recorded/i.test(msg), `Expected readable overlap refusal, got "${msg}"`);

        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-overlapping-leave-refused.png'), fullPage: true });
        return msg;
      });

      await ctx.close();
    }

    // =========================================================================
    // Flow Group B: Admin — drawer focus trap & Esc, create employee (TA-0001), cancel leave, add holiday
    // =========================================================================
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => runtimeErrors.push(`admin pageerror: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && runtimeErrors.push(`admin console.error: ${m.text()}`));

      await login(page, 'admin@example.test', '/admin/dashboard');

      // 4. Drawer opens, traps focus, and closes on Esc
      await runFlow('drawer opens, traps focus, and closes on Esc', results, async () => {
        await page.goto(`${BASE_URL}/admin/employees`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: /add employee/i }).click();

        const drawer = page.locator('dialog[open].drawer');
        await drawer.waitFor({ state: 'visible', timeout: 8000 });

        const initialInside = await page.evaluate(() => {
          const d = document.querySelector('dialog[open].drawer');
          return Boolean(d && d.contains(document.activeElement));
        });
        assert(initialInside, 'Expected initial focus inside open drawer');

        for (let i = 0; i < 14; i += 1) {
          await page.keyboard.press('Tab');
          const stillInside = await page.evaluate(() => {
            const d = document.querySelector('dialog[open].drawer');
            return Boolean(d && d.contains(document.activeElement));
          });
          assert(stillInside, `Focus escaped drawer on Tab #${i + 1}`);
        }
        for (let i = 0; i < 4; i += 1) {
          await page.keyboard.press('Shift+Tab');
          const stillInside = await page.evaluate(() => {
            const d = document.querySelector('dialog[open].drawer');
            return Boolean(d && d.contains(document.activeElement));
          });
          assert(stillInside, `Focus escaped drawer on Shift+Tab #${i + 1}`);
        }

        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'detached', timeout: 5000 });
        assert((await page.locator('dialog[open]').count()) === 0, 'Drawer did not close on Escape');
        return 'focus stayed inside drawer over Tab/Shift+Tab and closed on Esc';
      });

      // 5. Admin creates an employee (blank ID gives TA-000n)
      await runFlow('admin creates an employee (blank ID gives TA-000n)', results, async () => {
        await page.getByRole('button', { name: /add employee/i }).click();
        const drawer = page.locator('dialog[open].drawer');
        await drawer.waitFor({ state: 'visible', timeout: 8000 });

        await drawer.getByLabel('Full name').fill('Kavya Engineer');
        await drawer.getByLabel('Work email').fill('kavya.e2e@example.test');
        await drawer.getByLabel('Joining date').fill('2026-12-01');
        await drawer.getByLabel('Employment type').selectOption('Trainee');
        await drawer.getByRole('button', { name: /create employee/i }).click();

        await drawer.waitFor({ state: 'detached', timeout: 20000 });
        const row = page.locator('tbody tr').filter({ hasText: 'Kavya Engineer' }).first();
        await row.waitFor({ state: 'visible', timeout: 12000 });
        const rowText = (await row.innerText()).replace(/\s+/g, ' ');
        assert(/TA-0001/.test(rowText), `Expected auto-generated TA-0001 in row, got "${rowText}"`);

        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-admin-created-employee.png'), fullPage: true });
        return rowText;
      });

      // 6. Admin cancels leave with a reason
      await runFlow('admin cancels leave with a reason', results, async () => {
        await page.goto(`${BASE_URL}/admin/employees/arun`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('tab', { name: /leave/i }).click();

        const row = page.locator('tbody tr').filter({ hasText: 'Doctor appointment' }).first();
        await row.waitFor({ state: 'visible', timeout: 12000 });
        await row.getByRole('button', { name: /^cancel$/i }).click();

        const modal = page.locator('dialog[open]');
        await modal.waitFor({ state: 'visible', timeout: 8000 });
        await modal.locator('textarea').fill('Plans changed; employee worked on Dec 14');
        await modal.getByRole('button', { name: /cancel leave/i }).click();

        await modal.waitFor({ state: 'detached', timeout: 15000 });
        await page.waitForFunction(
          () => {
            const tr = Array.from(document.querySelectorAll('tbody tr')).find((r) =>
              r.textContent?.includes('Doctor appointment'),
            );
            return Boolean(tr && /cancelled/i.test(tr.textContent ?? ''));
          },
          { timeout: 12000 },
        );
        const updatedText = (await row.innerText()).replace(/\s+/g, ' ');
        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-admin-cancel-leave.png'), fullPage: true });
        return updatedText;
      });

      // Prepare holiday on today's IST date for Flow 7
      const todayKey = istTodayKey();
      await page.goto(`${BASE_URL}/admin/holidays`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /add holiday/i }).click();
      const holDialog = page.locator('dialog[open]');
      await holDialog.waitFor({ state: 'visible', timeout: 8000 });
      await holDialog.getByLabel('Date').fill(todayKey);
      await holDialog.getByLabel('Name').fill('Annual Offsite');
      await holDialog.getByRole('button', { name: /^add holiday$/i }).click();
      await holDialog.waitFor({ state: 'detached', timeout: 12000 });
      await page.locator('tbody tr').filter({ hasText: 'Annual Offsite' }).first().waitFor({ state: 'visible', timeout: 10000 });

      await ctx.close();
    }

    // =========================================================================
    // Flow Group C: Employee (Priya) — clock-in blocked on holiday
    // =========================================================================
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => runtimeErrors.push(`holiday pageerror: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && runtimeErrors.push(`holiday console.error: ${m.text()}`));

      await login(page, 'priya@example.test', '/employee/dashboard');

      // 7. Clock-in blocked on a holiday
      await runFlow('clock-in blocked on a holiday', results, async () => {
        const hero = page.locator('.hero-banner');
        await hero.getByText(/Annual Offsite: no clock-in today/i).first().waitFor({ state: 'visible', timeout: 12000 });
        const holidayBtn = hero.getByRole('button', { name: /^holiday$/i });
        await holidayBtn.waitFor({ state: 'visible', timeout: 8000 });
        assert(await holidayBtn.isDisabled(), 'Expected Clock-in button to be disabled on an office holiday');
        await page.waitForFunction(() => document.querySelectorAll('.skeleton').length === 0, { timeout: 10000 }).catch(
          () => {},
        );
        await page.waitForTimeout(300);

        await page.screenshot({ path: path.join(OUT_DIR, 'e2e-holiday-clockin-blocked.png'), fullPage: true });
        return 'Clock-in button disabled with Annual Offsite: no clock-in today.';
      });

      await ctx.close();
    }
  } finally {
    if (browser) await browser.close();
    if (process.platform === 'win32' && vite.pid) {
      spawnSync('taskkill', ['/pid', String(vite.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      vite.kill();
    }
  }

  if (runtimeErrors.length > 0) {
    throw new Error(`Console/page errors during E2E flows:\n - ${runtimeErrors.join('\n - ')}`);
  }

  console.log(`\nAll ${results.length} Playwright E2E flows passed cleanly!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
