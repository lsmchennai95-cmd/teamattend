import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertSafeDevTarget, LIVE_PROJECT_ID } from '../../scripts/dev/dev-guard.mjs';
import { buildTestRules } from '../../scripts/test/build-test-rules.mjs';

describe('dev server live-project safety guard', () => {
  it('refuses to start dev server against teamattend-d5487 without explicit opt-in', () => {
    expect(() =>
      assertSafeDevTarget({
        mode: 'development',
        command: 'serve',
        env: { VITE_FIREBASE_PROJECT_ID: LIVE_PROJECT_ID, VITE_FIREBASE_USE_EMULATORS: '' },
      }),
    ).toThrow(/Refusing to start Vite dev server against live Firebase project "teamattend-d5487"/);
  });

  it('allows starting dev server against live project when ALLOW_LIVE_DEV=true is set', () => {
    expect(() =>
      assertSafeDevTarget({
        mode: 'development',
        command: 'serve',
        env: {
          VITE_FIREBASE_PROJECT_ID: LIVE_PROJECT_ID,
          VITE_FIREBASE_USE_EMULATORS: '',
          ALLOW_LIVE_DEV: 'true',
        },
      }),
    ).not.toThrow();
  });

  it('allows emulator mode, Vitest runs, and production builds', () => {
    expect(() =>
      assertSafeDevTarget({
        mode: 'emulator',
        command: 'serve',
        env: { VITE_FIREBASE_PROJECT_ID: LIVE_PROJECT_ID },
      }),
    ).not.toThrow();

    expect(() =>
      assertSafeDevTarget({
        mode: 'test',
        command: 'serve',
        env: { VITE_FIREBASE_PROJECT_ID: LIVE_PROJECT_ID, VITEST: 'true' },
      }),
    ).not.toThrow();

    expect(() =>
      assertSafeDevTarget({
        mode: 'production',
        command: 'build',
        env: { VITE_FIREBASE_PROJECT_ID: LIVE_PROJECT_ID },
      }),
    ).not.toThrow();
  });
});

describe('rules test copy generator', () => {
  it('generates Sunday/holiday test copy directly from firestore.rules without drift', () => {
    const source = readFileSync('firestore.rules', 'utf8');
    const generated = buildTestRules(source);
    expect(generated).toContain('testClockOffsetDays()');
    expect(generated).toContain('match /__probeSunday/{dateKey}');
    expect(generated).toContain('match /__probeHoliday/{dateKey}');
  });
});
