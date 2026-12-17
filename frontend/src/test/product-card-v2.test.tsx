import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductCardV2, type ProductCardV2Props } from '@/features/storefront/ProductCardV2';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { formatMoney } from '@/shared/lib/format';

/**
 * ADR-0004 §3.3.7 — `ProductCardV2` contract.
 *
 * The card is one stretched `<Link>`; the quick-add and the stepper are sibling
 * buttons above it, so no interaction is nested inside another.
 */
const baseProduct: ProductCardV2Props['product'] = {
  id: 'p-1',
  name: 'قهوه ترک',
  price: 1250000,
  currency: 'IRT',
  imageUrl: null,
  stock: 5,
};

const ADD_LABEL = 'افزودن به سبد';
const INCREASE_LABEL = 'افزایش تعداد';
const DECREASE_LABEL = 'کاهش تعداد';
const REMOVE_LABEL = 'حذف از سبد';
const OUT_OF_STOCK_LABEL = 'ناموجود';
const LOW_STOCK_LABEL = 'موجودی محدود';

function renderCard(overrides: Partial<ProductCardV2Props> = {}) {
  const props: ProductCardV2Props = {
    product: baseProduct,
    productHref: '/s/demo-shop/products/p-1',
    language: 'fa',
    quantityInCart: 0,
    showStockCount: false,
    lowStockThreshold: 5,
    onAdd: vi.fn(),
    onIncrement: vi.fn(),
    onDecrement: vi.fn(),
    ...overrides,
  };

  const view = render(
    <MemoryRouter>
      <ProductCardV2 {...props} />
    </MemoryRouter>,
  );

  return { ...view, props };
}

describe('ProductCardV2', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('formats the price through formatMoney with Persian digits and tabular figures', () => {
    renderCard();

    const expected = formatMoney(baseProduct.price, baseProduct.currency, 'fa');
    expect(expected).toMatch(/[۰-۹]/);

    const price = screen.getByText(expected);
    expect(price).toHaveClass('tabular-nums');
  });

  it('links the whole card to the resolved product href', () => {
    renderCard();

    const link = screen.getByRole('link', { name: baseProduct.name });
    expect(link).toHaveAttribute('href', '/s/demo-shop/products/p-1');
  });

  it('morphs the quick-add into a stepper without moving the price', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    const { rerender } = renderCard({ onAdd });

    await user.click(screen.getByRole('button', { name: `${ADD_LABEL} ${baseProduct.name}` }));
    expect(onAdd).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <ProductCardV2
          product={baseProduct}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={1}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    // DOM order is the visual order contract in RTL: plus right, minus/trash left.
    const increase = screen.getByRole('button', { name: `${INCREASE_LABEL} ${baseProduct.name}` });
    const stepper = increase.closest('div.flex');
    expect(stepper).not.toBeNull();
    const decrease = screen.getByRole('button', { name: `${REMOVE_LABEL} ${baseProduct.name}` });
    expect(Array.from(stepper!.querySelectorAll('button'))).toEqual([increase, decrease]);
    expect(stepper).toHaveClass('flex-row');
    expect(increase).toHaveClass('shrink-0');
    expect(decrease).toHaveClass('shrink-0');
    expect(screen.getByText('۱')).toHaveAttribute('aria-live', 'polite');

    // The price stays visible in the same row.
    expect(screen.getByText(formatMoney(baseProduct.price, 'IRT', 'fa'))).toBeInTheDocument();
  });

  it('fires onAdd then removes down to zero through the qty-1 trash control', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];

    const { rerender } = renderCard({
      onAdd: () => calls.push('add'),
      onDecrement: () => calls.push('decrement'),
    });

    await user.click(screen.getByRole('button', { name: `${ADD_LABEL} ${baseProduct.name}` }));
    expect(calls).toEqual(['add']);

    rerender(
      <MemoryRouter>
        <ProductCardV2
          product={baseProduct}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={1}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={() => calls.push('decrement')}
        />
      </MemoryRouter>,
    );

    // B-1 — at qty 1 the end control is Remove (trash), not a bare `−`.
    await user.click(
      screen.getByRole('button', { name: `${REMOVE_LABEL} ${baseProduct.name}` }),
    );
    expect(calls).toEqual(['add', 'decrement']);
  });

  it('decrements a qty >= 2 line through the plain minus control', async () => {
    const user = userEvent.setup();
    const onDecrement = vi.fn();

    renderCard({ quantityInCart: 2, product: { ...baseProduct, stock: 9 }, onDecrement });

    await user.click(
      screen.getByRole('button', { name: `${DECREASE_LABEL} ${baseProduct.name}` }),
    );

    expect(onDecrement).toHaveBeenCalledTimes(1);
  });

  it('keeps the price visible but disables adding when out of stock', () => {
    renderCard({ product: { ...baseProduct, stock: 0 } });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent(OUT_OF_STOCK_LABEL);
    expect(badge).toHaveClass('pointer-events-none');

    const soldOutButton = screen.getByRole('button', {
      name: `${OUT_OF_STOCK_LABEL} ${baseProduct.name}`,
    });
    expect(soldOutButton).toBeDisabled();
    expect(soldOutButton).toHaveTextContent(OUT_OF_STOCK_LABEL);
    expect(screen.getByText(formatMoney(baseProduct.price, 'IRT', 'fa'))).toBeInTheDocument();
  });
});

