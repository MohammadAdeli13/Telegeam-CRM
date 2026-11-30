import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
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

function renderCard(overrides: Partial<ProductCardV2Props> = {}) {
  const props: ProductCardV2Props = {
    product: baseProduct,
    productHref: '/s/demo-shop/products/p-1',
    language: 'fa',
    quantityInCart: 0,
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
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('button', { name: `${INCREASE_LABEL} ${baseProduct.name}` }),
    ).toBeInTheDocument();
    expect(screen.getByText('۱')).toHaveAttribute('aria-live', 'polite');
    // The price stays visible in the same row.
    expect(screen.getByText(formatMoney(baseProduct.price, 'IRT', 'fa'))).toBeInTheDocument();
  });

  it('fires onAdd then onDecrement down to zero', async () => {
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
          onAdd={vi.fn()}
          onIncrement={vi.fn()}
          onDecrement={() => calls.push('decrement')}
        />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole('button', { name: `${DECREASE_LABEL} ${baseProduct.name}` }),
    );
    expect(calls).toEqual(['add', 'decrement']);
  });

  it('keeps the price visible but disables adding when out of stock', () => {
    renderCard({ product: { ...baseProduct, stock: 0 } });

    const addButton = screen.getByRole('button', { name: `${ADD_LABEL} ${baseProduct.name}` });
    expect(addButton).toBeDisabled();
    expect(screen.getByText('ناموجود')).toBeInTheDocument();
    expect(screen.getByText(formatMoney(baseProduct.price, 'IRT', 'fa'))).toBeInTheDocument();
  });
});
