import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAppRefresh } from '@/hooks/useAppRefresh';
import { isAppUserBusy } from '@/services/pwa/appUpdateStore';

const TRIGGER_THRESHOLD_PX = 70;
const PULL_ACTIVATE_THRESHOLD_PX = 14;
const MAX_PULL_PX = 108;

function applyRubberBandResistance(rawDy: number): number {
  if (rawDy <= 0) return 0;
  const resisted = rawDy <= 85 ? rawDy * 0.85 : 72 + (rawDy - 85) * 0.25;
  return Math.min(MAX_PULL_PX, resisted);
}

function getDocumentScrollTop(): number {
  if (typeof document === 'undefined') return 0;
  const se = document.scrollingElement;
  if (se) return se.scrollTop;
  return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
}

function isScrollableAncestorNotAtTop(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      if (node.scrollTop > 1) {
        const style = window.getComputedStyle(node);
        if (
          style.overflowY === 'auto' ||
          style.overflowY === 'scroll' ||
          style.overflowY === 'overlay' ||
          node === boundary
        ) {
          return true;
        }
      }
    }
    node = node.parentElement;
  }
  return false;
}

function isInteractiveTouchTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, option, dialog, [data-no-pull-refresh]'));
}

function isAtPageTop(el: HTMLElement | null, target: EventTarget | null): boolean {
  if (typeof window === 'undefined' || !el) return false;
  if (getDocumentScrollTop() > 1) return false;
  if (el.scrollTop > 1) return false;
  if (isScrollableAncestorNotAtTop(target, el)) return false;
  return true;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Touch-only pull-to-refresh container for mobile Employee views (Home, Attendance, Leave).
 * Uses passive touch listeners at rest so native Android Chrome scrolling never blocks,
 * attaches a temporary non-passive move listener only when pulling down from scrollTop === 0,
 * and calls preventDefault() only after pulling past a small activation threshold.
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
    pulling: boolean;
    startX: number;
    startY: number;
    pullY: number;
  }>({ active: false, pulling: false, startX: 0, startY: 0, pullY: 0 });

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const isRefreshingRef = useRef(isRefreshing);
  isRefreshingRef.current = isRefreshing;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;

    let moveAttached = false;

    const onTouchMove = (e: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag.active) {
        detachMove();
        return;
      }
      if (e.touches.length !== 1 || isAppUserBusy()) {
        resetDrag();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - drag.startX;
      const dy = touch.clientY - drag.startY;

      // User is scrolling down the page (finger moving up) or scrolled away from top: hand off to native scroll immediately.
      if (dy <= 0 || !isAtPageTop(el, e.target)) {
        resetDrag();
        return;
      }

      // Horizontal swipe (e.g. week view swipe or horizontal scroll): never hijack.
      if (!drag.pulling && Math.abs(dx) > Math.abs(dy) * 0.85) {
        resetDrag();
        return;
      }

      // Wait until the downward pull crosses the small activation threshold before calling preventDefault.
      if (!drag.pulling) {
        if (dy < PULL_ACTIVATE_THRESHOLD_PX) return;
        if (!e.cancelable) {
          // Browser already committed native scrolling/overscroll for this gesture.
          resetDrag();
          return;
        }
        drag.pulling = true;
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      const resisted = applyRubberBandResistance(dy - PULL_ACTIVATE_THRESHOLD_PX);
      drag.pullY = resisted;
      setPullY(resisted);
    };

    const detachMove = () => {
      if (!moveAttached) return;
      el.removeEventListener('touchmove', onTouchMove);
      moveAttached = false;
    };

    const resetDrag = () => {
      detachMove();
      dragRef.current.active = false;
      dragRef.current.pulling = false;
      dragRef.current.pullY = 0;
      setPullY(0);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (prefersReducedMotion()) return;
      if (e.touches.length !== 1) return;
      if (isRefreshingRef.current || isAppUserBusy()) return;
      if (isInteractiveTouchTarget(e.target)) return;
      if (!isAtPageTop(el, e.target)) return;

      const touch = e.touches[0];
      dragRef.current = {
        active: true,
        pulling: false,
        startX: touch.clientX,
        startY: touch.clientY,
        pullY: 0,
      };

      if (!moveAttached) {
        el.addEventListener('touchmove', onTouchMove, { passive: false });
        moveAttached = true;
      }
    };

    const onTouchEnd = () => {
      const drag = dragRef.current;
      if (!drag.active) {
        detachMove();
        return;
      }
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
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      detachMove();
      el.removeEventListener('touchstart', onTouchStart);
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