describe('ProductCardV2 discount price (Wave 9 §2)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('renders the struck previous price, the final price and the percent badge', () => {
    renderCard({ product: { ...baseProduct, price: 120000, compareAtPrice: 150000 } });

    const previous = screen.getByText(formatMoney(150000, 'IRT', 'fa'));
    expect(previous.tagName).toBe('BDI');
    // Money is never `dir="ltr"`: the unit follows the digits in logical order.
    expect(previous).not.toHaveAttribute('dir');
    expect(previous.parentElement).toHaveClass('line-through');
    expect(previous.parentElement).toHaveClass('text-caption');
    expect(previous.parentElement).toHaveClass('tabular-nums');

    const finalPrice = screen.getByText(formatMoney(120000, 'IRT', 'fa'));
    expect(finalPrice.tagName).toBe('BDI');
    expect(finalPrice).not.toHaveAttribute('dir');
    expect(finalPrice).toHaveClass('font-bold');
    expect(finalPrice).toHaveClass('tabular-nums');

    // (150000 - 120000) / 150000 = 20 %.
    expect(screen.getByText('۲۰٪ تخفیف')).toBeInTheDocument();
    expect(screen.getByText('۲۰٪ تخفیف')).toHaveClass(
      'bg-destructive-soft',
      'text-destructive-soft-foreground',
      'border-destructive-soft-foreground/10',
    );
  });

  it('ignores a compare-at price that is not strictly above the price', () => {
    renderCard({ product: { ...baseProduct, price: 120000, compareAtPrice: 120000 } });

    expect(screen.queryByText(/تخفیف/)).toBeNull();
    expect(screen.queryByText(formatMoney(120000, 'IRT', 'fa'))).toBeInTheDocument();
    expect(screen.queryByText(/قیمت قبل از تخفیف/)).toBeNull();
  });
});

/**
 * Layering contract of the stretched link.
 *
 * jsdom has no layout engine and no hit-testing, so `getComputedStyle` cannot tell us
 * which node the finger actually lands on. What decides the real hit target is the
 * paint order, and this card expresses paint order purely with Tailwind tokens. So we
 * freeze the CONTRACT — parse `z-*` / `pointer-events-*` and assert their ORDERING —
 * instead of geometry, and we deliberately never assert literal class strings, so any
 * token change that preserves the order still passes.
 */
