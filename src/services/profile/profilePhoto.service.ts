import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/services/supabase/client';

/**
 * Profile photo service backed by private Supabase Storage bucket `profile-photos`
 * and RPCs `set_my_avatar()` / `clear_my_avatar()`.
 *
 * Security & privacy rules:
 *  - Bucket is PRIVATE (`public = false`). Object path is `<auth.uid()>/avatar.webp`.
 *  - Images are cropped & re-encoded on a 512x512 canvas to WebP (quality 0.85, stepping down to
 *    0.75 / 0.65 if needed to stay under 1 MB), stripping EXIF.
 *  - Signed URLs (1-hour TTL) are cached strictly in memory (never localStorage/sessionStorage).
 *  - Never logs file names, signed URLs, or auth tokens.
 *  - If the bucket or RPC is not yet deployed, throws `ProfilePhotoNotEnabledError` with the
 *    user-facing message "Photo upload is not turned on yet" without crashing.
 */

export const PROFILE_PHOTO_BUCKET = 'profile-photos';
export const PROFILE_PHOTO_INPUT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB chosen input limit
export const PROFILE_PHOTO_MAX_BYTES = 1024 * 1024; // 1 MB stored/upload limit
export const PROFILE_PHOTO_SIZE = 512;
export const PROFILE_PHOTO_WEBP_QUALITY = 0.85;
export const PROFILE_PHOTO_QUALITY_STEPS = [0.85, 0.75, 0.65] as const;
export const PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS = 3600; // 1 hour
const SIGNED_URL_REFRESH_BUFFER_MS = 60 * 1000; // Refresh 1 min before expiry

export const PROFILE_PHOTO_ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const PHOTO_NOT_ENABLED_MESSAGE = 'Photo upload is not turned on yet';
export const PROFILE_PHOTO_TOO_LARGE_MESSAGE = 'Photo is too large. Please choose a photo under 5 MB.';
export const PROFILE_PHOTO_NOT_SAVED_MESSAGE = 'Photo not saved';

export class ProfilePhotoNotEnabledError extends Error {
  constructor(message = PHOTO_NOT_ENABLED_MESSAGE) {
    super(message);
    this.name = 'ProfilePhotoNotEnabledError';
  }
}

export class ProfilePhotoOutputTooLargeError extends Error {
  constructor(message = PROFILE_PHOTO_NOT_SAVED_MESSAGE) {
    super(message);
    this.name = 'ProfilePhotoOutputTooLargeError';
  }
}

export interface ProfilePhotoService {
  /** Returns a 1-hour signed display URL for `<authUid>/avatar.webp`, or null if none exists. */
  getUrl(authUid: string, opts?: { force?: boolean }): Promise<string | null>;
  /** Uploads a cropped 512x512 WebP blob with upsert, calls `set_my_avatar()`, returns signed URL. */
  upload(authUid: string, blob: Blob, onProgress?: (percent: number) => void): Promise<string>;
  /** Deletes `<authUid>/avatar.webp` and calls `clear_my_avatar()`. */
  remove(authUid: string): Promise<void>;
}

type ProfilePhotoListener = (authUid: string, url: string | null) => void;
const photoListeners = new Set<ProfilePhotoListener>();

/** Subscribes to in-memory profile photo updates (upload / remove). */
export function subscribeProfilePhotoChange(listener: ProfilePhotoListener): () => void {
  photoListeners.add(listener);
  return () => {
    photoListeners.delete(listener);
  };
}

function notifyProfilePhotoChange(authUid: string, url: string | null): void {
  for (const listener of photoListeners) {
    listener(authUid, url);
  }
}

/** Deterministic private object path for the signed-in user. */
export function getProfilePhotoObjectPath(authUid: string): string {
  return `${authUid}/avatar.webp`;
}

export type FileValidationResult =
  | { ok: true }
  | { ok: false; message: string };

const ALLOWED_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

