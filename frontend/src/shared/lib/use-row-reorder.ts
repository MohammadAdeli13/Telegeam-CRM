import { useCallback, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

/**
 * Pointer-driven row reordering (FR-16 / ADR-0009 §2.1).
 *
 * Why not HTML5 drag & drop: `draggable` has no touch support in any mobile
 * browser (Telegram's WebViews included), so a touch user could never reorder a
 * specification row. This hook uses the Pointer Events that both inputs share:
 *
 *  - `pointerdown` on a handle captures that pointer (`setPointerCapture`), so
 *    every later `pointermove` is delivered to the handle even when the finger
 *    slides over another row;
 *  - `pointermove` compares the pointer's `clientY` with the midpoint of every
 *    row (`getBoundingClientRect`) and moves the dragged row as soon as the
 *    pointer crosses a sibling's middle — the row follows the pointer instead of
 *    jumping after a distance threshold;
 *  - `pointerup` / `pointercancel` release the capture.
 *
 * Scrolling stays native everywhere else: `touch-action: none` is applied to
 * the handle only (via the props this hook returns), never to the list, so a
 * vertical swipe that starts on a row's field keeps scrolling the sheet.
 *
 * The hook never owns the rows — the caller applies `onMove(from, to)` to its own
 * array, which keeps the displayed order and the submitted order the same array.
 * Fewer than two rows makes every handler a no-op.
 */
export interface RowReorderOptions {
  /** The current number of rows; below two the hook does nothing. */
  count: number;
  /** Move the row at `from` to `to`. The caller mutates its own state. */
  onMove: (from: number, to: number) => void;
  /** Selector for one row element inside the container (default `[data-reorder-row]`). */
  rowSelector?: string;
}

export interface RowReorderHandleProps {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  style: CSSProperties;
}

const DEFAULT_ROW_SELECTOR = '[data-reorder-row]';

export function useRowReorder({
  count,
  onMove,
  rowSelector = DEFAULT_ROW_SELECTOR,
}: RowReorderOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number | null; index: number } | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

  // Handler identity must stay stable across renders (a re-created `onMove`
  // closure while a drag is in flight would be stale mid-gesture).
  const countRef = useRef(count);
  countRef.current = count;
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  const getHandleProps = useCallback(
    (index: number): RowReorderHandleProps => {
      const release = (event: PointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || (drag.pointerId !== null && typeof event.pointerId === 'number' && event.pointerId !== drag.pointerId)) return;
        dragRef.current = null;
        setDraggingIndex(null);
        const handle = event.currentTarget;
        if (drag?.pointerId != null && typeof handle.releasePointerCapture === 'function') {
          try {
            handle.releasePointerCapture(drag.pointerId);
          } catch {
            // The capture was already released (or never granted): nothing to undo.
          }
        }
      };

      return {
        // Only the handle opts out of native panning, so the sheet still scrolls
        // when the gesture starts anywhere else in the row.
        style: { touchAction: 'none' },
        onPointerDown: (event) => {
          if (countRef.current < 2 || dragRef.current !== null) {
            return;
          }
          // Primary button only; `button` is undefined on synthesised events.
          if (event.button > 0) {
            return;
          }
          if (event.isPrimary === false) {
            return;
          }
          const handle = event.currentTarget;
          const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
          if (pointerId !== null && typeof handle.setPointerCapture === 'function') {
            try {
              handle.setPointerCapture(pointerId);
            } catch {
              // Unsupported (jsdom) or already-captured pointer: the move handler
              // still receives events as long as the finger stays on the handle.
            }
          }
          // Stop the browser from starting a text selection or a native image drag.
          event.preventDefault();
          dragRef.current = { pointerId, index };
          setDraggingIndex(index);
        },
        onPointerMove: (event) => {
          const drag = dragRef.current;
          if (!drag || !containerRef.current) {
            return;
          }
          if (
            drag.pointerId !== null &&
            typeof event.pointerId === 'number' &&
            event.pointerId !== drag.pointerId
          ) {
            return;
          }

          const rows = Array.from(
            containerRef.current.querySelectorAll<HTMLElement>(rowSelector),
          );
          if (rows.length < 2) {
            return;
          }

          // The row the pointer belongs to: the first one whose vertical midpoint
          // is still below the pointer. Past the last midpoint the row travels to
          // the end.
          let target = rows.length - 1;
          for (const [position, row] of rows.entries()) {
            const rect = row.getBoundingClientRect();
            const middle = rect.top + rect.height / 2;
            if (event.clientY < middle) {
              target = position;
              break;
            }
          }

          if (target === drag.index) {
            return;
          }
          const from = drag.index;
          drag.index = target;
          setDraggingIndex(target);
          onMoveRef.current(from, target);
        },
        onPointerUp: release,
        onPointerCancel: release,
      };
    },
    [rowSelector],
  );

  return { containerRef, getHandleProps, draggingIndex };
}

/** Array move used by every reorder consumer — one implementation, one behaviour. */
export function moveRow<T>(rows: readonly T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= rows.length ||
    to >= rows.length
  ) {
    return [...rows];
  }
  const next = [...rows];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) {
    return next;
  }
  next.splice(to, 0, moved);
  return next;
}
