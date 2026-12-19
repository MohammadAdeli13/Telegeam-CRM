import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { BottomSheet } from '@/shared/ui/bottom-sheet';

/**
 * ADR-0004 §3.3.1 + V-4 — `BottomSheet` contract.
 *
 * The overlay mechanics (scroll lock, Escape, BackButton, focus) are covered by
 * `overlay-behaviour.test.tsx`; this suite asserts the sheet's own rendered
 * semantics, dismissal matrix and the labelled close controls.
 */
const CLOSE_LABEL = 'بستن';

function renderSheet(props: Partial<Parameters<typeof BottomSheet>[0]> = {}) {
  return render(
    <BottomSheet open onClose={vi.fn()} title="تغییر واحد پول" {...props}>
      <p>بدنه شیت</p>
    </BottomSheet>,
  );
}

describe('BottomSheet', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('renders a modal dialog wired to its title and description', () => {
    renderSheet({ description: 'قیمت همه محصولات تبدیل می‌شود.' });

    const dialog = screen.getByRole('dialog', { name: 'تغییر واحد پول' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('قیمت همه محصولات تبدیل می‌شود.');

    const heading = screen.getByRole('heading', { level: 2, name: 'تغییر واحد پول' });
    expect(dialog).toHaveAttribute('aria-labelledby', heading.id);
    expect(screen.getByText('بدنه شیت')).toBeInTheDocument();
  });

  it('omits aria-describedby when no description is given', () => {
    renderSheet();
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-describedby');
  });

  it('keeps the header borderless unless the caller asks for a divider (v0.5.0 item 7)', () => {
    const { unmount } = renderSheet();
    const plainHeading = screen.getByRole('heading', { level: 2 });
    // Every existing sheet keeps its border-free title block.
    expect(plainHeading.closest('[class~="border-b"]')).toBeNull();
    unmount();

    // Only the sheet that puts its first field straight under the title opts in.
    renderSheet({ headerClassName: 'border-b border-border' });
    const dividedHeading = screen.getByRole('heading', { level: 2 });
    const header = dividedHeading.closest('[class~="border-b"]') as HTMLElement | null;
    expect(header).not.toBeNull();
    expect(header?.className).toContain('border-border');
  });

  it('closes on a backdrop click only when dismissible', () => {
    const onClose = vi.fn();
    const { rerender } = renderSheet({ onClose });

    const backdrop = screen.getByRole('dialog').parentElement;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);

    const strictClose = vi.fn();
    rerender(
      <BottomSheet open onClose={strictClose} dismissible={false} title="تغییر واحد پول">
        <p>بدنه شیت</p>
      </BottomSheet>,
    );
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(strictClose).not.toHaveBeenCalled();
  });

  it('closes on Escape only when dismissible', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = renderSheet({ onClose });

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);

    const strictClose = vi.fn();
    rerender(
      <BottomSheet open onClose={strictClose} dismissible={false} title="تغییر واحد پول">
        <p>بدنه شیت</p>
      </BottomSheet>,
    );
    await user.keyboard('{Escape}');
    expect(strictClose).not.toHaveBeenCalled();
  });

  it('gives both close affordances an accessible name', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderSheet({ onClose });

    const closeControls = screen.getAllByRole('button', { name: CLOSE_LABEL });
    expect(closeControls).toHaveLength(2);
    // The drag handle is a real 44 px button, not a decorative div.
    expect(closeControls[0]).toHaveClass('min-h-11');

    await user.click(closeControls[1] as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing while closed', () => {
    render(
      <BottomSheet open={false} onClose={vi.fn()} title="تغییر واحد پول">
        <p>بدنه شیت</p>
      </BottomSheet>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('بدنه شیت')).not.toBeInTheDocument();
  });
});

