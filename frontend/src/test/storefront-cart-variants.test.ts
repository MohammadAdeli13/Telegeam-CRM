import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addCartItem,
  cartLineKey,
  cartStorageKey,
  loadCartState,
  removeCartLine,
  saveCartState,
  setCartLineQuantity,
  setCartItemQuantity,
  type CartItem,
} from '@/features/storefront/cart-store';

const SHOP = 'demo-shop';

function line(overrides: Partial<CartItem> = {}): Omit<CartItem, 'quantity'> {
  return {
    productId: 'p1',
    name: 'Shirt',
    nameEn: 'Shirt',
    unitPrice: 100,
    stock: 10,
    imageUrl: null,
    ...overrides,
  };
}

describe('cart line identity (v0.7.0 §2.7)', () => {
  it('keys a line as productId:variantId and keeps a variant-less line on a trailing colon', () => {
    expect(cartLineKey({ productId: 'p1', variantId: 'v1' })).toBe('p1:v1');
    expect(cartLineKey({ productId: 'p1', variantId: null })).toBe('p1:');
    expect(cartLineKey({ productId: 'p1' })).toBe('p1:');
  });

  it('keeps two variants of one product as two independent lines', () => {
    const first = addCartItem([], { ...line(), variantId: 'v1', variantLabel: 'Red' });
    const both = addCartItem(first, { ...line(), variantId: 'v2', variantLabel: 'Blue' });

    expect(both).toHaveLength(2);
    expect(both.map((item) => item.variantId)).toEqual(['v1', 'v2']);
    expect(both.every((item) => item.quantity === 1)).toBe(true);
  });

  it('merges a repeat add into the same variant line only', () => {
    const start = addCartItem(
      addCartItem([], { ...line(), variantId: 'v1' }),
      { ...line(), variantId: 'v2' },
    );
    const merged = addCartItem(start, { ...line(), variantId: 'v1' }, 2);

    expect(merged).toHaveLength(2);
    expect(merged.find((item) => item.variantId === 'v1')?.quantity).toBe(3);
    expect(merged.find((item) => item.variantId === 'v2')?.quantity).toBe(1);
  });

  it('does not merge a variant line into the variant-less line of the same product', () => {
    const plain = addCartItem([], line());
    const both = addCartItem(plain, { ...line(), variantId: 'v1' });

    expect(both).toHaveLength(2);
  });

  it('caps a variant line at that variant stock, not at the product stock', () => {
    const items = addCartItem([], { ...line(), stock: 3, variantId: 'v1' }, 9);

    expect(items[0]?.quantity).toBe(3);
  });

  it('targets one line on quantity change and removal', () => {
    const start = addCartItem(
      addCartItem([], { ...line(), variantId: 'v1' }),
      { ...line(), variantId: 'v2' },
    );
    const changed = setCartLineQuantity(start, cartLineKey({ productId: 'p1', variantId: 'v1' }), 5);
    expect(changed.find((item) => item.variantId === 'v1')?.quantity).toBe(5);
    expect(changed.find((item) => item.variantId === 'v2')?.quantity).toBe(1);

    const removed = removeCartLine(changed, cartLineKey({ productId: 'p1', variantId: 'v1' }));
    expect(removed).toHaveLength(1);
    expect(removed[0]?.variantId).toBe('v2');
  });

  it('still serves the product-scoped legacy helpers', () => {
    const start = addCartItem([], line());
    expect(setCartItemQuantity(start, 'p1', 4)[0]?.quantity).toBe(4);
  });
});

describe('cart persistence with variant lines', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it('round-trips variant fields through sessionStorage', () => {
    const items = addCartItem([], {
      ...line(),
      variantId: 'v1',
      variantLabel: 'Red / L',
      variantOptions: [
        { name: 'Colour', value: 'Red' },
        { name: 'Size', value: 'L' },
      ],
      variantImageUrl: 'https://cdn.example/v1.jpg',
    });
    saveCartState(SHOP, { items, idempotencyKey: 'key-1' });

    const loaded = loadCartState(SHOP);
    expect(loaded.items).toHaveLength(1);
    expect(loaded.items[0]).toMatchObject({
      productId: 'p1',
      variantId: 'v1',
      variantLabel: 'Red / L',
      variantImageUrl: 'https://cdn.example/v1.jpg',
      quantity: 1,
    });
    expect(loaded.items[0]?.variantOptions).toEqual([
      { name: 'Colour', value: 'Red' },
      { name: 'Size', value: 'L' },
    ]);
    expect(loaded.idempotencyKey).toBe('key-1');
  });

  it('loads a pre-v0.7.0 line that has no variantId, unchanged', () => {
    window.sessionStorage.setItem(
      cartStorageKey(SHOP),
      JSON.stringify({
        items: [
          {
            productId: 'p1',
            name: 'Shirt',
            nameEn: null,
            unitPrice: 100,
            stock: 10,
            imageUrl: null,
            quantity: 2,
          },
        ],
        idempotencyKey: 'legacy-key',
      }),
    );

    const loaded = loadCartState(SHOP);
    expect(loaded.items).toHaveLength(1);
    expect(loaded.items[0]?.quantity).toBe(2);
    expect(loaded.items[0]?.variantId).toBeUndefined();
    expect(loaded.idempotencyKey).toBe('legacy-key');
  });

  it('never serialises variant keys onto a variant-less line', () => {
    const items = addCartItem([], line());
    saveCartState(SHOP, { items, idempotencyKey: 'key-2' });

    const raw = window.sessionStorage.getItem(cartStorageKey(SHOP));
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? '{}') as { items: Record<string, unknown>[] };
    expect(Object.keys(parsed.items[0] ?? {}).sort()).toEqual([
      'imageUrl',
      'name',
      'nameEn',
      'productId',
      'quantity',
      'stock',
      'unitPrice',
    ]);
  });

  it('keeps two variants of one product after a reload', () => {
    const items = addCartItem(
      addCartItem([], { ...line(), variantId: 'v1' }),
      { ...line(), variantId: 'v2' },
    );
    saveCartState(SHOP, { items, idempotencyKey: 'key-3' });

    expect(loadCartState(SHOP).items).toHaveLength(2);
  });
});
