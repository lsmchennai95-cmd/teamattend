import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getHomeTheme, resolveHomeTheme } from '@/features/dashboard/employee/utils/homeTheme';
import { evaluateAutoCheckout } from '@/lib/autoCheckout';
import { DEFAULT_OFFICE_CONFIG, normalizeOfficeSettings, validateOfficeConfig } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';

describe('Home seasonal & festival theme resolver', () => {
  it('returns christmas for the entire month of December (1 Dec – 31 Dec IST)', () => {
    for (const dateKey of ['2026-12-01', '2026-12-17', '2026-12-25', '2026-12-31']) {
      const res = getHomeTheme(dateKey, []);
      expect(res.theme).toBe('christmas');
      expect(res.festivalChip).toBe('Merry Christmas');
    }
  });

  it('gives christmas priority throughout December even with other holidays configured', () => {
    const res = getHomeTheme('2026-12-17', [
      { date: '2026-12-18', name: 'Diwali Special', theme: 'diwali', active: true },
    ]);
    expect(res.theme).toBe('christmas');
    expect(res.festivalChip).toBe('Merry Christmas');
  });

  it('falls back to winter on 1 January after December ends', () => {
    const res = getHomeTheme('2027-01-01', []);
    expect(res.theme).toBe('winter');
    expect(res.festivalChip).toBeNull();
  });

  it('activates Diwali theme 3 days before through the Diwali holiday date', () => {
    const holidays = [{ date: '2026-11-08', name: 'Diwali', theme: 'diwali' as const, active: true }];
    expect(getHomeTheme('2026-11-04', holidays).theme).toBe('winter');
    expect(getHomeTheme('2026-11-05', holidays)).toMatchObject({
      theme: 'diwali',
      festivalChip: 'Happy Diwali',
    });
    expect(getHomeTheme('2026-11-08', holidays)).toMatchObject({
      theme: 'diwali',
      festivalChip: 'Happy Diwali',
    });
    expect(getHomeTheme('2026-11-09', holidays).theme).toBe('winter');
  });

  it('matches all India seasons accurately without overlapping gaps', () => {
    expect(getHomeTheme('2026-01-01').theme).toBe('winter');
    expect(getHomeTheme('2026-02-14').theme).toBe('winter');
    expect(getHomeTheme('2026-02-15').theme).toBe('spring');
    expect(getHomeTheme('2026-03-31').theme).toBe('spring');
    expect(getHomeTheme('2026-04-01').theme).toBe('summer');
    expect(getHomeTheme('2026-06-14').theme).toBe('summer');
    expect(getHomeTheme('2026-06-15').theme).toBe('monsoon');
    expect(getHomeTheme('2026-09-30').theme).toBe('monsoon');
    expect(getHomeTheme('2026-10-15').theme).toBe('winter');
    expect(getHomeTheme('2026-11-30').theme).toBe('winter');
  });

  it('applies ?theme= preview override only when allowPreview is true and ignores invalid values', () => {
    expect(
      resolveHomeTheme('2026-05-10', [], { previewParam: 'christmas', allowPreview: true }).theme,
    ).toBe('christmas');
    expect(
      resolveHomeTheme('2026-12-17', [], { previewParam: 'winter', allowPreview: true }).theme,
    ).toBe('winter');
    expect(
      resolveHomeTheme('2026-05-10', [], { previewParam: 'christmas', allowPreview: false }).theme,
    ).toBe('summer');
    expect(
      resolveHomeTheme('2026-05-10', [], { previewParam: 'unknown', allowPreview: true }).theme,
    ).toBe('summer');

    const homeSource = readFileSync(
      path.resolve('src/features/dashboard/employee/EmployeeHomeMobile.tsx'),
      'utf8',
    );
    expect(homeSource).toContain('import.meta.env.DEV || claims.isSuperAdmin');
    expect(homeSource).toContain("searchParams.get('theme')");
  });
});