describe('BottomSheet — scrim (P1-3) and scroll safety (P0-3)', () => {
  it('uses the same 55% black scrim as ModalDialog', () => {
    renderSheet();

    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    expect(backdrop.className).toContain('bg-black/55');
    expect(backdrop.className).not.toContain('bg-foreground/40');
  });

  it('keeps the footer a bordered sibling of the scroll region with bottom room (P0-3)', () => {
    renderSheet({ footer: <button type="button">ذخیره</button> });

    const dialog = screen.getByRole('dialog');
    const footer = screen.getByRole('button', { name: 'ذخیره' }).parentElement as HTMLElement;
    // The submit bar is a SIBLING of the scroller — never inside it — so the
    // last field can scroll fully into view without ever sliding behind it.
    expect(footer.previousElementSibling).not.toBeNull();
    const scroller = footer.previousElementSibling as HTMLElement;
    expect(scroller.contains(footer)).toBe(false);
    expect(dialog.contains(scroller)).toBe(true);

    // The scroll region carries safe bottom padding above the footer boundary.
    expect(scroller.className).toContain('overflow-y-auto');
    expect(scroller.className).toContain('overscroll-contain');
    expect(scroller.className).toMatch(/pb-\d/);
    // The footer keeps a visible boundary and the safe-area inset.
    expect(footer.className).toContain('border-t');
    expect(footer.className).toContain('max(0.75rem,var(--app-safe-bottom))');
    expect(dialog).toHaveClass('pb-0');

    // dvh sizing is preserved.
    expect(dialog.className).toContain('max-h-[70dvh]');
  });

  it('keeps the tall variant on 85dvh with the same footer structure', () => {
    renderSheet({ size: 'tall', footer: <button type="button">ذخیره</button> });

    expect(screen.getByRole('dialog').className).toContain('max-h-[85dvh]');
    const footer = screen.getByRole('button', { name: 'ذخیره' }).parentElement as HTMLElement;
    expect(footer.previousElementSibling).toHaveClass('overflow-y-auto');
  });
});

/** Safe-area plumbing: the sheet — never its caller — owns the bottom floor. */
describe('BottomSheet safe area (v0.3.0-b6)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('pads the body from the safe-area token when there is no footer', () => {
    renderSheet();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('pb-[max(0.5rem,var(--app-safe-bottom))]');
    expect(dialog.className).not.toContain('pb-2');
  });

  it('gives the footer exactly one bottom floor and no second copy on the body', () => {
    renderSheet({ footer: <button type="button">تأیید</button> });
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('pb-0');
    expect(dialog.className).not.toContain('var(--app-safe-bottom)');

    const footer = screen.getByRole('button', { name: 'تأیید' }).parentElement!;
    expect(footer.className).toContain('pb-[max(0.75rem,var(--app-safe-bottom))]');
    // The caller must not add a second inset of its own.
    expect(footer.className.match(/app-safe-bottom/g) ?? []).toHaveLength(1);
  });
});

/**
 * v0.8.1 §D1 — the sheet is bottom-anchored, so a top safe-area inset is dead
 * space above the drag handle (visible on the invite-colleague and variants
 * sheets). The panel starts at its own top edge, the close button rides that real
 * top (`top-3`), and the bottom floor is untouched.
 */
describe('BottomSheet top edge (v0.8.1 §D1)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('drops the top safe-area padding and anchors the close button to the real top', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderSheet({ onClose });

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).not.toContain('app-safe-top');
    expect(dialog.className).not.toContain('pt-[');

    const closeButton = screen
      .getAllByRole('button', { name: CLOSE_LABEL })
      .find((button) => button.className.includes('top-3')) as HTMLElement | undefined;
    expect(closeButton).toBeDefined();
    expect(closeButton?.className).toContain('end-3');
    expect(closeButton?.className).not.toContain('app-safe-top');
    // Still a ≥44px target, still labelled, still wired to onClose.
    expect(closeButton).toHaveClass('size-11', 'min-h-11');
    await user.click(closeButton as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);

    // The drag handle keeps its 44px row and the bottom floor stays on the panel.
    const handle = screen.getAllByRole('button', { name: CLOSE_LABEL })[0] as HTMLElement;
    expect(handle).toHaveClass('min-h-11');
    expect(dialog.className).toContain('pb-[max(0.5rem,var(--app-safe-bottom))]');
  });
});
