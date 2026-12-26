import { useRef, type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useOverlayBehaviour } from '@/shared/ui/overlay-behaviour';

/**
 * ADR-0004 §3.4 O-1…O-9 — overlay arbiter contract.
 *
 * `pushTelegramBackButton` is mocked so the test can count registrations without
 * touching the Mini App bridge; everything else (scroll lock, Escape, focus) runs
 * against the real hook.
 */
const { pushBackMock } = vi.hoisted(() => ({
  pushBackMock: vi.fn((_handler: () => void) => vi.fn()),
}));

vi.mock('@/shared/lib/telegram', () => ({
  pushTelegramBackButton: (handler: () => void) => pushBackMock(handler),
}));

interface OverlayProps {
  open: boolean;
  onClose: () => void;
  dismissible?: boolean;
  label?: string;
  children?: ReactNode;
}

function Overlay({ open, onClose, dismissible, label = 'overlay', children }: OverlayProps) {
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);
  const { overlayCount, containerRef } = useOverlayBehaviour({
    open,
    onClose,
    dismissible,
    initialFocusRef,
  });

  if (!open) {
    return null;
  }

  return (
    <div ref={containerRef} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
      <button type="button" ref={initialFocusRef}>
        first
      </button>
      {children}
      <button type="button">last</button>
      <output data-testid={`count-${label}`}>{overlayCount}</output>
    </div>
  );
}

function rootOverflow(): string {
  return document.documentElement.style.overflow;
}

