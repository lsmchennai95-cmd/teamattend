import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAppRefresh } from '@/hooks/useAppRefresh';
import { isAppUserBusy } from '@/services/pwa/appUpdateStore';

const TRIGGER_THRESHOLD_PX = 70;
const MAX_PULL_PX = 108;

function applyRubberBandResistance(rawDy: number): number {
  if (rawDy <= 0) return 0;
  const resisted = rawDy <= 85 ? rawDy * 0.85 : 72 + (rawDy - 85) * 0.25;
  return Math.min(MAX_PULL_PX, resisted);
}

function isAtPageTop(el: HTMLElement | null): boolean {
  if (typeof window === 'undefined') return false;
  const docTop = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  const elTop = el ? el.scrollTop : 0;
  return docTop <= 0 && elTop <= 0;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Touch-only pull-to-refresh container for mobile Employee views (Home, Attendance, Leave).
 * Blocked when scrolled down, when any modal/sheet/form is active, or when reduced motion is enabled.
 */
export function PullToRefresh({
  onRefresh,
  className = '',
  children,
}: {
  onRefresh: () => Promise<void> | void;
  className?: string;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { isRefreshing, statusText, refresh } = useAppRefresh(onRefresh);
  const [pullY, setPullY] = useState(0);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    pullY: number;
  }>({ active: false, startX: 0, startY: 0, pullY: 0 });

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const isRefreshingRef = useRef(isRefreshing);
  isRefreshingRef.current = isRefreshing;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;

    const resetDrag = () => {
      dragRef.current.active = false;
      dragRef.current.pullY = 0;
      setPullY(0);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (prefersReducedMotion()) return;
      if (e.touches.length !== 1) return;
      if (isRefreshingRef.current || isAppUserBusy()) return;
      if (!isAtPageTop(el)) return;

      const touch = e.touches[0];
      dragRef.current = {
        active: true,
        startX: touch.clientX,
        startY: touch.clientY,
        pullY: 0,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag.active) return;
      if (e.touches.length !== 1 || isAppUserBusy()) {
        resetDrag();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - drag.startX;
      const dy = touch.clientY - drag.startY;

      if (dy <= 0 || !isAtPageTop(el)) {
        resetDrag();
        return;
      }

      if (drag.pullY === 0 && Math.abs(dx) > Math.abs(dy)) {
        resetDrag();
        return;
      }

      if (dy < 6 && drag.pullY === 0) return;

      const resisted = applyRubberBandResistance(dy);
      drag.pullY = resisted;
      setPullY(resisted);

      if (e.cancelable) {
        e.preventDefault();
      }
    };

    const onTouchEnd = () => {
      const drag = dragRef.current;
      if (!drag.active) return;
      const releasedPull = drag.pullY;
      resetDrag();

      if (releasedPull >= TRIGGER_THRESHOLD_PX && !isAppUserBusy() && !isRefreshingRef.current) {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(10);
          }
        } catch {
          // Ignore unsupported vibrate errors
        }
        void refreshRef.current('pull');
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  const visibleIndicator = pullY > 6 || isRefreshing;
  const readyToTrigger = pullY >= TRIGGER_THRESHOLD_PX;
  const progress = Math.min(1, pullY / TRIGGER_THRESHOLD_PX);
  const indicatorTopOffset = isRefreshing ? 18 : Math.max(0, Math.round(pullY * 0.72));
  const contentShift = pullY > 0 ? Math.round(pullY * 0.42) : 0;

  return (
    <div ref={rootRef} className={`m-ptr-root${className ? ` ${className}` : ''}`}>
      {visibleIndicator && (
        <div
          className={`m-ptr-indicator${isRefreshing ? ' is-refreshing' : ''}${readyToTrigger ? ' is-ready' : ''}`}
          style={{
            transform: `translate3d(-50%, ${indicatorTopOffset}px, 0)`,
            opacity: isRefreshing ? 1 : Math.min(1, Math.max(0.25, progress)),
          }}
          aria-hidden={!isRefreshing}
        >
          <span
            className={`m-ptr-spinner-circle${isRefreshing ? ' is-spinning' : ''}`}
            style={!isRefreshing ? { transform: `rotate(${Math.round(progress * 260)}deg)` } : undefined}
          >
            <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
          </span>
          {isRefreshing && <span className="m-ptr-status-text">{statusText || 'Updating…'}</span>}
        </div>
      )}

      <div
        className="m-ptr-content"
        style={contentShift > 0 ? { transform: `translate3d(0, ${contentShift}px, 0)` } : undefined}
      >
        {children}
      </div>
    </div>
  );
}
