/**
 * Profile photo service abstraction (in-memory stub for Profile v3).
 *
 * NO Supabase Storage bucket, table column, or localStorage persistence is used yet.
 * When storage is connected later, replace the default stub export with an adapter
 * implementing the exact same `ProfilePhotoService` interface:
 *   - getUrl(employeeKey: string): Promise<string | null>
 *   - upload(employeeKey: string, blob: Blob): Promise<string>
 *   - remove(employeeKey: string): Promise<void>
 */

export const PROFILE_PHOTO_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const PROFILE_PHOTO_SIZE = 512;
export const PROFILE_PHOTO_ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export interface ProfilePhotoService {
  /** Returns the current display URL for the employee's photo, or null if none exists. */
  getUrl(employeeKey: string): Promise<string | null>;
  /** Uploads a cropped 512x512 JPEG/WebP blob and returns its display URL. */
  upload(employeeKey: string, blob: Blob): Promise<string>;
  /** Removes the employee's current profile photo. */
  remove(employeeKey: string): Promise<void>;
}

/** True only when a real persistent storage backend is plugged in. */
export const isProfilePhotoStorageConnected = false;

export type FileValidationResult =
  | { ok: true }
  | { ok: false; message: string };

const ALLOWED_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

/**
 * Validates that a chosen file is JPG, PNG, or WebP and at most 5 MB.
 * Never reads or logs file names with personal paths or EXIF contents.
 */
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

  if (file.size > PROFILE_PHOTO_MAX_BYTES) {
    return {
      ok: false,
      message: 'Image must be 5 MB or smaller.',
    };
  }

  return { ok: true };
}

export interface CropSourceRect {
  sx: number;
  sy: number;
  sWidth: number;
  sHeight: number;
}

/**
 * Computes the square source crop rectangle in natural image pixels that maps
 * cleanly to the round crop viewport for a given zoom (`>= 1`) and drag offset.
 */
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

  // Base scale covers the square viewport completely ("object-fit: cover").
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
 * Draws the cropped region onto a fresh 512x512 canvas and re-encodes as JPEG
 * (or WebP fallback), which strips all EXIF / GPS location metadata and avoids
 * keeping the original image bytes.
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
  mimeType?: 'image/jpeg' | 'image/webp';
  quality?: number;
  createCanvas?: (size: number) => HTMLCanvasElement;
}): Promise<Blob> {
  const size = params.outputSize ?? PROFILE_PHOTO_SIZE;
  const mimeType = params.mimeType ?? 'image/jpeg';
  const quality = params.quality ?? 0.9;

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

  return new Promise<Blob>((resolve, reject) => {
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
}

function defaultCreateObjectUrl(blob: Blob): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(blob);
  }
  return '';
}

function defaultRevokeObjectUrl(url: string): void {
  if (
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

/**
 * In-memory-only stub. Never touches localStorage, sessionStorage, IndexedDB,
 * cookies, or network storage. Photos reset cleanly when the page reloads.
 */
export function createInMemoryProfilePhotoService(opts?: {
  createUrl?: (blob: Blob) => string;
  revokeUrl?: (url: string) => void;
}): ProfilePhotoService {
  const store = new Map<string, { url: string; blob: Blob }>();
  const createUrl = opts?.createUrl ?? defaultCreateObjectUrl;
  const revokeUrl = opts?.revokeUrl ?? defaultRevokeObjectUrl;

  return {
    async getUrl(employeeKey: string): Promise<string | null> {
      return store.get(employeeKey)?.url ?? null;
    },

    async upload(employeeKey: string, blob: Blob): Promise<string> {
      const prev = store.get(employeeKey);
      const nextUrl = createUrl(blob);
      if (prev && prev.url !== nextUrl) {
        revokeUrl(prev.url);
      }
      store.set(employeeKey, { url: nextUrl, blob });
      return nextUrl;
    },

    async remove(employeeKey: string): Promise<void> {
      const prev = store.get(employeeKey);
      if (prev) {
        revokeUrl(prev.url);
        store.delete(employeeKey);
      }
    },
  };
}

export const profilePhotoService: ProfilePhotoService = createInMemoryProfilePhotoService();
