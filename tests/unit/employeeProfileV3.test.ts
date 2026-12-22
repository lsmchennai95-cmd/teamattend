import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { ProfilePhotoOptionsSheet } from '@/features/employees/components/profile/ProfilePhotoOptionsSheet';
import {
  PROFILE_TABS,
  resolveNextProfileTab,
} from '@/features/employees/utils/profileViewModel';
import {
  computeCropSourceRect,
  createSupabaseProfilePhotoService,
  cropImageToSquareBlob,
  getProfilePhotoObjectPath,
  isPhotoBackendMissingError,
  PHOTO_NOT_ENABLED_MESSAGE,
  PROFILE_PHOTO_BUCKET,
  PROFILE_PHOTO_INPUT_MAX_BYTES,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_NOT_SAVED_MESSAGE,
  PROFILE_PHOTO_QUALITY_STEPS,
  PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS,
  PROFILE_PHOTO_SIZE,
  PROFILE_PHOTO_TOO_LARGE_MESSAGE,
  PROFILE_PHOTO_WEBP_QUALITY,
  ProfilePhotoNotEnabledError,
  ProfilePhotoOutputTooLargeError,
  validateProfilePhotoFile,
} from '@/services/profile/profilePhoto.service';

describe('Employee Profile M19N_ProfilePhotoWorking — layout & hidden invariants', () => {
  const pageSrc = readFileSync(
    resolve(process.cwd(), 'src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
    'utf8',
  );
  const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/mobile.css'), 'utf8');

  it('renders M22A verified card (92x92 photo, blue tick, no chips, ID/TYPE/STATUS row), underline tabs, single Experience card, and no removed stat cards', () => {
    expect(pageSrc).toContain('ta-pf-verified-card');
    expect(cssSrc).toContain('border: 1px solid #ece9fa;');
    expect(cssSrc).toContain('background: #f1edff;');
    expect(cssSrc).toContain('color: #5b3fd6;');
    expect(cssSrc).toContain('width: 92px;');
    expect(cssSrc).toContain('height: 92px;');
    expect(cssSrc).toContain('border-radius: 24px;');
    expect(pageSrc).toContain('Change photo');
    expect(pageSrc).toContain('profile-verified-tick');
    expect(pageSrc).toContain('profile-avatar-status-dot');
    expect(pageSrc).toContain("profile.accountStatus === 'active'");
    expect(pageSrc).toContain('EMPLOYEE ID');
    expect(pageSrc).toContain('TYPE');
    expect(pageSrc).toContain('STATUS');
    expect(pageSrc).not.toContain('ta-pf-yellow-chip');
    expect(pageSrc).not.toContain('<span>DEPARTMENT</span>');

    expect(pageSrc).toContain('ta-pf-underline-tabs');
    expect(pageSrc).toContain('Experience with us');
    expect(pageSrc).toContain('How it is calculated');
    expect(pageSrc).toContain('days total');
    expect(pageSrc).toContain('profile-action-report');
    expect(pageSrc).toContain('profile-action-documents');
    expect(pageSrc).toContain('profile-action-install');
    expect(pageSrc).toContain('profile-experience-steps-link');
    expect(pageSrc).toContain('profile-recent-activity');
    expect(pageSrc).toContain('>ACCOUNT<');

    // Removed elements MUST stay absent
    expect(pageSrc).not.toContain('ta-pf-cover');
    expect(pageSrc).not.toContain('Add a photo so your team knows you');
    expect(pageSrc).not.toContain('profile-stat-leave');
    expect(pageSrc).not.toContain('profile-stat-lates');
    expect(pageSrc).not.toContain('profile-stat-present');
  });

  it('supports keyboard tab switching across Overview, Work, and Account', () => {
    expect(PROFILE_TABS.map((t) => t.id)).toEqual(['overview', 'work', 'account']);
    expect(resolveNextProfileTab('overview', 'ArrowRight')).toBe('work');
    expect(resolveNextProfileTab('work', 'ArrowRight')).toBe('account');
    expect(resolveNextProfileTab('account', 'ArrowRight')).toBe('overview');
    expect(resolveNextProfileTab('overview', 'ArrowLeft')).toBe('account');
  });

  it('shows Remove photo ONLY when a photo exists and states Max 5 MB', () => {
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
    expect(withoutPhoto).toContain('Max 5 MB');
    expect(withoutPhoto).not.toContain('Max 1 MB');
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

describe('Profile photo validation, 512x512 WebP crop & Supabase service', () => {
  it('accepts JPG, PNG, WebP up to 5 MB (4.9 MB accepted) and rejects invalid types or > 5 MB (5.1 MB rejected)', () => {
    expect(PROFILE_PHOTO_INPUT_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(PROFILE_PHOTO_MAX_BYTES).toBe(1024 * 1024);
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: Math.floor(4.9 * 1024 * 1024) })).toEqual({ ok: true });
    expect(validateProfilePhotoFile({ type: 'image/png', size: PROFILE_PHOTO_INPUT_MAX_BYTES })).toEqual({ ok: true });
    expect(validateProfilePhotoFile({ type: 'image/webp', size: 512 })).toEqual({ ok: true });

    expect(validateProfilePhotoFile({ type: 'image/gif', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/svg+xml', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'application/pdf', size: 1024 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/webp', size: 0 }).ok).toBe(false);
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: Math.ceil(5.1 * 1024 * 1024) })).toEqual({
      ok: false,
      message: 'Photo is too large. Please choose a photo under 5 MB.',
    });
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: PROFILE_PHOTO_INPUT_MAX_BYTES + 1 })).toEqual({
      ok: false,
      message: PROFILE_PHOTO_TOO_LARGE_MESSAGE,
    });
  });

  it('steps WebP quality down (0.85, 0.75, 0.65) to keep output strictly under 1 MB and throws Photo not saved if still >= 1 MB', async () => {
    expect(PROFILE_PHOTO_QUALITY_STEPS).toEqual([0.85, 0.75, 0.65]);

    const makeCanvas = (sizesByQuality: Record<string, number>) => {
      const qualities: number[] = [];
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ clearRect: vi.fn(), drawImage: vi.fn() }),
        toBlob: (cb: (b: Blob | null) => void, mime?: string, q?: number) => {
          const quality = q ?? 0;
          qualities.push(quality);
          const byteLen = sizesByQuality[quality.toFixed(2)] ?? 10;
          cb(new Blob([new Uint8Array(byteLen)], { type: mime ?? 'image/webp' }));
        },
      } as unknown as HTMLCanvasElement;
      return { canvas, qualities };
    };

    // Case 1: 0.85 is >= 1 MB, 0.75 is < 1 MB -> stops at 0.75
    const c1 = makeCanvas({ '0.85': 1_200_000, '0.75': 820_000, '0.65': 600_000 });
    const b1 = await cropImageToSquareBlob({
      image: {} as CanvasImageSource,
      imageWidth: 1024,
      imageHeight: 1024,
      viewportSize: 240,
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
      createCanvas: () => c1.canvas,
    });
    expect(c1.qualities).toEqual([0.85, 0.75]);
    expect(b1.size).toBe(820_000);
    expect(b1.size).toBeLessThan(PROFILE_PHOTO_MAX_BYTES);

    // Case 2: 0.85 and 0.75 are >= 1 MB, 0.65 is < 1 MB -> stops at 0.65
    const c2 = makeCanvas({ '0.85': 1_400_000, '0.75': 1_048_576, '0.65': 700_000 });
    const b2 = await cropImageToSquareBlob({
      image: {} as CanvasImageSource,
      imageWidth: 1024,
      imageHeight: 1024,
      viewportSize: 240,
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
      createCanvas: () => c2.canvas,
    });
    expect(c2.qualities).toEqual([0.85, 0.75, 0.65]);
    expect(b2.size).toBe(700_000);
    expect(b2.size).toBeLessThan(PROFILE_PHOTO_MAX_BYTES);

    // Case 3: all three steps stay >= 1 MB -> throws ProfilePhotoOutputTooLargeError ("Photo not saved")
    const c3 = makeCanvas({ '0.85': 1_500_000, '0.75': 1_250_000, '0.65': 1_048_576 });
    await expect(
      cropImageToSquareBlob({
        image: {} as CanvasImageSource,
        imageWidth: 1024,
        imageHeight: 1024,
        viewportSize: 240,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
        createCanvas: () => c3.canvas,
      }),
    ).rejects.toThrow(new ProfilePhotoOutputTooLargeError(PROFILE_PHOTO_NOT_SAVED_MESSAGE));
    expect(c3.qualities).toEqual([0.85, 0.75, 0.65]);

    // Crop sheet wires quality steps and Retry button on output too large
    const cropSrc = readFileSync(
      resolve(process.cwd(), 'src/features/employees/components/profile/ProfilePhotoCropSheet.tsx'),
      'utf8',
    );
    expect(cropSrc).toContain('PROFILE_PHOTO_QUALITY_STEPS');
    expect(cropSrc).toContain('ProfilePhotoOutputTooLargeError');
    expect(cropSrc).toContain('photo-crop-retry');

    // Service upload() also refuses blobs >= 1 MB before hitting storage
    const storageUpload = vi.fn();
    const rpc = vi.fn();
    const fakeClient = {
      storage: { from: vi.fn(() => ({ upload: storageUpload })) },
      rpc,
    } as unknown as SupabaseClient;
    const svc = createSupabaseProfilePhotoService(fakeClient);
    await expect(
      svc.upload('uid-1', new Blob([new Uint8Array(PROFILE_PHOTO_MAX_BYTES)], { type: 'image/webp' })),
    ).rejects.toThrow(PROFILE_PHOTO_NOT_SAVED_MESSAGE);
    expect(storageUpload).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('computes centered crop rect and exports 512x512 WebP at quality ~0.85', async () => {
    const rect = computeCropSourceRect({
      imageWidth: 1200,
      imageHeight: 800,
      viewportSize: 240,
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(rect).toEqual({ sx: 200, sy: 0, sWidth: 800, sHeight: 800 });

    const drawImage = vi.fn();
    const clearRect = vi.fn();
    let exportedMime = '';
    let exportedQuality = 0;
    let exportedSize = { w: 0, h: 0 };

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ clearRect, drawImage }),
      toBlob: (cb: (b: Blob | null) => void, mime?: string, q?: number) => {
        exportedSize = { w: fakeCanvas.width, h: fakeCanvas.height };
        exportedMime = mime ?? '';
        exportedQuality = q ?? 0;
        cb(new Blob([new Uint8Array([1, 2, 3])], { type: mime ?? 'image/webp' }));
      },
    } as unknown as HTMLCanvasElement;

    const blob = await cropImageToSquareBlob({
      image: {} as CanvasImageSource,
      imageWidth: 1200,
      imageHeight: 800,
      viewportSize: 240,
      zoom: 1.4,
      offsetX: 5,
      offsetY: -5,
      createCanvas: () => fakeCanvas,
    });

    expect(exportedSize).toEqual({ w: PROFILE_PHOTO_SIZE, h: PROFILE_PHOTO_SIZE });
    expect(exportedMime).toBe('image/webp');
    expect(exportedQuality).toBeCloseTo(PROFILE_PHOTO_WEBP_QUALITY, 2);
    expect(blob.type).toBe('image/webp');
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0].slice(5, 9)).toEqual([0, 0, 512, 512]);
  });

  it('uses private bucket path, 1-hour in-memory signed URL cache, and set/clear RPCs', async () => {
    expect(PROFILE_PHOTO_BUCKET).toBe('profile-photos');
    expect(PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS).toBe(3600);
    expect(getProfilePhotoObjectPath('uid-123')).toBe('uid-123/avatar.webp');

    let nowMs = 1_000_000;
    let signCounter = 0;
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });
    const createSignedUrl = vi.fn().mockImplementation(async () => ({
      data: { signedUrl: `https://example.supabase.co/signed-${++signCounter}` },
      error: null,
    }));
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });

    const fakeClient = {
      storage: { from: vi.fn(() => ({ upload, remove, createSignedUrl })) },
      rpc,
    } as unknown as SupabaseClient;

    const svc = createSupabaseProfilePhotoService(fakeClient, () => nowMs);
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' });

    const progress: number[] = [];
    const uploadedUrl = await svc.upload('uid-123', blob, (p) => progress.push(p));
    expect(upload).toHaveBeenCalledWith('uid-123/avatar.webp', blob, expect.objectContaining({ upsert: true }));
    expect(rpc).toHaveBeenCalledWith('set_my_avatar');
    expect(uploadedUrl).toContain('signed-1');
    expect(progress[progress.length - 1]).toBe(100);

    // Cached within TTL
    expect(await svc.getUrl('uid-123')).toBe(uploadedUrl);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);

    // Refreshes after 1 hour expires
    nowMs += 3600 * 1000;
    const refreshed = await svc.getUrl('uid-123');
    expect(refreshed).toContain('signed-2');
    expect(createSignedUrl).toHaveBeenCalledTimes(2);

    // Remove deletes object and calls clear_my_avatar
    await svc.remove('uid-123');
    expect(remove).toHaveBeenCalledWith(['uid-123/avatar.webp']);
    expect(rpc).toHaveBeenCalledWith('clear_my_avatar');
  });

  it('gracefully falls back to "Photo upload is not turned on yet" when RPC or bucket is missing', async () => {
    expect(isPhotoBackendMissingError({ code: 'PGRST202', message: 'Could not find the function' })).toBe(true);
    expect(isPhotoBackendMissingError({ message: 'Bucket not found' })).toBe(true);
    expect(isPhotoBackendMissingError({ code: '42883', message: 'function set_my_avatar() does not exist' })).toBe(true);

    const missingBucketClient = {
      storage: {
        from: vi.fn(() => ({
          createSignedUrl: vi.fn().mockResolvedValue({ data: null, error: { message: 'Bucket not found' } }),
          upload: vi.fn().mockResolvedValue({ data: null, error: { message: 'Bucket not found' } }),
          remove: vi.fn().mockResolvedValue({ data: null, error: { message: 'Bucket not found' } }),
        })),
      },
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }),
    } as unknown as SupabaseClient;

    const svc = createSupabaseProfilePhotoService(missingBucketClient);
    expect(await svc.getUrl('uid-1')).toBeNull();

    await expect(
      svc.upload('uid-1', new Blob([new Uint8Array([1])], { type: 'image/webp' })),
    ).rejects.toThrow(new ProfilePhotoNotEnabledError(PHOTO_NOT_ENABLED_MESSAGE));

    await expect(svc.remove('uid-1')).rejects.toThrow(PHOTO_NOT_ENABLED_MESSAGE);
  });
});