describe('Auto check-out rules (weekday 19:10 IST, Saturday 15:10 IST)', () => {
  it('auto checks out an open weekday attendance at 19:10 IST once cutoff passes', () => {
    // 2026-12-16 is Wednesday
    const decision = evaluateAutoCheckout({
      attendanceDate: '2026-12-16',
      clockInAt: istInstant('2026-12-16', '10:02'),
      clockOutAt: null,
      now: istInstant('2026-12-16', '19:12'),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(decision.action).toBe('auto_checkout');
    if (decision.action === 'auto_checkout') {
      expect(decision.clockOutAt.getTime()).toBe(istInstant('2026-12-16', '19:10').getTime());
      expect(decision.checkOutSource).toBe('auto');
      expect(decision.autoCheckedOut).toBe(true);
    }
  });

  it('auto checks out an open Saturday attendance at 15:10 IST once cutoff passes', () => {
    // 2026-12-19 is Saturday
    const decision = evaluateAutoCheckout({
      attendanceDate: '2026-12-19',
      clockInAt: istInstant('2026-12-19', '10:00'),
      clockOutAt: null,
      now: istInstant('2026-12-19', '15:15'),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(decision.action).toBe('auto_checkout');
    if (decision.action === 'auto_checkout') {
      expect(decision.clockOutAt.getTime()).toBe(istInstant('2026-12-19', '15:10').getTime());
    }
  });

  it('skips records already manually checked out before cutoff and records before cutoff', () => {
    const manual = evaluateAutoCheckout({
      attendanceDate: '2026-12-16',
      clockInAt: istInstant('2026-12-16', '10:00'),
      clockOutAt: istInstant('2026-12-16', '18:30'),
      now: istInstant('2026-12-16', '19:30'),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(manual).toEqual({ action: 'skip', reason: 'already_checked_out' });

    const beforeCutoff = evaluateAutoCheckout({
      attendanceDate: '2026-12-16',
      clockInAt: istInstant('2026-12-16', '10:00'),
      clockOutAt: null,
      now: istInstant('2026-12-16', '19:05'),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(beforeCutoff).toEqual({ action: 'skip', reason: 'before_cutoff' });
  });

  it('leaves record open and flags for admin correction when clock-in was after cutoff', () => {
    const flagged = evaluateAutoCheckout({
      attendanceDate: '2026-12-16',
      clockInAt: istInstant('2026-12-16', '19:20'),
      clockOutAt: null,
      now: istInstant('2026-12-16', '19:25'),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(flagged.action).toBe('flag_post_cutoff');
  });

  it('normalizes and validates configurable auto check-out cutoffs in officeSettings', () => {
    const cfg = normalizeOfficeSettings({
      autoCheckoutWeekday: '19:30',
      autoCheckoutSaturday: '15:20',
    });
    expect(cfg.autoCheckoutWeekday).toBe('19:30');
    expect(cfg.autoCheckoutSaturday).toBe('15:20');
    expect(validateOfficeConfig(cfg)).toEqual([]);
  });
});

describe('Brand assets, static preloader, and viewport safeguards', () => {
  it('ships all required /brand/ image assets and links them in index.html', () => {
    for (const file of [
      'public/brand/teamattend-logo-full.png',
      'public/brand/teamattend-mark.png',
      'public/brand/favicon-32.png',
      'public/brand/favicon-64.png',
      'public/brand/apple-touch-icon.png',
      'public/brand/icon-192.png',
      'public/brand/icon-512.png',
      'public/brand/icon-maskable-512.png',
    ]) {
      expect(existsSync(path.resolve(file))).toBe(true);
    }

    const html = readFileSync(path.resolve('index.html'), 'utf8');
    expect(html).toContain('viewport-fit=cover');
    expect(html).not.toContain('user-scalable=no');
    expect(html).not.toContain('maximum-scale=1');
    expect(html).toContain('/brand/teamattend-mark.png');
    expect(html).toContain('Loading your workspace');
    expect(html).toContain('role="status"');
  });

  it('prevents iOS input zoom and respects reduced motion', () => {
    const mobileCss = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');
    const globalCss = readFileSync(path.resolve('src/styles/global.css'), 'utf8');
    const heroCode = readFileSync(path.resolve('src/features/dashboard/employee/components/home/HeroCard.tsx'), 'utf8');
    const detailSheet = readFileSync(path.resolve('src/features/attendance/components/DayDetailSheet.tsx'), 'utf8');
    expect(globalCss).toContain('prefers-reduced-motion: reduce');
    expect(mobileCss).toContain('prefers-reduced-motion: reduce');
    expect(globalCss).toContain('font-size: 16px');
    expect(globalCss).toContain('ta-preloader-retry');
    expect(heroCode).toContain('Check-out');

    expect(detailSheet).toContain('Auto check-out');
    expect(detailSheet).toContain('Request correction');
    expect(detailSheet).toContain('Close');
    expect(detailSheet).not.toContain('m-checkin-auto-box');
    expect(detailSheet).not.toContain('You did not check out');
    expect(mobileCss).not.toContain('m-checkin-auto-box');
  });

  it('uses the animated Santa GIF instead of the Christmas tree in GreetingBlock without clipping', () => {
    expect(existsSync(path.resolve('public/theme/christmas/santa.gif'))).toBe(true);
    const christmasArtSrc = readFileSync(
      path.resolve('src/components/home/themes/ChristmasArt.tsx'),
      'utf8',
    );
    const mobileCss = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');

    expect(christmasArtSrc).toContain('/theme/christmas/santa.gif');
    expect(christmasArtSrc).not.toContain('02_christmas_tree_gift.webp');
    expect(christmasArtSrc).toContain('width={656}');
    expect(christmasArtSrc).toContain('height={599}');
    expect(mobileCss).toMatch(/\.m-xmas-tree-img\s*\{[^}]*object-fit:\s*contain;/s);
    expect(mobileCss).not.toMatch(/\.m-xmas-tree-img\s*\{[^}]*clip-path:/s);
  });
});
