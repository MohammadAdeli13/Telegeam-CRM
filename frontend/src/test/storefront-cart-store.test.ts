import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import {
  cartStorageKey,
  createEmptyCartState,
  loadCartState,
  saveCartState,
  type CartItem,
} from '@/features/storefront/cart-store';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';

/**
 * EXECUTION_PLAN §Chunk 2(e) — the cart *store*, independent of the cart page.
 *
 * `test/storefront-cart.test.tsx` belongs to Chunk 3 and asserts the checkout
 * flow; this file owns the persistence contract only, because the storage key and
 * the `{ items, idempotencyKey }` shape are what Chunk 3 depends on:
 *
 *  - key    `telegram-crm:cart:<slug.toLowerCase()>`   (EXECUTION_PLAN §4.2(1))
 *  - value  `{ items: CartItem[], idempotencyKey: string }`, sessionStorage only
 *
 * The store must also survive the v0.2.x draft shape (`{title, price, qty}`) and
 * any garbage a WebView can hand back, because a shopper whose persisted cart
 * fails to parse must still see a working shop — not a crash and not a cart with
 * `quantity: 0` lines that the checkout API would reject.
 */
const KEY = 'telegram-crm:cart:noor-gallery';

const espresso: Omit<CartItem, 'quantity'> = {
  productId: '33333333-3333-4333-8333-333333333333',
  name: 'قهوه اسپرسو نور',
  nameEn: 'Noor Espresso',
  unitPrice: 1850000,
  stock: 12,
  imageUrl: null,
};

function seed(raw: string): void {
  window.sessionStorage.setItem(KEY, raw);
}

function stored(): unknown {
  const raw = window.sessionStorage.getItem(KEY);
  return raw === null ? null : JSON.parse(raw);
}

describe('cart-store storage key', () => {
  it('lowercases the slug so two casings share one cart', () => {
    expect(cartStorageKey('Noor-Gallery')).toBe('telegram-crm:cart:noor-gallery');
    expect(cartStorageKey('noor-gallery')).toBe('telegram-crm:cart:noor-gallery');
    expect(cartStorageKey('NoOr-GaLlErY')).toBe(cartStorageKey('noor-gallery'));
  });
});

describe('cart-store persistence', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('round-trips { items, idempotencyKey } through sessionStorage', () => {
    const state = {
      items: [{ ...espresso, quantity: 3 }],
      idempotencyKey: 'ord-11111111-1111-4111-8111-111111111111',
    };

    saveCartState('noor-gallery', state);

    expect(window.sessionStorage.getItem(KEY)).toBe(JSON.stringify(state));
    expect(stored()).toEqual(state);
    expect(loadCartState('noor-gallery')).toEqual(state);
  });

  it('removes the key when the last line is gone', () => {
    saveCartState('noor-gallery', { items: [{ ...espresso, quantity: 1 }], idempotencyKey: 'ord-a' });
    expect(window.sessionStorage.getItem(KEY)).not.toBeNull();

    saveCartState('noor-gallery', { items: [], idempotencyKey: 'ord-b' });

    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    expect(window.sessionStorage.length).toBe(0);
    // Reading an absent key yields a fresh, usable cart — never `null`.
    const reloaded = loadCartState('noor-gallery');
    expect(reloaded.items).toEqual([]);
    expect(reloaded.idempotencyKey).toMatch(/^ord-/);
  });

  it('returns an empty cart for an unknown slug without touching another shop', () => {
    saveCartState('noor-gallery', { items: [{ ...espresso, quantity: 2 }], idempotencyKey: 'ord-x' });

    const other = loadCartState('other-shop');

    expect(other.items).toEqual([]);
    expect(window.sessionStorage.getItem('telegram-crm:cart:other-shop')).toBeNull();
    expect(loadCartState('noor-gallery').items).toHaveLength(1);
  });
});

