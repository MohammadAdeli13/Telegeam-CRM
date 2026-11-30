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
