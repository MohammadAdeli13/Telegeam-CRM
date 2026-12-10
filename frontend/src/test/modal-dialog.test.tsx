import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { ModalDialog } from '@/shared/ui/dialog';

/**
 * W8-10 — the shared modal contract.
 *
 * 10a: the header row centres the title and the × on the same line (geometric proof
 *      lives in the Playwright audit; jsdom has no layout, so this suite pins the
 *      classes that make it true and the structure that keeps the description in the
 *      start-side column).
 * 10b: a downward swipe from `scrollTop <= 0` dismisses the sheet; a scrolled sheet,
 *      an upward drag and a horizontal-dominant gesture never do.
 */
const LONG_TITLE = 'مرور فیش پرداخت مشتری و تأیید نهایی سفارش';

function renderDialog({
  children,
  ...props
}: Partial<Parameters<typeof ModalDialog>[0]> = {}) {
  return render(
    <ModalDialog
      open
      title={LONG_TITLE}
      description="توضیح تکمیلی زیر عنوان"
      onClose={vi.fn()}
      {...props}
    >
      {children ?? <p>بدنه دیالوگ</p>}
    </ModalDialog>,
  );
}

function sheetOf(dialog: HTMLElement): HTMLElement {
  const sheet = dialog.firstElementChild;
  expect(sheet).not.toBeNull();
  return sheet as HTMLElement;
}

beforeEach(() => {
  setAppLanguage('fa');
});

describe('ModalDialog header (W8-10a)', () => {
  it('centres the title and the close control on one row and keeps the description in the start column', () => {
    renderDialog();

    const dialog = screen.getByRole('dialog', { name: LONG_TITLE });
    const title = within(dialog).getByRole('heading', { level: 2, name: LONG_TITLE });
    const description = within(dialog).getByText('توضیح تکمیلی زیر عنوان');
    const titleRow = title.parentElement as HTMLElement;
    const header = titleRow.parentElement?.parentElement as HTMLElement;

    // One header row: start side = title block, end side = the 44 px × box.
    expect(header.className).toContain('flex');
    expect(header.className).toContain('items-start');
    expect(header.className).toContain('justify-between');
    expect(header.className).toContain('gap-3');
    expect(header.className).toContain('border-b');
    expect(header.className).toContain('pb-3');
    expect(header.className).toContain('mb-4');

    // The title lives in a 44 px cross-axis-centred row: same height as the ×
    // button's own 44 px box, so both centre lines coincide even with a
    // description below the row.
    expect(titleRow.className).toContain('flex');
    expect(titleRow.className).toContain('items-center');
    expect(titleRow.className).toContain('min-h-11');

    // The × is a sibling of the title column with no vertical offset class of its
    // own, so its 44 px hit box is the only source of height and nothing shifts it.
    const close = within(header).getByRole('button', { name: 'بستن' });
    expect(close.className).toContain('shrink-0');
    for (const offset of ['self-start', 'mt-', 'mb-', 'translate-y', 'top-', 'bottom-']) {
      expect(close.className).not.toContain(offset);
    }

    // Description stays in the same start-side column, below the title row.
    expect(description.parentElement).toBe(titleRow.parentElement);
    expect(titleRow.compareDocumentPosition(description)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('lands initial focus on the dialog container, never on the first field', () => {
    renderDialog({
      children: (
        <>
          <label htmlFor="w8-field">مقدار</label>
          <input id="w8-field" />
        </>
      ),
    });

    const dialog = screen.getByRole('dialog', { name: LONG_TITLE });
    expect(dialog).toHaveFocus();
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement?.tagName).not.toBe('INPUT');
    expect(document.activeElement?.tagName).not.toBe('TEXTAREA');
  });
});

describe('ModalDialog scroll safety (P0-3)', () => {
  it('scrolls as one surface with safe bottom room and dvh sizing', () => {
    renderDialog();

    // The sheet itself is the scroll region (content + submit row travel
    // together, so a field can never hide behind a fixed submit button) and it
    // keeps real bottom padding plus the dvh cap.
    const sheet = sheetOf(screen.getByRole('dialog', { name: LONG_TITLE }));
    expect(sheet.className).toContain('overflow-y-auto');
    expect(sheet.className).toContain('overscroll-contain');
    expect(sheet.className).toContain('pb-[max(1.5rem,var(--app-safe-bottom))]');
    expect(sheet.className).toContain('max-h-[90dvh]');
    expect(sheet.className).not.toContain('100vh');
  });
});

describe('ModalDialog swipe-down dismissal (W8-10b)', () => {
  function renderWithClose() {
    const onClose = vi.fn();
    renderDialog({ onClose });
    const dialog = screen.getByRole('dialog', { name: LONG_TITLE });
    const sheet = sheetOf(dialog);
    // The sheet is the scroller the gesture reads; jsdom has no layout, so the
    // scroll position is assigned directly.
    expect(sheet.className).toContain('overflow-y-auto');
    expect(sheet.className).toContain('overscroll-contain');
    return { onClose, sheet };
  }

  function drag(sheet: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
    fireEvent.touchStart(sheet, {
      touches: [{ identifier: 0, clientX: from.x, clientY: from.y }],
    });
    fireEvent.touchMove(sheet, {
      touches: [{ identifier: 0, clientX: to.x, clientY: to.y }],
    });
    fireEvent.touchEnd(sheet, {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: to.x, clientY: to.y }],
    });
  }

  it('follows the finger and closes past the distance threshold at scrollTop 0', () => {
    const { onClose, sheet } = renderWithClose();
    sheet.scrollTop = 0;

    fireEvent.touchStart(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 100 }] });
    fireEvent.touchMove(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 220 }] });

    // The sheet tracks the finger with an inline transform, no class tokens involved.
    expect(sheet.style.transform).toBe('translateY(120px)');
    expect(sheet.style.transition).toBe('none');

    fireEvent.touchEnd(sheet, { touches: [], changedTouches: [{ identifier: 0, clientY: 220 }] });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sheet.style.transform).toBe('');
  });

  it('does not read the gesture at all while the sheet is scrolled', () => {
    const { onClose, sheet } = renderWithClose();
    sheet.scrollTop = 40;

    drag(sheet, { x: 120, y: 100 }, { x: 120, y: 260 });

    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
  });

  it('springs back below the threshold instead of closing', () => {
    const { onClose, sheet } = renderWithClose();

    drag(sheet, { x: 120, y: 100 }, { x: 120, y: 130 });

    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
    expect(sheet.style.transition).toContain('200ms');
  });

  it('ignores a horizontal-dominant gesture and an upward drag', () => {
    const { onClose, sheet } = renderWithClose();

    drag(sheet, { x: 100, y: 100 }, { x: 220, y: 110 });
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');

    drag(sheet, { x: 120, y: 200 }, { x: 120, y: 60 });
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
  });

  it('ignores a gesture that starts on a form field', () => {
    const onClose = vi.fn();
    renderDialog({
      onClose,
      children: (
        <>
          <label htmlFor="w8-drag-field">مقدار</label>
          <input id="w8-drag-field" />
        </>
      ),
    });

    const dialog = screen.getByRole('dialog', { name: LONG_TITLE });
    const sheet = sheetOf(dialog);
    const field = screen.getByLabelText('مقدار');

    // The touch target is the input: the caret/selection owns it, never the sheet.
    fireEvent.touchStart(field, { touches: [{ identifier: 0, clientX: 120, clientY: 80 }] });
    fireEvent.touchMove(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 220 }] });
    fireEvent.touchEnd(sheet, { touches: [], changedTouches: [{ identifier: 0, clientY: 220 }] });

    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
  });
});