function classTokens(el: Element): string[] {
  return (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
}

function lastTokenMatching(el: Element, pattern: RegExp): string | undefined {
  const matches = classTokens(el).filter((token) => pattern.test(token));
  return matches[matches.length - 1];
}

/** `z-10` / `z-[5]` / `-z-10` → number; `z-auto` or no token → 0 (loses to any sibling level). */
function zIndexOf(el: Element): number {
  const token = lastTokenMatching(el, /^-?z-(auto|\d+|\[-?\d+\])$/);
  if (!token || token === 'z-auto') {
    return 0;
  }
  return Number(token.replace(/^-?z-/, '').replace(/[[\]]/g, ''));
}

/** `pointer-events` is inherited, so resolve it the way the browser does: nearest ancestor token wins. */
function effectivePointerEvents(el: Element): 'auto' | 'none' {
  let node: Element | null = el;
  while (node) {
    const token = lastTokenMatching(node, /^pointer-events-(auto|none)$/);
    if (token) {
      return token === 'pointer-events-none' ? 'none' : 'auto';
    }
    node = node.parentElement;
  }
  return 'auto';
}

function LocationProbe() {
  const { pathname } = useLocation();
  return <span data-testid="location-probe">{pathname}</span>;
}

const imageProduct: ProductCardV2Props['product'] = {
  ...baseProduct,
  imageUrl: 'https://cdn.example.test/products/p-1.jpg',
};

function renderLayeringCard(overrides: Partial<ProductCardV2Props> = {}) {
  const props: ProductCardV2Props = {
    product: imageProduct,
    productHref: '/s/demo-shop/products/p-1',
    language: 'fa',
    quantityInCart: 0,
    showStockCount: false,
    lowStockThreshold: 5,
    onAdd: vi.fn(),
    onIncrement: vi.fn(),
    onDecrement: vi.fn(),
    ...overrides,
  };

  render(
    <MemoryRouter initialEntries={['/s/demo-shop']}>
      <LocationProbe />
      <ProductCardV2 {...props} />
    </MemoryRouter>,
  );

  const link = screen.getByRole('link', { name: imageProduct.name });
  const img = screen.getByRole('img', { name: imageProduct.name });
  // DOM contract: article > stretched link, media wrapper, body — so the wrapper is the
  // link's next sibling, and it must actually contain the image.
  const media = link.nextElementSibling as HTMLElement;
  expect(media).toBeInstanceOf(HTMLElement);
  expect(media).toContainElement(img);

  return { ...props, link, img, media };
}

describe('ProductCardV2 layering contract', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('paints the stretched link above the media wrapper so the whole card body is tappable', () => {
    const { link, media } = renderLayeringCard();

    // Pre-fix markup (`link z-0` + positioned `z-auto` wrapper) ties at level 0 and loses
    // on DOM order, which is exactly the bug Playwright reported as an intercepted click.
    expect(zIndexOf(link)).toBeGreaterThan(zIndexOf(media));
  });

  // DESIGN_SPEC §6.8 wave-2 amendment: the storefront wants edge-to-edge imagery, so
  // the media is a square tile with the image covering it (no grey side mat).
  it('keeps the media tile square with the image covering it edge to edge', () => {
    const { img, media } = renderLayeringCard();

    expect(classTokens(media)).toContain('aspect-square');
    expect(classTokens(media)).not.toContain('aspect-[4/3]');
    expect(classTokens(media)).not.toContain('aspect-[4/5]');
    expect(classTokens(media)).toContain('bg-muted');

    expect(classTokens(img)).toContain('object-cover');
    expect(classTokens(img)).not.toContain('object-contain');
  });

  it('removes the media wrapper and the image from hit-testing so they can never intercept', () => {
    const { img, media } = renderLayeringCard();

    expect(effectivePointerEvents(media)).toBe('none');
    expect(effectivePointerEvents(img)).toBe('none');

    // The decorative stock badge keeps its paint order but must never be the hit target.
    const badge = media.querySelector('span');
    expect(badge).not.toBeNull();
    expect(effectivePointerEvents(badge as Element)).toBe('none');
  });

  it('keeps the quick-add / stepper action slot above the link', () => {
    const { link } = renderLayeringCard();

    const addButton = screen.getByRole('button', { name: `${ADD_LABEL} ${imageProduct.name}` });
    const actionSlot = addButton.parentElement as HTMLElement;
    expect(actionSlot).toContainElement(addButton);

    expect(zIndexOf(actionSlot)).toBeGreaterThan(zIndexOf(link));
  });

  it('isolates the card root so internal z-indices cannot escape into the page stacking context', () => {
    const { link } = renderLayeringCard();

    // The action slot is `z-20` and the storefront sticky header is also `z-20`. Without
    // `isolation: isolate` on the card root, the slot's `z-20` joins the ROOT stacking
    // context and — being later in DOM order — tie-paints over the header while scrolling.
    // The card must therefore own a stacking context so its internal scale stays scoped.
    const card = link.closest('article');
    expect(card).not.toBeNull();
    expect(classTokens(card as Element)).toContain('isolate');
  });

  it('keeps the link the hit target and drops it when the card is disabled', () => {
    const enabled = renderLayeringCard();
    expect(effectivePointerEvents(enabled.link)).toBe('auto');
    cleanup();

    const disabled = renderLayeringCard({ disabled: true });
    expect(effectivePointerEvents(disabled.link)).toBe('none');
  });

  it('keeps a sold-out card openable; only the add control is disabled', () => {
    // Owner decision (Chunk 2): a sold-out product must still open its PDP, exactly
    // like a keyboard user can — the touch link stays a live hit target.
    const soldOut = renderLayeringCard({ product: { ...imageProduct, stock: 0 } });
    expect(effectivePointerEvents(soldOut.link)).toBe('auto');

    // B-1 — the label now names what the button says («ناموجود»); it stays disabled.
    const soldOutButton = screen.getByRole('button', {
      name: `${OUT_OF_STOCK_LABEL} ${imageProduct.name}`,
    });
    expect(soldOutButton).toBeDisabled();
    // Regression guard for the clipped-fragment defect: beside the notify bell
    // the disabled button must be allowed to shrink (`flex-1 min-w-0`) — a
    // `w-full shrink-0` button pushed the bell past the card edge, where the
    // article's `overflow-hidden` sliced it into a stray fragment.
    expect(soldOutButton).toHaveClass('flex-1', 'min-w-0');
    expect(soldOutButton).not.toHaveClass('w-full');
    expect(soldOutButton).not.toHaveClass('shrink-0');
    // The corner stock chip is capped so it can never run into the heart button.
    expect(screen.getByTestId('product-stock-badge')).toHaveClass('max-w-[calc(100%-3.75rem)]');
  });

  it('quick-add and the stepper fire their handlers without navigating', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    const { unmount } = render(
      <MemoryRouter initialEntries={['/s/demo-shop']}>
        <LocationProbe />
        <ProductCardV2
          product={imageProduct}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={0}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={onAdd}
          onIncrement={vi.fn()}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole('button', { name: `${ADD_LABEL} ${imageProduct.name}` }),
    );
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/s/demo-shop');
    unmount();

    const onIncrement = vi.fn();
    render(
      <MemoryRouter initialEntries={['/s/demo-shop']}>
        <LocationProbe />
        <ProductCardV2
          product={imageProduct}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={1}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={vi.fn()}
          onIncrement={onIncrement}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole('button', { name: `${INCREASE_LABEL} ${imageProduct.name}` }),
    );
    expect(onIncrement).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/s/demo-shop');
  });
});

