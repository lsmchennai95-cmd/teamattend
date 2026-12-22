import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProfilePhotoOptionsSheet } from '@/features/employees/components/profile/ProfilePhotoOptionsSheet';
import {
  formatHeroShiftRange,
  PROFILE_TABS,
  resolveNextProfileTab,
} from '@/features/employees/utils/profileViewModel';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import {
  computeCropSourceRect,
  createInMemoryProfilePhotoService,
  cropImageToSquareBlob,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_SIZE,
  validateProfilePhotoFile,
} from '@/services/profile/profilePhoto.service';

describe('Employee Profile v3 — hero banner removal, photo nudge & shift tile', () => {
  const pageSrc = readFileSync(
    resolve(process.cwd(), 'src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
    'utf8',
  );
  const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/mobile.css'), 'utf8');

  it('removes the empty purple cover strip and renders the single purple hero card with photo/no-photo & nudge logic', () => {
    expect(pageSrc).not.toContain('ta-pf-cover');
    expect(cssSrc).not.toContain('.ta-pf-cover {');

    expect(pageSrc).toContain('ta-pf-page-title">Profile</h1>');
    expect(pageSrc).toContain('ta-pf-hero');
    expect(pageSrc).toContain('Add a photo so your team knows you');
    expect(pageSrc).toContain('{!hasPhoto && (');
    expect(pageSrc).toContain('photoUrl ? (');
    expect(pageSrc).toContain('ta-pf-hero-initials');
    expect(pageSrc).toContain('ta-pf-camera-badge');
    expect(pageSrc).toContain('PROFILE_TABS');
    expect(pageSrc).toContain('profile-experience-steps-link');
    expect(pageSrc).toContain('>ACCOUNT<');
  });

  it('keeps hidden items absent from Profile v3 page', () => {
    const codeOnly = pageSrc
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .split(/\r?\n/)
      .filter((l) => !/^\s*\/\//.test(l))
      .join('\n');

    expect(codeOnly).not.toContain('Edit profile');
    expect(codeOnly).not.toContain('App lock');
    expect(codeOnly).not.toContain('Help and contact HR');
    expect(codeOnly).not.toContain('Dark mode');
    expect(codeOnly).not.toContain('Preferences');
    expect(codeOnly).not.toContain('type="checkbox"');
  });

  it('formats hero Shift tile for weekday, Saturday, and Sunday', () => {
    expect(
      formatHeroShiftRange({
        config: DEFAULT_OFFICE_CONFIG,
        saturdayStart: '10:00',
        saturdayEnd: '15:00',
        today: '2026-12-22', // Tue
      }),
    ).toBe('10–7');
    expect(
      formatHeroShiftRange({
        config: DEFAULT_OFFICE_CONFIG,
        saturdayStart: '10:00',
        saturdayEnd: '15:00',
        today: '2026-12-26', // Sat
      }),
    ).toBe('10–3');
    expect(
      formatHeroShiftRange({
        config: DEFAULT_OFFICE_CONFIG,
        saturdayStart: '10:00',
        saturdayEnd: '15:00',
        today: '2026-12-27', // Sun
      }),
    ).toBe('Off');
  });

  it('supports keyboard tab switching across Overview, Work, and Account', () => {
    expect(PROFILE_TABS.map((t) => t.id)).toEqual(['overview', 'work', 'account']);
    expect(resolveNextProfileTab('overview', 'ArrowRight')).toBe('work');
    expect(resolveNextProfileTab('work', 'ArrowRight')).toBe('account');
    expect(resolveNextProfileTab('account', 'ArrowRight')).toBe('overview');
    expect(resolveNextProfileTab('overview', 'ArrowLeft')).toBe('account');
  });
});

describe('Employee Profile v3 — photo options sheet (M08B)', () => {
  it('shows Remove photo ONLY when a photo exists and shows storage-coming-soon notice', () => {
    const withoutPhoto = renderToStaticMarkup(
      createElement(ProfilePhotoOptionsSheet, {
        open: true,
        hasPhoto: false,
        error: null,
        onClose: () => {},
        onFileSelected: () => {},
        onValidationError: () => {},
        onRemoveRequest: () => {},
      }),
    );
    expect(withoutPhoto).toContain('Take a photo');
    expect(withoutPhoto).toContain('Choose from gallery');
    expect(withoutPhoto).toContain('Up to 5 MB. We resize it for you.');
    expect(withoutPhoto).toContain('Photo saving is coming soon');
    expect(withoutPhoto).not.toContain('Remove photo');

    const withPhoto = renderToStaticMarkup(
      createElement(ProfilePhotoOptionsSheet, {
        open: true,
        hasPhoto: true,
        error: null,
        onClose: () => {},
        onFileSelected: () => {},
        onValidationError: () => {},
        onRemoveRequest: () => {},
      }),
    );
    expect(withPhoto).toContain('Remove photo');
    expect(withPhoto).toContain('is-danger');
  });
});

describe('Employee Profile v3 — file validation, 512x512 crop & in-memory stub', () => {
  it('accepts JPG, PNG, WebP up to 5 MB and rejects invalid types or oversized files', () => {
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: 100_000 })).toEqual({ ok: true });
    expect(validateProfilePhotoFile({ type: 'image/png', size: PROFILE_PHOTO_MAX_BYTES })).toEqual({ ok: true });
    expect(validateProfilePhotoFile({ type: 'image/webp', size: 512 })).toEqual({ ok: true });

    expect(validateProfilePhotoFile({ type: 'image/gif', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/svg+xml', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'application/pdf', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: 0 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: PROFILE_PHOTO_MAX_BYTES + 1 })).toEqual({
      ok: false,
      message: 'Image must be 5 MB or smaller.',
    });
  });

  it('computes centered cover crop rect and outputs a 512x512 canvas blob', async () => {
    const rect = computeCropSourceRect({
      imageWidth: 1200,
      imageHeight: 800,
      viewportSize: 240,
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(rect.sWidth).toBe(800);
    expect(rect.sHeight).toBe(800);
    expect(rect.sx).toBe(200);
    expect(rect.sy).toBe(0);

    const drawImage = vi.fn();
    const clearRect = vi.fn();
    let exportedSize = { width: 0, height: 0 };
    let exportedMime = '';
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ clearRect, drawImage }),
      toBlob: (cb: (b: Blob | null) => void, mime?: string) => {
        exportedSize = { width: fakeCanvas.width, height: fakeCanvas.height };
        exportedMime = mime ?? '';
        cb(new Blob([new Uint8Array([1, 2, 3])], { type: mime ?? 'image/jpeg' }));
      },
    } as unknown as HTMLCanvasElement;

    const blob = await cropImageToSquareBlob({
      image: {} as CanvasImageSource,
      imageWidth: 1200,
      imageHeight: 800,
      viewportSize: 240,
      zoom: 1.5,
      offsetX: 10,
      offsetY: -10,
      createCanvas: () => fakeCanvas,
    });

    expect(exportedSize).toEqual({ width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE });
    expect(exportedMime).toBe('image/jpeg');
    expect(blob.type).toBe('image/jpeg');
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0][5]).toBe(0);
    expect(drawImage.mock.calls[0][6]).toBe(0);
    expect(drawImage.mock.calls[0][7]).toBe(512);
    expect(drawImage.mock.calls[0][8]).toBe(512);
  });

  it('in-memory stub stores per employee, revokes replaced URLs, and never persists across reload', async () => {
    const lsSet = vi.fn();
    vi.stubGlobal('localStorage', { setItem: lsSet, getItem: vi.fn(), removeItem: vi.fn() });
    try {
      let counter = 0;
      const revoked: string[] = [];
      const svc = createInMemoryProfilePhotoService({
        createUrl: () => `blob:mem-${++counter}`,
        revokeUrl: (u) => revoked.push(u),
      });

      expect(await svc.getUrl('emp-1')).toBeNull();
      const first = await svc.upload('emp-1', new Blob(['a'], { type: 'image/jpeg' }));
      expect(first).toBe('blob:mem-1');
      expect(await svc.getUrl('emp-1')).toBe('blob:mem-1');

      const second = await svc.upload('emp-1', new Blob(['b'], { type: 'image/jpeg' }));
      expect(second).toBe('blob:mem-2');
      expect(revoked).toEqual(['blob:mem-1']);

      await svc.remove('emp-1');
      expect(await svc.getUrl('emp-1')).toBeNull();
      expect(revoked).toEqual(['blob:mem-1', 'blob:mem-2']);

      // Simulate reload by creating a fresh service instance — state is gone & localStorage untouched.
      const afterReload = createInMemoryProfilePhotoService({
        createUrl: () => `blob:mem-${++counter}`,
        revokeUrl: () => {},
      });
      expect(await afterReload.getUrl('emp-1')).toBeNull();
      expect(lsSet).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