describe('ADR-0004 §3.4 overlay behaviour', () => {
  beforeEach(() => {
    pushBackMock.mockClear();
    document.documentElement.style.overflow = '';
    document.body.style.overscrollBehavior = '';
  });

  describe('O-2 refcounted scroll lock', () => {
    it('locks document scrolling on 0 → 1 and restores the captured value on 1 → 0', () => {
      document.documentElement.style.overflow = 'scroll';
      const { rerender } = render(<Overlay open onClose={vi.fn()} />);

      expect(rootOverflow()).toBe('hidden');
      expect(document.body.style.overscrollBehavior).toBe('contain');

      rerender(<Overlay open={false} onClose={vi.fn()} />);

      expect(rootOverflow()).toBe('scroll');
      expect(document.body.style.overscrollBehavior).toBe('');
    });

    it('does not re-capture and keeps the page locked while a nested overlay is open', () => {
      document.documentElement.style.overflow = 'clip';
      const { rerender } = render(
        <>
          <Overlay open label="A" onClose={vi.fn()} />
          <Overlay open={false} label="B" onClose={vi.fn()} />
        </>,
      );

      expect(rootOverflow()).toBe('hidden');
      expect(screen.getByTestId('count-A')).toHaveTextContent('1');

      // B opens on top of A: no second capture, count 2.
      rerender(
        <>
          <Overlay open label="A" onClose={vi.fn()} />
          <Overlay open label="B" onClose={vi.fn()} />
        </>,
      );
      expect(rootOverflow()).toBe('hidden');
      expect(screen.getByTestId('count-A')).toHaveTextContent('2');

      // A closes while B stays open: the outermost lock must survive (naive per-instance
      // restore would put the page back to 'clip' here and left it scrollable).
      rerender(
        <>
          <Overlay open={false} label="A" onClose={vi.fn()} />
          <Overlay open label="B" onClose={vi.fn()} />
        </>,
      );
      expect(rootOverflow()).toBe('hidden');

      // Last overlay closes: the value captured at 0 → 1 comes back.
      rerender(
        <>
          <Overlay open={false} label="A" onClose={vi.fn()} />
          <Overlay open={false} label="B" onClose={vi.fn()} />
        </>,
      );
      expect(rootOverflow()).toBe('clip');
    });

    it('restores the document when the overlay unmounts without a close event', () => {
      const { unmount } = render(<Overlay open onClose={vi.fn()} />);
      expect(rootOverflow()).toBe('hidden');

      unmount();
      expect(rootOverflow()).toBe('');
    });
  });

  describe('O-6 Escape handling', () => {
    it('registers exactly one Escape listener per open overlay and closes once', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const addSpy = vi.spyOn(window, 'addEventListener');

      render(<Overlay open onClose={onClose} />);

      const escapeListeners = addSpy.mock.calls.filter(([type]) => type === 'keydown');
      expect(escapeListeners).toHaveLength(1);

      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);

      addSpy.mockRestore();
    });

    it('closes only the topmost nested overlay on Escape (S5-04)', async () => {
      const user = userEvent.setup();
      const parentClose = vi.fn();
      const childClose = vi.fn();
      render(
        <Overlay open label="parent" onClose={parentClose}>
          <Overlay open label="child" onClose={childClose} />
        </Overlay>,
      );
      await user.keyboard('{Escape}');
      expect(childClose).toHaveBeenCalledTimes(1);
      expect(parentClose).not.toHaveBeenCalled();
    });

    it('ignores Escape when dismissible is false', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();

      render(<Overlay open onClose={onClose} dismissible={false} />);
      await user.keyboard('{Escape}');

      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('O-3 / O-4 BackButton arbitration', () => {
    it('registers exactly one BackButton entry per open after mount', () => {
      render(<Overlay open onClose={vi.fn()} />);

      expect(pushBackMock).toHaveBeenCalledTimes(1);
    });

    it('never re-registers on a re-render with a new onClose identity', () => {
      const { rerender } = render(<Overlay open onClose={() => undefined} />);
      expect(pushBackMock).toHaveBeenCalledTimes(1);

      rerender(<Overlay open onClose={() => undefined} />);
      rerender(<Overlay open onClose={() => undefined} />);

      expect(pushBackMock).toHaveBeenCalledTimes(1);
    });

    it('invokes the latest onClose when Telegram reports a Back press', () => {
      const first = vi.fn();
      const second = vi.fn();
      const { rerender } = render(<Overlay open onClose={first} />);

      const handler = pushBackMock.mock.calls[0]?.[0];
      expect(handler).toBeTypeOf('function');

      rerender(<Overlay open onClose={second} />);
      expect(pushBackMock).toHaveBeenCalledTimes(1);

      handler?.();

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });

    it('registers again only when the overlay is reopened', () => {
      const { rerender } = render(<Overlay open onClose={vi.fn()} />);
      expect(pushBackMock).toHaveBeenCalledTimes(1);

      rerender(<Overlay open={false} onClose={vi.fn()} />);
      expect(pushBackMock).toHaveBeenCalledTimes(1);

      rerender(<Overlay open onClose={vi.fn()} />);
      expect(pushBackMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('O-7 focus management', () => {
    it('moves focus into the overlay and returns it to the opener on close', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();

      const { rerender } = render(
        <>
          <button type="button">opener</button>
          <Overlay open={false} onClose={onClose} />
        </>,
      );

      const opener = screen.getByRole('button', { name: 'opener' });
      await user.click(opener);
      expect(opener).toHaveFocus();

      // `user.click` does not open anything here; drive the overlay state directly.
      rerender(
        <>
          <button type="button">opener</button>
          <Overlay open onClose={onClose} />
        </>,
      );

      expect(screen.getByRole('button', { name: 'first' })).toHaveFocus();

      rerender(
        <>
          <button type="button">opener</button>
          <Overlay open={false} onClose={onClose} />
        </>,
      );

      expect(opener).toHaveFocus();
    });

    it('traps Tab and Shift+Tab inside the overlay', async () => {
      const user = userEvent.setup();
      render(<Overlay open onClose={vi.fn()} />);

      const first = screen.getByRole('button', { name: 'first' });
      const last = screen.getByRole('button', { name: 'last' });

      last.focus();
      await user.tab();
      expect(first).toHaveFocus();

      first.focus();
      await user.tab({ shift: true });
      expect(last).toHaveFocus();
    });
  });

  describe('O-5 / useOverlayCount', () => {
    it('reports the number of open overlays', () => {
      const { rerender } = render(
        <>
          <Overlay open label="A" onClose={vi.fn()} />
          <Overlay open={false} label="B" onClose={vi.fn()} />
        </>,
      );
      expect(screen.getByTestId('count-A')).toHaveTextContent('1');

      rerender(
        <>
          <Overlay open label="A" onClose={vi.fn()} />
          <Overlay open label="B" onClose={vi.fn()} />
        </>,
      );
      expect(screen.getByTestId('count-A')).toHaveTextContent('2');
    });
  });
});