/**
 * Wave 10 B-1 (Stitch screen 1) — the exception-only stock chip and the
 * full-width action slot.
 *
 * A normal product carries no availability pill; only `stock === 0`
 * («ناموجود», destructive) and `stock <= 5` (warning: «فقط N عدد» when the shop
 * opted into counts, else «موجودی محدود») paint one. Every control fills the slot
 * width so the price and the row height never move as the card morphs.
 */
describe('ProductCardV2 Wave 10 B-1 — stock chip and full-width action slot', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('paints no availability chip for a normal product', () => {
    renderCard({ product: { ...baseProduct, stock: 12 } });

    expect(screen.queryByTestId('product-stock-badge')).toBeNull();
    expect(screen.queryByText(LOW_STOCK_LABEL)).toBeNull();
    expect(screen.queryByText(OUT_OF_STOCK_LABEL)).toBeNull();
  });

  it('paints the low-stock chip without digits when the shop has not opted into counts', () => {
    renderCard({ product: { ...baseProduct, stock: 3 }, showStockCount: false });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent(LOW_STOCK_LABEL);
    expect(badge.textContent).not.toMatch(/[0-9۰-۹]/);
  });

  it('paints the exact remaining count when the shop opted in', () => {
    renderCard({ product: { ...baseProduct, stock: 3 }, showStockCount: true });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent('فقط ۳ عدد');
    expect(badge.textContent).toMatch(/[۰-۹]/);
  });

  it('keeps the stock chip out of hit-testing', () => {
    renderCard({ product: { ...baseProduct, stock: 2 } });

    expect(screen.getByTestId('product-stock-badge')).toHaveClass('pointer-events-none');
  });

  it('fills the action slot with the add button, then with the stepper', () => {
    const { rerender } = renderCard({ product: { ...baseProduct, stock: 9 } });

    const addButton = screen.getByRole('button', { name: `${ADD_LABEL} ${baseProduct.name}` });
    expect(addButton.className).toContain('w-full');
    expect(addButton.parentElement?.className).toContain('h-11');

    rerender(
      <MemoryRouter>
        <ProductCardV2
          product={{ ...baseProduct, stock: 9 }}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={1}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    const stepper = screen
      .getByRole('button', { name: `${INCREASE_LABEL} ${baseProduct.name}` })
      .parentElement as HTMLElement;
    expect(stepper.className).toContain('w-full');
    expect(stepper.className).toContain('h-11');
  });

  it('shows [+][1][trash] at qty 1 and [+][N][-] at qty 2, never both', () => {
    const { rerender } = renderCard({ product: { ...baseProduct, stock: 9 }, quantityInCart: 1 });

    // qty 1: plus at the start, remove (trash) at the end, no plain minus.
    expect(
      screen.getByRole('button', { name: `${INCREASE_LABEL} ${baseProduct.name}` }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: `${REMOVE_LABEL} ${baseProduct.name}` }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: `${DECREASE_LABEL} ${baseProduct.name}` }),
    ).toBeNull();

    rerender(
      <MemoryRouter>
        <ProductCardV2
          product={{ ...baseProduct, stock: 9 }}
          productHref="/s/demo-shop/products/p-1"
          language="fa"
          quantityInCart={2}
          showStockCount={false}
          lowStockThreshold={5}
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('button', { name: `${DECREASE_LABEL} ${baseProduct.name}` }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: `${REMOVE_LABEL} ${baseProduct.name}` }),
    ).toBeNull();
  });
});

