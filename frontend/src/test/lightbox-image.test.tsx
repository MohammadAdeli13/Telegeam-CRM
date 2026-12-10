import { DirectionProvider } from '@radix-ui/react-direction';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { LightboxImage, type LightboxImageSource } from '@/shared/ui/lightbox-image';

/**
 * ADR-0004 §3.3.6 — `LightboxImage` contract.
 *
 * Direction is read from the Radix `DirectionProvider` (the same source the app
 * mounts in `providers.tsx`), so the RTL case is exercised by changing the provider
 * rather than by mutating `document.documentElement.dir`.
 */
const images: LightboxImageSource[] = [
  { src: '/receipt-1.jpg', alt: 'فیش واریزی اول' },
  { src: '/receipt-2.jpg', alt: 'فیش واریزی دوم' },
];

function counter(text: string) {
  return screen.getByText(text, { selector: 'span' });
}

describe('LightboxImage', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('is a modal dialog labelled from the title with a live counter', () => {
    render(<LightboxImage open onClose={vi.fn()} images={images} title="فیش واریزی" />);

    const dialog = screen.getByRole('dialog', { name: 'فیش واریزی' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // Focus moves into the overlay so the arrow keys work without a click.
    expect(dialog).toHaveFocus();

    const counterNode = counter('1 / 2');
    expect(counterNode).toHaveAttribute('aria-live', 'polite');
    expect(counterNode).toHaveClass('tabular-nums');
  });

  it('renders an optional compact top banner inside the lightbox safe area', () => {
    render(
      <LightboxImage
        open
        onClose={vi.fn()}
        images={[images[0] as LightboxImageSource]}
        title="فیش واریزی"
        topBanner={<dl><dt>شماره سفارش</dt><dd><bdi dir="ltr">۱۰۴۲</bdi></dd><dt>مبلغ واریز</dt><dd className="tabular-nums">۹۰۰٬۰۰۰</dd></dl>}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'فیش واریزی' });
    expect(dialog).toHaveTextContent('شماره سفارش');
    expect(dialog).toHaveTextContent('مبلغ واریز');
    expect(dialog.querySelector('bdi[dir="ltr"]')).toHaveTextContent('۱۰۴۲');
    expect(dialog.querySelector('dd.tabular-nums')).toHaveTextContent('۹۰۰٬۰۰۰');
  });

  it('falls back to the current image alt when no title is given', () => {
    render(<LightboxImage open onClose={vi.fn()} images={images} />);
    expect(screen.getByRole('dialog', { name: 'فیش واریزی اول' })).toBeInTheDocument();
  });

  it('advances with ArrowRight in LTR', async () => {
    const user = userEvent.setup();
    render(<LightboxImage open onClose={vi.fn()} images={images} title="فیش واریزی" />);

    expect(counter('1 / 2')).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(counter('2 / 2')).toBeInTheDocument();

    await user.keyboard('{ArrowLeft}');
    expect(counter('1 / 2')).toBeInTheDocument();
  });

  it('advances with ArrowLeft in RTL (direction-aware meaning)', async () => {
    const user = userEvent.setup();
    render(
      <DirectionProvider dir="rtl">
        <LightboxImage open onClose={vi.fn()} images={images} title="فیش واریزی" />
      </DirectionProvider>,
    );

    expect(counter('1 / 2')).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(counter('2 / 2')).toBeInTheDocument();
  });

  /**
   * Touch contract (wave 1 item 5): the viewer must never own the vertical axis, and a
   * horizontal swipe moves through the images with the same direction-aware meaning as
   * the arrow keys. jsdom has no `PointerEvent` constructor, so the gesture is dispatched
   * as a `MouseEvent` of the same type — React's pointer handlers only read the coords.
   */
  it('swipes between images in LTR and leaves the vertical pan to the page', () => {
    render(<LightboxImage open onClose={vi.fn()} images={images} title="فیش واریزی" />);

    const image = screen.getByRole('img');
    const panArea = image.parentElement as HTMLElement;
    expect(image.className).not.toContain('touch-none');
    expect(panArea).toHaveClass('touch-pan-y');

    // A vertical gesture changes nothing.
    fireEvent(panArea, new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 100 }));
    fireEvent(panArea, new MouseEvent('pointerup', { bubbles: true, clientX: 190, clientY: 260 }));
    expect(counter('1 / 2')).toBeInTheDocument();

    // LTR: swiping toward smaller x is "next".
    fireEvent(panArea, new MouseEvent('pointerdown', { bubbles: true, clientX: 220, clientY: 120 }));
    fireEvent(panArea, new MouseEvent('pointerup', { bubbles: true, clientX: 150, clientY: 126 }));
    expect(counter('2 / 2')).toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<LightboxImage open onClose={onClose} images={images} title="فیش واریزی" />);
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the opener when the close control is used', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <>
        <button type="button">مشاهده فیش</button>
        <LightboxImage open={false} onClose={onClose} images={images} />
      </>,
    );

    const opener = screen.getByRole('button', { name: 'مشاهده فیش' });
    await user.click(opener);
    expect(opener).toHaveFocus();

    rerender(
      <>
        <button type="button">مشاهده فیش</button>
        <LightboxImage open onClose={onClose} images={images} />
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'بستن' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <>
        <button type="button">مشاهده فیش</button>
        <LightboxImage open={false} onClose={onClose} images={images} />
      </>,
    );
    expect(opener).toHaveFocus();
  });

  it('disables navigation for a single image and renders nothing for an empty set', () => {
    const { unmount } = render(
      <LightboxImage open onClose={vi.fn()} images={[images[0] as LightboxImageSource]} />,
    );

    expect(screen.queryByRole('button', { name: 'بعدی' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'قبلی' })).not.toBeInTheDocument();
    unmount();

    const { container } = render(<LightboxImage open onClose={vi.fn()} images={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
