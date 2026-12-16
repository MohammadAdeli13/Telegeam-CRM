import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductCardV2, type ProductCardV2Props } from '@/features/storefront/ProductCardV2';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';
import { formatMoney } from '@/shared/lib/format';

/**
 * v0.7.0 §2.4 — the variant branch of `ProductCardV2`.
 *
 * A product that has options cannot be quick-added (the shopper must pick one), so the
 * card keeps the same `h-11` action slot but turns it into a link to the product page,
 * and it prefixes the price with «از» because the shown price is the cheapest *active*
 * option, not a single buyable price. When every option is inactive the server reports
 * `activeVariantCount = 0` and the card must read as out of stock — the card never
 * recomputes prices or stock itself.
 */

const baseProduct: ProductCardV2Props['product'] = {
  id: 'p-var',
  name: 'تیشرت نخی',
  price: 480000,
  currency: 'IRT',
  imageUrl: null,
  stock: 12,
  hasVariants: true,
  activeVariantCount: 3,
};

function renderCard(overrides: Partial<ProductCardV2Props['product']> = {}) {
  const product = { ...baseProduct, ...overrides };
  const props: ProductCardV2Props = {
    product,
    productHref: '/s/demo-shop/products/p-var',
    language: 'fa',
    quantityInCart: 0,
    showStockCount: false,
    lowStockThreshold: 5,
    onAdd: vi.fn(),
    onIncrement: vi.fn(),
    onDecrement: vi.fn(),
  };
  const view = render(
    <MemoryRouter>
      <ProductCardV2 {...props} />
    </MemoryRouter>,
  );
  return { ...view, props };
}

describe('ProductCardV2 — v0.7.0 variants', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('prefixes the price with «از» instead of showing a single buyable price', () => {
    renderCard();

    const expected = i18n.t('storefront.variantFrom', {
      price: formatMoney(baseProduct.price, baseProduct.currency, 'fa'),
    });
    expect(screen.getByText(expected)).toBeInTheDocument();
    // The bare price must not appear on its own — it is a "from" price now.
    expect(
      screen.queryByText(formatMoney(baseProduct.price, baseProduct.currency, 'fa')),
    ).not.toBeInTheDocument();
  });

  it('replaces quick-add with a link to the product page', () => {
    const { props } = renderCard();

    const choose = screen.getByRole('link', {
      name: `${i18n.t('storefront.variantChooseAction')} ${props.product.name}`,
    });
    expect(choose).toHaveAttribute('href', props.productHref);
    expect(screen.queryByRole('button', { name: /افزودن به سبد/ })).not.toBeInTheDocument();
  });

  it('reads as out of stock when every option is inactive', () => {
    renderCard({ activeVariantCount: 0 });

    // The badge and the stock line both say «ناموجود»; either is enough, both is normal.
    expect(screen.getAllByText('ناموجود').length).toBeGreaterThan(0);
    expect(
      screen.queryByRole('link', { name: new RegExp(i18n.t('storefront.variantChooseAction')) }),
    ).not.toBeInTheDocument();
  });

  it('keeps the plain price and quick-add for a product without options', () => {
    renderCard({ hasVariants: false, activeVariantCount: undefined });

    expect(
      screen.getByText(formatMoney(baseProduct.price, baseProduct.currency, 'fa')),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: new RegExp(`افزودن به سبد ${baseProduct.name}`) }),
    ).toBeInTheDocument();
  });
});
