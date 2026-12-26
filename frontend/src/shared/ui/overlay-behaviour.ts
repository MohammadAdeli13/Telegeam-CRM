import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { pushTelegramBackButton } from '@/shared/lib/telegram';

/**
 * ADR-0004 §3.4 — one overlay arbiter.
 *
 * O-1: exactly one `useOverlayBehaviour` instance per overlay instance. It owns the
 *      refcounted scroll lock, the Escape listener, the BackButton registration and
 *      focus save/restore. No component may add its own keydown/scroll-lock/BackButton
 *      code.
 * O-2: the scroll lock is refcounted in the module, never per instance, so a nested
 *      overlay can never restore a captured `'hidden'` and leave the page stuck.
 * O-3: exactly one BackButton entry per open; `onClose` is read from a ref so a
 *      re-render never re-registers (a second entry would make one Back close two).
 * O-6: Escape only when `dismissible`.
 * O-7: focus is saved at open, trapped with Tab/Shift+Tab, and restored on close.
 */

/** Number of overlays currently holding the lock, i.e. the number currently open. */
let lockCount = 0;
/** S5-04 — open overlays in mount order; only the last (topmost) handles Escape/Tab. */
const overlayStack: Array<RefObject<HTMLElement | null>> = [];
function isTopmost(entry: RefObject<HTMLElement | null>): boolean {
  const el = entry.current;
  if (!el) return overlayStack.at(-1) === entry;
  return overlayStack.every((other) => {
    const otherEl = other.current;
    if (other === entry || !otherEl) return true;
    if (el.contains(otherEl)) return false;
    if (otherEl.contains(el)) return true;
    return !(el.compareDocumentPosition(otherEl) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
}
let savedRootOverflow = '';
let savedBodyOverscroll = '';

const countListeners = new Set<() => void>();

function notifyCountListeners(): void {
  for (const listener of countListeners) {
    listener();
  }
}

function subscribeCount(listener: () => void): () => void {
  countListeners.add(listener);
  return () => {
    countListeners.delete(listener);
  };
}

function getCountSnapshot(): number {
  return lockCount;
}

function acquireScrollLock(): void {
  if (typeof document === 'undefined') {
    return;
  }

  lockCount += 1;

  if (lockCount > 1) {
    // A nested overlay: the outermost one already captured and locked the document.
    notifyCountListeners();
    return;
  }

  const root = document.documentElement;
  const body = document.body;
  savedRootOverflow = root.style.overflow;
  savedBodyOverscroll = body.style.overscrollBehavior;
  root.style.overflow = 'hidden';
  body.style.overscrollBehavior = 'contain';
  notifyCountListeners();
}

function releaseScrollLock(): void {
  if (typeof document === 'undefined') {
    return;
  }

  lockCount = Math.max(0, lockCount - 1);

  if (lockCount > 0) {
    notifyCountListeners();
    return;
  }

  // Restore only the values captured by the 0 -> 1 transition (O-2, O-8).
  document.documentElement.style.overflow = savedRootOverflow;
  document.body.style.overscrollBehavior = savedBodyOverscroll;
  savedRootOverflow = '';
  savedBodyOverscroll = '';
  notifyCountListeners();
}

/**
 * Read-only overlay depth, for `StickyActionBar` / O-5. A component that adopts
 * `MainButton` must hide it while this is greater than 0.
 */
export function useOverlayCount(): number {
  return useSyncExternalStore(subscribeCount, getCountSnapshot, getCountSnapshot);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'audio[controls]',
  'video[controls]',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true',
  );
}

export interface OverlayBehaviourOptions {
  open: boolean;
  onClose: () => void;
  /** Default `true`. When `false`, Escape is ignored and the overlay must expose a close control. */
  dismissible?: boolean;
  /**
   * Element that receives focus on open. Defaults to the overlay container.
   *
   * Typed `RefObject<HTMLElement | null>` rather than the ADR's `RefObject<HTMLElement>`:
   * React 19's `useRef<HTMLElement>(null)` returns `RefObject<HTMLElement | null>`, so the
   * stricter type would reject every real caller ref.
   */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

export interface OverlayBehaviour {
  /** Number of overlays currently open (1 for a single overlay). */
  overlayCount: number;
  /** Attach to the `role="dialog"` element. Focus is trapped inside it. */
  containerRef: RefObject<HTMLDivElement | null>;
}

export function useOverlayBehaviour({
  open,
  onClose,
  dismissible = true,
  initialFocusRef,
}: OverlayBehaviourOptions): OverlayBehaviour {
  const overlayCount = useOverlayCount();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const initialFocusRefRef = useRef(initialFocusRef);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const stackEntryRef = useRef<RefObject<HTMLElement | null>>(containerRef);
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  // Keep the latest callbacks reachable without making them effect dependencies:
  // a new `onClose` identity is the normal case in React and must not re-register
  // the BackButton or the Escape listener (O-3).
  useEffect(() => {
    onCloseRef.current = onClose;
    initialFocusRefRef.current = initialFocusRef;
  });

  // O-2 / O-8 — refcounted scroll lock, released by the outermost overlay only.
  useEffect(() => {
    if (!open) {
      return;
    }
    const entry = stackEntryRef.current;
    overlayStack.push(entry);
    acquireScrollLock();
    return () => {
      const index = overlayStack.indexOf(entry);
      if (index >= 0) overlayStack.splice(index, 1);
      releaseScrollLock();
    };
  }, [open]);

  // O-3 / O-4 — one BackButton entry per open, LIFO ordering comes from the stack.
  useEffect(() => {
    if (!open) {
      return;
    }
    return pushTelegramBackButton(() => {
      onCloseRef.current();
    });
  }, [open]);

  // O-6 — Escape closes only a dismissible overlay.
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        !dismissibleRef.current ||
        !isTopmost(stackEntryRef.current)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // O-7 — save focus on open, trap Tab/Shift+Tab, restore focus on close.
  useEffect(() => {
    if (!open) {
      return;
    }

    const active = document.activeElement;
    previouslyFocusedRef.current = active instanceof HTMLElement ? active : null;

    const focusTarget = initialFocusRefRef.current?.current ?? containerRef.current;
    focusTarget?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !isTopmost(stackEntryRef.current)) {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        return;
      }

      const current = document.activeElement;
      const inside = current instanceof Node && container.contains(current);

      if (event.shiftKey) {
        if (!inside || current === first) {
          event.preventDefault();
          last.focus();
        }
        return;
      }

      if (!inside || current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const previous = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (previous && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return { overlayCount, containerRef };
}