/** Validates JPG, PNG, or WebP files up to 5 MB. */
export function validateProfilePhotoFile(file: {
  type: string;
  size: number;
  name?: string;
}): FileValidationResult {
  const mime = (file.type || '').trim().toLowerCase();
  const hasAllowedMime = (PROFILE_PHOTO_ALLOWED_TYPES as readonly string[]).includes(mime);
  const hasAllowedExt = !mime && typeof file.name === 'string' && ALLOWED_EXTENSIONS.test(file.name);

  if (!hasAllowedMime && !hasAllowedExt) {
    return {
      ok: false,
      message: 'Please choose a JPG, PNG, or WebP image.',
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      message: 'This image appears to be empty. Please choose another file.',
    };
  }

  if (file.size > PROFILE_PHOTO_INPUT_MAX_BYTES) {
    return {
      ok: false,
      message: PROFILE_PHOTO_TOO_LARGE_MESSAGE,
    };
  }

  return { ok: true };
}

/** Detects errors caused by the migration / bucket / RPC not being applied yet. */
export function isPhotoBackendMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; statusCode?: unknown; status?: unknown; message?: unknown };
  const code = typeof rec.code === 'string' ? rec.code.toUpperCase() : '';
  const status = Number(rec.statusCode ?? rec.status ?? 0);
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';

  if (code === 'PGRST202' || code === '42883' || code === '42P01') return true;
  if (msg.includes('bucket not found')) return true;
  if (msg.includes('could not find the function')) return true;
  if (msg.includes('set_my_avatar') && msg.includes('does not exist')) return true;
  if (msg.includes('clear_my_avatar') && msg.includes('does not exist')) return true;
  if (status === 404 && (msg.includes('bucket') || msg.includes('function') || msg.includes('rpc'))) {
    return true;
  }
  return false;
}

function isObjectMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { statusCode?: unknown; status?: unknown; message?: unknown };
  const status = Number(rec.statusCode ?? rec.status ?? 0);
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';
  if (msg.includes('bucket not found')) return false;
  return status === 404 || msg.includes('object not found') || msg.includes('not found');
}

export interface CropSourceRect {
  sx: number;
  sy: number;
  sWidth: number;
  sHeight: number;
}

/** Computes the square source crop rectangle in natural image pixels. */
export function computeCropSourceRect(params: {
  imageWidth: number;
  imageHeight: number;
  viewportSize: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
}): CropSourceRect {
  const imgW = Math.max(1, params.imageWidth);
  const imgH = Math.max(1, params.imageHeight);
  const vp = Math.max(1, params.viewportSize);
  const zoom = Math.max(1, params.zoom);

  const coverScale = Math.max(vp / imgW, vp / imgH);
  const effectiveScale = coverScale * zoom;

  const sWidth = Math.min(imgW, vp / effectiveScale);
  const sHeight = Math.min(imgH, vp / effectiveScale);

  const maxOffsetX = Math.max(0, (imgW * effectiveScale - vp) / 2);
  const maxOffsetY = Math.max(0, (imgH * effectiveScale - vp) / 2);
  const clampedOffsetX = Math.max(-maxOffsetX, Math.min(maxOffsetX, params.offsetX));
  const clampedOffsetY = Math.max(-maxOffsetY, Math.min(maxOffsetY, params.offsetY));

  const centerX = imgW / 2 - clampedOffsetX / effectiveScale;
  const centerY = imgH / 2 - clampedOffsetY / effectiveScale;

  const sx = Math.max(0, Math.min(imgW - sWidth, centerX - sWidth / 2));
  const sy = Math.max(0, Math.min(imgH - sHeight, centerY - sHeight / 2));

  return {
    sx: Math.round(sx),
    sy: Math.round(sy),
    sWidth: Math.max(1, Math.round(sWidth)),
    sHeight: Math.max(1, Math.round(sHeight)),
  };
}

