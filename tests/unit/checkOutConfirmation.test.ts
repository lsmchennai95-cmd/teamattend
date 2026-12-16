import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatWorkedSoFarPadded, shouldShowBeforeShiftEndChip } from '@/features/attendance/utils/checkOutHelpers';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';

describe('Check-out before/after shift end logic', () => {
  const emptyHolidays = new Map<string, string>();

  it('shows the amber Before shift end chip strictly before weekday and Saturday shift end', () => {
    const weekdayEarly = shouldShowBeforeShiftEndChip(
      istInstant('2026-12-16', '18:15'),
      '2026-12-16',
      DEFAULT_OFFICE_CONFIG,
      emptyHolidays,
    );
    expect(weekdayEarly).toEqual({ show: true, shiftEndLabel: '7:00 PM' });

    const saturdayEarly = shouldShowBeforeShiftEndChip(
      istInstant('2026-12-19', '14:20'),
      '2026-12-19',
      DEFAULT_OFFICE_CONFIG,
      emptyHolidays,
    );
    expect(saturdayEarly).toEqual({ show: true, shiftEndLabel: '3:00 PM' });
  });

  it('hides the Before shift end chip at or after shift end', () => {
    expect(
      shouldShowBeforeShiftEndChip(
        istInstant('2026-12-16', '19:00'),
        '2026-12-16',
        DEFAULT_OFFICE_CONFIG,
        emptyHolidays,
      ),
    ).toEqual({ show: false, shiftEndLabel: '' });

    expect(
      shouldShowBeforeShiftEndChip(
        istInstant('2026-12-16', '19:05'),
        '2026-12-16',
        DEFAULT_OFFICE_CONFIG,
        emptyHolidays,
      ),
    ).toEqual({ show: false, shiftEndLabel: '' });

    expect(
      shouldShowBeforeShiftEndChip(
        istInstant('2026-12-19', '15:05'),
        '2026-12-19',
        DEFAULT_OFFICE_CONFIG,
        emptyHolidays,
      ),
    ).toEqual({ show: false, shiftEndLabel: '' });
  });

  it('formats worked so far in HHh MMm', () => {
    expect(formatWorkedSoFarPadded(0)).toBe('00h 00m');
    expect(formatWorkedSoFarPadded(484)).toBe('08h 04m');
  });
});

describe('ConfirmModal, CheckOutSheet & SignOutModal contracts', () => {
  it('implements accessible ConfirmModal with focus trap, Esc, backdrop lock, scroll lock & double-tap guard', () => {
    const modalCode = readFileSync(path.resolve('src/components/mobile/ConfirmModal.tsx'), 'utf8');
    const mobileCss = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');

    expect(modalCode).toContain('role="dialog"');
    expect(modalCode).toContain('aria-modal="true"');
    expect(modalCode).toContain('aria-labelledby={titleId}');
    expect(modalCode).toContain('aria-describedby={descId}');
    expect(modalCode).toContain("e.key === 'Escape'");
    expect(modalCode).toContain('if (e.target === e.currentTarget && !busy)');
    expect(modalCode).toContain('previousFocusRef.current?.focus()');
    expect(modalCode).toContain('submitLockRef');
    expect(modalCode).toContain('role="alert"');
    expect(modalCode).toContain("document.body.style.overflow = 'hidden'");

    expect(mobileCss).toContain('rgba(11, 22, 53, 0.52)');
    expect(mobileCss).toContain('max-width: 360px;');
    expect(mobileCss).toContain('border-radius: 26px;');
    expect(mobileCss).toContain('.m-confirm-card');
    expect(mobileCss).toContain('prefers-reduced-motion: reduce');
  });

  it('implements CheckOutSheet & HeroCard empty-until-recorded and day-complete states', () => {
    const heroCode = readFileSync(
      path.resolve('src/features/dashboard/employee/components/home/HeroCard.tsx'),
      'utf8',
    );
    const checkOutSheet = readFileSync(
      path.resolve('src/features/attendance/components/CheckOutSheet.tsx'),
      'utf8',
    );
    const mobileCss = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');

    expect(heroCode).not.toContain('Auto check-out');
    expect(heroCode).toContain('not recorded yet');
    expect(heroCode).toContain('—:—');
    expect(heroCode).toContain('{pct}% done');
    expect(heroCode).not.toContain('{pct}% of');
    expect(heroCode).toContain('Day complete');
    expect(heroCode).toContain('Checked out for today');
    expect(heroCode).not.toMatch(/className="m-hero-checkout-btn"[^>]*disabled/);

    expect(mobileCss).toContain('inset: 16px;');
    expect(mobileCss).toContain('color: #ddd6fe;');
    expect(mobileCss).toContain('white-space: nowrap;');

    expect(checkOutSheet).toContain("editMode ? 'Edit check-out time' : 'Confirm check-out'");
    expect(checkOutSheet).toContain('Your check-out time (IST)');
    expect(checkOutSheet).toContain('Before shift end');
    expect(checkOutSheet).toContain('Worked so far');
    expect(checkOutSheet).toContain('Confirm check-out');
    expect(checkOutSheet).toContain('submitLockRef');
    expect(checkOutSheet).toContain('<LogOut');
  });

  it('reuses SignOutModal on both Employee Profile and Admin More with cache cleanup & login redirect', () => {
    const signOutModal = readFileSync(path.resolve('src/components/mobile/SignOutModal.tsx'), 'utf8');
    const profilePage = readFileSync(
      path.resolve('src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
      'utf8',
    );
    const adminMore = readFileSync(
      path.resolve('src/features/employees/pages/AdminMorePage.tsx'),
      'utf8',
    );
    const authService = readFileSync(path.resolve('src/services/supabase/auth.service.ts'), 'utf8');

    expect(signOutModal).toContain('title="Sign out of TeamAttend?"');
    expect(signOutModal).toContain('You will need to sign in again to check in, track attendance or manage leave.');
    expect(signOutModal).toContain('Signing out does not check you out. Your attendance for today is not affected.');
    expect(signOutModal).toContain('#FDE8E8');
    expect(signOutModal).toContain('#B91C1C');
    expect(signOutModal).toContain('confirmTone="danger"');
    expect(signOutModal).toContain("navigate('/auth/login', { replace: true })");

    expect(profilePage).toContain('<SignOutModal');
    expect(adminMore).toContain('<SignOutModal');
    expect(authService).toContain('removeAllChannels');
    expect(authService).toContain("key.startsWith('ta.')");
  });
});
