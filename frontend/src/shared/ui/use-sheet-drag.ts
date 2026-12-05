import {
  useCallback,
  useEffect,
  useRef,
  type TouchEvent as ReactTouchEvent,
} from 'react';

/**
 * W8-10b — swipe-down dismissal for the mobile sheet shape of `ModalDialog`.
 *
 * The sheet itself is the scroller (`overflow-y-auto max-h-[90dvh] overscroll-contain`),
 * so a gesture only starts while `scrollTop <= 0`: below that the native inner scroll
 * owns the touch and the popup can never close from it. While dragging down the sheet
 * follows the finger through an inline transform (no transition); on release it either
 * closes (more than `CLOSE_DISTANCE_PX`, or a real flick) or springs back to identity.
 *
 * Inline styles only — no Tailwind token, no stylesheet, no dependency — and touch
 * events only, so mouse and keyboard interaction is unaffected. Horizontal-dominant
 * gestures (a gallery swipe) and upward travel are handed back to native scrolling.
 */

const CLOSE_DISTANCE_PX = 70;
const CLOSE_VELOCITY_PX_PER_MS = 0.5;
/** A velocity window shorter than this is a frame artefact, never a flick. */
const MIN_VELOCITY_WINDOW_MS = 50;
/** Travel below this is still a tap; axis dominance is not decided yet. */
const DIRECTION_SLOP_PX = 8;
const SPRING_BACK_MS = 200;
/** A touch that starts on one of these belongs to the field, never to the sheet. */
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"]';

interface Gesture {
  startX: number;
  startY: number;
  lastY: number;
  startedAt: number;
  /** Horizontal-dominant or upward travel handed back to the native scroll. */
  aborted: boolean;
}

export interface SheetDragBinding {
  /** Spread on the scrolling sheet element (the inner `div`, never the scrim). */
  onTouchStart: (event: ReactTouchEvent<HTMLDivElement>) => void;
  onTouchMove: (event: ReactTouchEvent<HTMLDivElement>) => void;
  onTouchEnd: (event: ReactTouchEvent<HTMLDivElement>) => void;
  onTouchCancel: (event: ReactTouchEvent<HTMLDivElement>) => void;
}

function clearDragStyles(node: HTMLElement): void {
  node.style.removeProperty('transition');
  node.style.removeProperty('transform');
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function useSheetDrag({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): SheetDragBinding {
  const gestureRef = useRef<Gesture | null>(null);

  // A sample from an earlier open must never survive into the next one.
  useEffect(() => {
    if (!open) {
      gestureRef.current = null;
    }
  }, [open]);

  const settle = useCallback(
    (node: HTMLElement, gesture: Gesture) => {
      const dy = gesture.lastY - gesture.startY;
      const elapsed = Date.now() - gesture.startedAt;
      const velocity = elapsed >= MIN_VELOCITY_WINDOW_MS ? dy / elapsed : 0;

      if (!gesture.aborted && (dy > CLOSE_DISTANCE_PX || velocity > CLOSE_VELOCITY_PX_PER_MS)) {
        // The sheet is going away: drop the transform before the close re-render.
        clearDragStyles(node);
        onClose();
        return;
      }

      if (gesture.aborted || dy <= 0) {
        clearDragStyles(node);
        return;
      }

      // Spring back to identity, then drop the inline transition once it lands so the
      // sheet keeps no leftover animation state for the next gesture.
      if (prefersReducedMotion()) {
        clearDragStyles(node);
        return;
      }
      node.style.transition = `transform ${SPRING_BACK_MS}ms ease-out`;
      node.style.transform = '';
      node.addEventListener(
        'transitionend',
        () => {
          node.style.removeProperty('transition');
        },
        { once: true },
      );
    },
    [onClose],
  );

  const onTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    gestureRef.current = null;
    clearDragStyles(node);

    if (event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    // A gesture that starts on a field belongs to the field (caret drag / text
    // selection), not to the sheet — dismissing would throw away unsaved input.
    if (event.target instanceof Element && event.target.closest(EDITABLE_SELECTOR)) {
      return;
    }
    // Only a sheet scrolled to its very top may be dragged away; otherwise the
    // native inner scroll owns this touch and no dismiss can come out of it.
    if (node.scrollTop > 0) {
      return;
    }

    gestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      lastY: touch.clientY,
      startedAt: Date.now(),
      aborted: false,
    };
  };

  const onTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    const touch = event.touches[0];
    if (!gesture || !touch || gesture.aborted) {
      return;
    }

    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;

    if (Math.abs(dx) < DIRECTION_SLOP_PX && Math.abs(dy) < DIRECTION_SLOP_PX) {
      return;
    }

    // Horizontal-dominant: a swipe inside the content, never a dismiss.
    if (Math.abs(dx) > Math.abs(dy)) {
      gesture.aborted = true;
      clearDragStyles(event.currentTarget);
      return;
    }

    // Upwards: pass the rest of the gesture to the normal scroll.
    if (dy <= 0) {
      gesture.aborted = true;
      clearDragStyles(event.currentTarget);
      return;
    }

    gesture.lastY = touch.clientY;
    event.currentTarget.style.transition = 'none';
    event.currentTarget.style.transform = `translateY(${dy}px)`;
  };

  const onTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (!gesture) {
      return;
    }
    settle(event.currentTarget, gesture);
  };

  const onTouchCancel = (event: ReactTouchEvent<HTMLDivElement>) => {
    gestureRef.current = null;
    clearDragStyles(event.currentTarget);
  };

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}