describe('cart-store migration of persisted rows', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('maps the v0.2.x { title, price, qty } draft onto the current item shape', () => {
    seed(
      JSON.stringify({
        items: [{ productId: 'p-legacy', title: 'قهوه قدیمی', price: 120000, qty: 2 }],
        idempotencyKey: 'ord-legacy',
      }),
    );

    const { items, idempotencyKey } = loadCartState('noor-gallery');

    expect(idempotencyKey).toBe('ord-legacy');
    expect(items).toEqual([
      {
        productId: 'p-legacy',
        name: 'قهوه قدیمی',
        nameEn: null,
        unitPrice: 120000,
        // A legacy row carries no stock; it defaults to the line quantity so the
        // line still counts as orderable instead of silently becoming unaddable.
        stock: 2,
        imageUrl: null,
        quantity: 2,
      },
    ]);
  });

  it('prefers the current keys over the legacy aliases when both are present', () => {
    seed(
      JSON.stringify({
        items: [
          {
            productId: 'p-1',
            name: 'جدید',
            title: 'قدیمی',
            unitPrice: 500,
            price: 999,
            quantity: 4,
            qty: 9,
            stock: 7,
          },
        ],
        idempotencyKey: 'ord-1',
      }),
    );

    const { items } = loadCartState('noor-gallery');

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      name: 'جدید',
      unitPrice: 500,
      quantity: 4,
      stock: 7,
    });
  });

  it('drops a line whose quantity is zero or negative instead of persisting an unorderable row', () => {
    seed(
      JSON.stringify({
        items: [
          { productId: 'p-zero', name: 'صفر', unitPrice: 100, quantity: 0, stock: 5 },
          { productId: 'p-neg', name: 'منفی', unitPrice: 100, quantity: -2, stock: 5 },
          { productId: 'p-qty0-legacy', name: 'قدیمی صفر', unitPrice: 100, qty: 0 },
          { productId: 'p-ok', name: 'درست', unitPrice: 100, quantity: 1, stock: 5 },
        ],
        idempotencyKey: 'ord-2',
      }),
    );

    const { items } = loadCartState('noor-gallery');

    expect(items.map((item) => item.productId)).toEqual(['p-ok']);
  });

  it('keeps the first line for a duplicated productId', () => {
    seed(
      JSON.stringify({
        items: [
          { productId: 'p-dup', name: 'اول', unitPrice: 100, quantity: 1, stock: 5 },
          { productId: 'p-dup', name: 'دوم', unitPrice: 200, quantity: 3, stock: 5 },
        ],
        idempotencyKey: 'ord-3',
      }),
    );

    const { items } = loadCartState('noor-gallery');

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: 'p-dup', name: 'اول', unitPrice: 100, quantity: 1 });
  });

  it('drops rows missing a productId or a name', () => {
    seed(
      JSON.stringify({
        items: [
          { name: 'بدون شناسه', unitPrice: 100, quantity: 1 },
          { productId: 'p-noname', unitPrice: 100, quantity: 1 },
          { productId: 'p-ok', name: 'درست', unitPrice: 100, quantity: 1 },
        ],
        idempotencyKey: 'ord-4',
      }),
    );

    expect(loadCartState('noor-gallery').items.map((item) => item.productId)).toEqual(['p-ok']);
  });
});

describe('cart-store malformed payloads fall back to an empty cart', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('recovers from malformed JSON', () => {
    seed('{"items": [');
    const state = loadCartState('noor-gallery');
    expect(state.items).toEqual([]);
    expect(state.idempotencyKey).toMatch(/^ord-/);
  });

  it.each([
    ['a JSON string', '"nope"'],
    ['a JSON array', '[{"productId":"p","name":"x","unitPrice":1,"quantity":1}]'],
    ['a JSON number', '42'],
    ['JSON null', 'null'],
    ['an object without items', '{"idempotencyKey":"ord-keep"}'],
    ['items as a string', '{"items":"nope","idempotencyKey":"ord-keep"}'],
  ])('recovers from %s', (_label, raw) => {
    seed(raw);
    const state = loadCartState('noor-gallery');
    expect(state.items).toEqual([]);
    // The key is regenerated (nothing trustworthy to keep) but it is always usable.
    expect(state.idempotencyKey).toMatch(/^ord-/);
  });

  it('regenerates a missing idempotencyKey while keeping valid items', () => {
    seed(JSON.stringify({ items: [{ productId: 'p-1', name: 'کالا', unitPrice: 100, quantity: 2 }] }));

    const state = loadCartState('noor-gallery');

    expect(state.items).toHaveLength(1);
    expect(state.idempotencyKey).toMatch(/^ord-/);
  });
});

describe('cart provider idempotency-key lifecycle', () => {
  // `createElement` (not JSX) so this contract stays in the plan-mandated `.ts` file.
  function Harness({ item }: { item: Omit<CartItem, 'quantity'> }) {
    const { idempotencyKey, totalCount, items, addItem, clearCart } = useStorefrontCart();
    return createElement(
      'div',
      null,
      createElement('span', { 'data-testid': 'idem' }, idempotencyKey),
      createElement('span', { 'data-testid': 'count' }, totalCount),
      createElement('span', { 'data-testid': 'lines' }, items.length),
      createElement('button', { type: 'button', onClick: () => addItem(item) }, 'Add'),
      createElement('button', { type: 'button', onClick: clearCart }, 'Clear'),
    );
  }

  const renderProvider = (item: Omit<CartItem, 'quantity'>) =>
    render(
      createElement(StorefrontCartProvider, {
        shopSlug: 'noor-gallery',
        children: createElement(Harness, { item }),
      }),
    );

  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('does not rotate the key when an add is a no-op (out-of-stock line)', async () => {
    const user = userEvent.setup();
    const soldOut = { ...espresso, stock: 0 };

    renderProvider(soldOut);

    const initialKey = screen.getByTestId('idem').textContent;
    expect(initialKey).toMatch(/^ord-/);

    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByTestId('idem')).toHaveTextContent(initialKey as string);
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(screen.getByTestId('lines')).toHaveTextContent('0');
    // A no-op must not create a persisted cart out of nothing.
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it('rotates the key and persists the cart on a real mutation, and clears both on empty', async () => {
    const user = userEvent.setup();

    renderProvider(espresso);

    const initialKey = screen.getByTestId('idem').textContent;

    await user.click(screen.getByRole('button', { name: 'Add' }));

    const afterAdd = screen.getByTestId('idem').textContent;
    expect(afterAdd).toMatch(/^ord-/);
    expect(afterAdd).not.toBe(initialKey);
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    expect(stored()).toEqual({
      items: [expect.objectContaining({ productId: espresso.productId, quantity: 1 })],
      idempotencyKey: afterAdd,
    });

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe('cart-store empty-state factory', () => {
  it('always mints a unique, prefixed key', () => {
    const a = createEmptyCartState();
    const b = createEmptyCartState();
    expect(a.items).toEqual([]);
    expect(a.idempotencyKey).toMatch(/^ord-/);
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
  });
});