describe('ProductCardV2 low-stock threshold (v0.3.0-a1 item 4)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('disables the low-stock chip entirely when the shop threshold is 0', () => {
    renderCard({ product: { ...baseProduct, stock: 3 }, lowStockThreshold: 0 });

    expect(screen.queryByTestId('product-stock-badge')).toBeNull();
    expect(screen.queryByText(LOW_STOCK_LABEL)).toBeNull();
  });

  it('paints the chip when stock is exactly the threshold', () => {
    renderCard({ product: { ...baseProduct, stock: 4 }, lowStockThreshold: 4 });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent(LOW_STOCK_LABEL);
    // Semantic warning token only: no palette class, no literal colour.
    expect(screen.getByText(LOW_STOCK_LABEL).parentElement).toHaveClass('bg-warning-soft');
    expect(screen.getByText(LOW_STOCK_LABEL).parentElement).toHaveClass('text-warning-foreground');
  });

  it('paints no chip one unit above the threshold', () => {
    renderCard({ product: { ...baseProduct, stock: 5 }, lowStockThreshold: 4 });

    expect(screen.queryByTestId('product-stock-badge')).toBeNull();
  });

  it('keeps the out-of-stock chip when stock is 0, even with a live threshold', () => {
    renderCard({ product: { ...baseProduct, stock: 0 }, lowStockThreshold: 10 });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent(OUT_OF_STOCK_LABEL);
    expect(badge).not.toHaveTextContent(LOW_STOCK_LABEL);
    expect(badge.textContent).not.toMatch(/[0-9۰-۹]/);
    expect(within(badge).getByText(OUT_OF_STOCK_LABEL).parentElement).toHaveClass(
      'text-destructive-soft-foreground',
    );
  });

  it('repeats the exact count only when the shop opted into stock counts', () => {
    renderCard({
      product: { ...baseProduct, stock: 2 },
      showStockCount: true,
      lowStockThreshold: 4,
    });

    expect(screen.getByTestId('product-stock-badge')).toHaveTextContent('فقط ۲ عدد');
  });

  it('uses the digit-free copy when counts are off, whatever the threshold', () => {
    renderCard({
      product: { ...baseProduct, stock: 2 },
      showStockCount: false,
      lowStockThreshold: 9,
    });

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent(LOW_STOCK_LABEL);
    expect(badge.textContent).not.toMatch(/[0-9۰-۹]/);
  });
});