/**
 * Draws the cropped region onto a fresh 512x512 canvas and exports WebP,
 * stripping EXIF / GPS location metadata and discarding the original image.
 * Tries quality steps (0.85, 0.75, 0.65 by default) until the output is
 * strictly under 1 MB; throws `ProfilePhotoOutputTooLargeError` otherwise.
 */
export async function cropImageToSquareBlob(params: {
  image: CanvasImageSource;
  imageWidth: number;
  imageHeight: number;
  viewportSize: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
  outputSize?: number;
  mimeType?: 'image/webp' | 'image/jpeg';
  quality?: number;
  qualitySteps?: readonly number[];
  maxBytes?: number;
  createCanvas?: (size: number) => HTMLCanvasElement;
}): Promise<Blob> {
  const size = params.outputSize ?? PROFILE_PHOTO_SIZE;
  const mimeType = params.mimeType ?? 'image/webp';
  const maxBytes = params.maxBytes ?? PROFILE_PHOTO_MAX_BYTES;
  const steps: readonly number[] = params.qualitySteps
    ?? (params.quality !== undefined ? [params.quality] : PROFILE_PHOTO_QUALITY_STEPS);

  const canvas = params.createCanvas
    ? params.createCanvas(size)
    : (() => {
        const el = document.createElement('canvas');
        el.width = size;
        el.height = size;
        return el;
      })();

  canvas.width = size;
  canvas.height = size;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not prepare image canvas.');
  }

  const rect = computeCropSourceRect({
    imageWidth: params.imageWidth,
    imageHeight: params.imageHeight,
    viewportSize: params.viewportSize,
    zoom: params.zoom,
    offsetX: params.offsetX,
    offsetY: params.offsetY,
  });

  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(
    params.image,
    rect.sx,
    rect.sy,
    rect.sWidth,
    rect.sHeight,
    0,
    0,
    size,
    size,
  );

  const exportAtQuality = (quality: number) =>
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Could not export cropped photo.'));
          }
        },
        mimeType,
        quality,
      );
    });

  for (const q of steps) {
    const blob = await exportAtQuality(q);
    if (blob.size < maxBytes) {
      return blob;
    }
  }

  throw new ProfilePhotoOutputTooLargeError();
}

interface SignedCacheEntry {
  url: string;
  expiresAtMs: number;
}

/**
 * Supabase Storage + RPC adapter with 1-hour in-memory signed URL cache.
 * Never persists signed URLs or images in localStorage/sessionStorage.
 */
