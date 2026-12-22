import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { RefreshCcw, ZoomIn } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import {
  cropImageToSquareBlob,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_QUALITY_STEPS,
  PROFILE_PHOTO_SIZE,
  ProfilePhotoOutputTooLargeError,
} from '@/services/profile/profilePhoto.service';

export interface ProfilePhotoCropSheetProps {
  open: boolean;
  sourceUrl: string | null;
  onClose: () => void;
  onChooseAnother: () => void;
  onSaveCropped: (blob: Blob) => Promise<void> | void;
}

const VIEWPORT_SIZE = 240;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

export function ProfilePhotoCropSheet({
  open,
  sourceUrl,
  onClose,
  onChooseAnother,
  onSaveCropped,
}: ProfilePhotoCropSheetProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);

  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 512, h: 512 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);

  useEffect(() => {
    if (open) {
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setError(null);
      setCanRetry(false);
      pointersRef.current.clear();
      pinchStartRef.current = null;
    }
  }, [open, sourceUrl]);

  const clampOffset = useCallback(
    (nextX: number, nextY: number, z: number, size: { w: number; h: number }) => {
      const coverScale = Math.max(VIEWPORT_SIZE / Math.max(1, size.w), VIEWPORT_SIZE / Math.max(1, size.h));
      const scaledW = size.w * coverScale * z;
      const scaledH = size.h * coverScale * z;
      const maxX = Math.max(0, (scaledW - VIEWPORT_SIZE) / 2);
      const maxY = Math.max(0, (scaledH - VIEWPORT_SIZE) / 2);
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [],
  );

  const applyZoom = (nextZoomRaw: number) => {
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoomRaw));
    setZoom(nextZoom);
    setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom, naturalSize));
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchStartRef.current = {
        dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        zoom,
      };
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const prev = pointersRef.current.get(e.pointerId);
    if (!prev) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ratio = dist / pinchStartRef.current.dist;
      applyZoom(pinchStartRef.current.zoom * ratio);
      return;
    }

    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    setOffset((cur) => clampOffset(cur.x + dx, cur.y + dy, zoom, naturalSize));
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
  };

  const handleViewportKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 12;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setOffset((p) => clampOffset(p.x + step, p.y, zoom, naturalSize));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setOffset((p) => clampOffset(p.x - step, p.y, zoom, naturalSize));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOffset((p) => clampOffset(p.x, p.y + step, zoom, naturalSize));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOffset((p) => clampOffset(p.x, p.y - step, zoom, naturalSize));
    }
  };

  const handleSave = async () => {
    const img = imgRef.current;
    if (!img || !sourceUrl || saving) return;
    setSaving(true);
    setError(null);
    setCanRetry(false);
    try {
      const blob = await cropImageToSquareBlob({
        image: img,
        imageWidth: img.naturalWidth || naturalSize.w,
        imageHeight: img.naturalHeight || naturalSize.h,
        viewportSize: VIEWPORT_SIZE,
        zoom,
        offsetX: offset.x,
        offsetY: offset.y,
        outputSize: PROFILE_PHOTO_SIZE,
        mimeType: 'image/webp',
        qualitySteps: PROFILE_PHOTO_QUALITY_STEPS,
        maxBytes: PROFILE_PHOTO_MAX_BYTES,
      });
      await onSaveCropped(blob);
    } catch (err) {
      if (err instanceof ProfilePhotoOutputTooLargeError) {
        setError(err.message);
        setCanRetry(true);
      } else {
        setError('Could not crop this image. Please try another photo.');
        setCanRetry(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const coverScale = Math.max(
    VIEWPORT_SIZE / Math.max(1, naturalSize.w),
    VIEWPORT_SIZE / Math.max(1, naturalSize.h),
  );
  const displayW = naturalSize.w * coverScale * zoom;
  const displayH = naturalSize.h * coverScale * zoom;

  return (
    <BottomSheet
      open={open}
      title="Move and zoom"
      subtitle="Drag or pinch to center inside the circle"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="m-pill-btn"
            disabled={saving}
            onClick={onChooseAnother}
            data-testid="photo-crop-choose-another"
          >
            <RefreshCcw size={15} aria-hidden="true" />
            <span>Choose another</span>
          </button>
          <button
            type="button"
            className="m-pill-btn primary"
            disabled={saving || !sourceUrl}
            onClick={() => void handleSave()}
            data-testid="photo-crop-save"
          >
            <span>{saving ? 'Saving…' : 'Save'}</span>
          </button>
        </>
      }
    >
      <div className="ta-pf-crop-stack" data-testid="profile-photo-crop-sheet">
        <div
          className="ta-pf-crop-stage"
          role="application"
          tabIndex={0}
          aria-label="Photo crop area. Drag or use arrow keys to reposition."
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleViewportKeyDown}
        >
          <div className="ta-pf-crop-viewport">
            {sourceUrl && (
              <img
                ref={imgRef}
                src={sourceUrl}
                alt="Crop preview"
                draggable={false}
                className="ta-pf-crop-img"
                onLoad={(e) => {
                  const el = e.currentTarget;
                  if (el.naturalWidth && el.naturalHeight) {
                    setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                  }
                }}
                style={{
                  width: `${displayW}px`,
                  height: `${displayH}px`,
                  transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`,
                }}
              />
            )}
            <div className="ta-pf-crop-mask" aria-hidden="true" />
          </div>
        </div>

        <label className="ta-pf-zoom-row">
          <ZoomIn size={16} aria-hidden="true" />
          <span className="sr-only">Zoom photo</span>
          <input
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.05}
            value={zoom}
            aria-label="Zoom photo"
            onChange={(e) => applyZoom(Number(e.target.value))}
            data-testid="photo-crop-zoom-slider"
          />
          <span className="ta-pf-zoom-val">{zoom.toFixed(1)}×</span>
        </label>

        {error && (
          <Alert tone="error">
            <span>{error}</span>
            {canRetry && (
              <button
                type="button"
                className="m-pill-btn"
                style={{ marginLeft: 10 }}
                disabled={saving}
                onClick={() => void handleSave()}
                data-testid="photo-crop-retry"
              >
                Retry
              </button>
            )}
          </Alert>
        )}

        <p className="ta-pf-photo-note">Saved as 512×512 WebP with location data removed.</p>
      </div>
    </BottomSheet>
  );
}