describe('0008_profile_photo.sql migration & rollback invariants', () => {
  const migSql = readFileSync(resolve(process.cwd(), 'supabase/migrations/0008_profile_photo.sql'), 'utf8');
  const rbSql = readFileSync(resolve(process.cwd(), 'supabase/rollbacks/0008_profile_photo_rollback.sql'), 'utf8');

  it('defines private bucket, employee column, authenticated RLS, and locked SECURITY DEFINER RPCs', () => {
    expect(migSql).toContain("'profile-photos'");
    expect(migSql).toContain('false');
    expect(migSql).toContain('1048576');
    expect(migSql).toContain("ARRAY['image/webp', 'image/jpeg']");
    expect(migSql).toContain('ALTER TABLE public.employees');
    expect(migSql).toContain('ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ');
    expect(migSql).toContain('(storage.foldername(name))[1] = auth.uid()::TEXT');
    expect(migSql).toContain('CREATE OR REPLACE FUNCTION public.set_my_avatar()');
    expect(migSql).toContain('CREATE OR REPLACE FUNCTION public.clear_my_avatar()');
    expect(migSql).toContain('SECURITY DEFINER');
    expect(migSql).toContain('SET search_path = public');
    expect(migSql).toContain('REVOKE ALL ON FUNCTION public.set_my_avatar() FROM PUBLIC, anon');
    expect(migSql).toContain('GRANT EXECUTE ON FUNCTION public.set_my_avatar() TO authenticated');
    expect(migSql).toContain('REVOKE ALL ON FUNCTION public.clear_my_avatar() FROM PUBLIC, anon');
    expect(migSql).toContain('GRANT EXECUTE ON FUNCTION public.clear_my_avatar() TO authenticated');
    expect(migSql).toContain('INSERT INTO public.audit_logs');
    const sqlNoComments = migSql
      .split(/\r?\n/)
      .filter((line) => !/^\s*--/.test(line))
      .join('\n');
    expect(sqlNoComments).not.toContain('avatar.webp');
  });

  it('rollback drops policies and RPCs while leaving bucket untouched with empty-first instructions', () => {
    expect(rbSql).toContain('DROP POLICY IF EXISTS profile_photos_select_own ON storage.objects');
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.set_my_avatar()');
    expect(rbSql).toContain('DROP FUNCTION IF EXISTS public.clear_my_avatar()');
    expect(rbSql).toContain('-- ALTER TABLE public.employees DROP COLUMN IF EXISTS avatar_updated_at;');
    expect(rbSql).toContain('Empty bucket');
    expect(rbSql).not.toMatch(/DELETE\s+FROM\s+storage\.buckets/i);
  });
});