export function createSupabaseProfilePhotoService(
  client: SupabaseClient | null,
  nowFn: () => number = () => Date.now(),
): ProfilePhotoService {
  const signedCache = new Map<string, SignedCacheEntry>();

  const requireClient = (): SupabaseClient => {
    if (!client) throw new ProfilePhotoNotEnabledError();
    return client;
  };

  return {
    async getUrl(authUid: string, opts?: { force?: boolean }): Promise<string | null> {
      if (!client || !authUid) return null;

      if (!opts?.force) {
        const cached = signedCache.get(authUid);
        if (cached && cached.expiresAtMs - SIGNED_URL_REFRESH_BUFFER_MS > nowFn()) {
          return cached.url;
        }
      }

      const objectPath = getProfilePhotoObjectPath(authUid);
      const { data, error } = await client.storage
        .from(PROFILE_PHOTO_BUCKET)
        .createSignedUrl(objectPath, PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS);

      if (error) {
        if (isPhotoBackendMissingError(error) || isObjectMissingError(error)) {
          signedCache.delete(authUid);
          return null;
        }
        throw new Error('Could not load profile photo.');
      }

      if (!data?.signedUrl) return null;

      signedCache.set(authUid, {
        url: data.signedUrl,
        expiresAtMs: nowFn() + PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS * 1000,
      });
      return data.signedUrl;
    },

    async upload(
      authUid: string,
      blob: Blob,
      onProgress?: (percent: number) => void,
    ): Promise<string> {
      const sb = requireClient();
      if (blob.size >= PROFILE_PHOTO_MAX_BYTES) {
        throw new Error(PROFILE_PHOTO_NOT_SAVED_MESSAGE);
      }

      onProgress?.(20);
      const objectPath = getProfilePhotoObjectPath(authUid);
      const contentType = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';

      const uploadRes = await sb.storage
        .from(PROFILE_PHOTO_BUCKET)
        .upload(objectPath, blob, {
          upsert: true,
          contentType,
          cacheControl: '3600',
        });

      if (uploadRes.error) {
        if (isPhotoBackendMissingError(uploadRes.error)) {
          throw new ProfilePhotoNotEnabledError();
        }
        throw new Error('Photo not saved');
      }

      onProgress?.(70);
      const rpcRes = await sb.rpc('set_my_avatar');
      if (rpcRes.error) {
        if (isPhotoBackendMissingError(rpcRes.error)) {
          throw new ProfilePhotoNotEnabledError();
        }
        throw new Error('Photo not saved');
      }

      onProgress?.(90);
      const signedRes = await sb.storage
        .from(PROFILE_PHOTO_BUCKET)
        .createSignedUrl(objectPath, PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS);

      if (signedRes.error || !signedRes.data?.signedUrl) {
        if (signedRes.error && isPhotoBackendMissingError(signedRes.error)) {
          throw new ProfilePhotoNotEnabledError();
        }
        throw new Error('Photo not saved');
      }

      signedCache.set(authUid, {
        url: signedRes.data.signedUrl,
        expiresAtMs: nowFn() + PROFILE_PHOTO_SIGNED_URL_TTL_SECONDS * 1000,
      });
      notifyProfilePhotoChange(authUid, signedRes.data.signedUrl);
      onProgress?.(100);
      return signedRes.data.signedUrl;
    },

    async remove(authUid: string): Promise<void> {
      const sb = requireClient();
      const objectPath = getProfilePhotoObjectPath(authUid);

      const delRes = await sb.storage.from(PROFILE_PHOTO_BUCKET).remove([objectPath]);
      if (delRes.error) {
        if (isPhotoBackendMissingError(delRes.error)) {
          throw new ProfilePhotoNotEnabledError();
        }
        throw new Error('Could not remove photo.');
      }

      const rpcRes = await sb.rpc('clear_my_avatar');
      if (rpcRes.error) {
        if (isPhotoBackendMissingError(rpcRes.error)) {
          throw new ProfilePhotoNotEnabledError();
        }
        throw new Error('Could not remove photo.');
      }

      signedCache.delete(authUid);
      notifyProfilePhotoChange(authUid, null);
    },
  };
}

/**
 * In-memory-only helper retained for unit tests / previews.
 */
export function createInMemoryProfilePhotoService(opts?: {
  createUrl?: (blob: Blob) => string;
  revokeUrl?: (url: string) => void;
}): ProfilePhotoService {
  const store = new Map<string, { url: string; blob: Blob }>();
  const createUrl = opts?.createUrl ?? ((blob: Blob) =>
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '');
  const revokeUrl = opts?.revokeUrl ?? ((url: string) => {
    if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  });

  return {
    async getUrl(authUid: string): Promise<string | null> {
      return store.get(authUid)?.url ?? null;
    },
    async upload(authUid: string, blob: Blob, onProgress?: (percent: number) => void): Promise<string> {
      onProgress?.(35);
      const prev = store.get(authUid);
      const nextUrl = createUrl(blob);
      if (prev && prev.url !== nextUrl) revokeUrl(prev.url);
      store.set(authUid, { url: nextUrl, blob });
      onProgress?.(100);
      return nextUrl;
    },
    async remove(authUid: string): Promise<void> {
      const prev = store.get(authUid);
      if (prev) {
        revokeUrl(prev.url);
        store.delete(authUid);
      }
    },
  };
}

export const profilePhotoService: ProfilePhotoService = createSupabaseProfilePhotoService(supabase);
