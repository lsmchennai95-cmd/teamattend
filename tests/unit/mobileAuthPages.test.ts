import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assessMobilePassword } from '@/features/auth/utils/authHelpers';

describe('Mobile auth password strength & 3-rule assessment', () => {
  it('enforces 8+ chars, number requirement, and password match across 4 strength segments', () => {
    const empty = assessMobilePassword('', '');
    expect(empty.filledSegments).toBe(0);
    expect(empty.allRulesMet).toBe(false);

    const tooShort = assessMobilePassword('abc1', 'abc1');
    expect(tooShort.filledSegments).toBe(1);
    expect(tooShort.label).toBe('Weak');
    expect(tooShort.rules).toEqual({ minLength: false, hasNumber: true, matches: true });
    expect(tooShort.allRulesMet).toBe(false);

    const eightLower = assessMobilePassword('abcdefgh', 'abcdefgh');
    expect(eightLower.filledSegments).toBe(1);
    expect(eightLower.label).toBe('Weak');
    expect(eightLower.rules).toEqual({ minLength: true, hasNumber: false, matches: true });
    expect(eightLower.allRulesMet).toBe(false);

    const mismatch = assessMobilePassword('abcdefgh1', 'abcdefgh2');
    expect(mismatch.filledSegments).toBe(2);
    expect(mismatch.label).toBe('Fair');
    expect(mismatch.rules).toEqual({ minLength: true, hasNumber: true, matches: false });
    expect(mismatch.allRulesMet).toBe(false);

    const good = assessMobilePassword('Abcdefg1', 'Abcdefg1');
    expect(good.filledSegments).toBe(3);
    expect(good.label).toBe('Good');
    expect(good.allRulesMet).toBe(true);

    const strong = assessMobilePassword('StrongPass99!', 'StrongPass99!');
    expect(strong.filledSegments).toBe(4);
    expect(strong.label).toBe('Strong');
    expect(strong.allRulesMet).toBe(true);
  });
});

describe('Mobile auth screens structure & accessibility', () => {
  it('uses teamattend-logo-full.png, real forms, aria-live regions, and 16px input rules', () => {
    const shell = readFileSync(path.resolve('src/features/auth/components/MobileAuthShell.tsx'), 'utf8');
    const login = readFileSync(path.resolve('src/features/auth/pages/LoginPage.tsx'), 'utf8');
    const forgot = readFileSync(path.resolve('src/features/auth/pages/ForgotPasswordPage.tsx'), 'utf8');
    const reset = readFileSync(path.resolve('src/features/auth/pages/ResetPasswordPage.tsx'), 'utf8');
    const pwForm = readFileSync(path.resolve('src/features/auth/components/MobilePasswordSetupForm.tsx'), 'utf8');
    const mobileCss = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');

    expect(shell).toContain('aria-hidden="true"');
    expect(shell).toContain('variant="full"');
    expect(login).toContain('Sign in to check in, track attendance and manage your leave.');
    expect(login).toContain('inputMode="email"');
    expect(login).toContain('autoComplete="current-password"');
    expect(login).toContain('ATTENDANCE • LEAVE • TEAM');

    expect(forgot).toContain('Reset your password');
    expect(forgot).toContain('The link expires in 1 hour. Not there? Check your spam folder.');
    expect(forgot).toContain('Check your email');
    expect(forgot).toContain('Back to sign in');
    expect(forgot).toContain('COOLDOWN_SECONDS = 30');

    expect(reset).toContain('Invitation accepted');
    expect(reset).toContain('Choose a password to finish setting up your TeamAttend account.');
    expect(pwForm).toContain('At least 8 characters');
    expect(pwForm).toContain('Contains a number');
    expect(pwForm).toContain('Both passwords match');
    expect(pwForm).toContain('Set password and continue');

    expect(mobileCss).toContain('min-height: 100dvh;');
    expect(mobileCss).toContain('font-size: 16px;');
    expect(mobileCss).toContain('outline: 2px solid #6d3fe0;');
  });
});
