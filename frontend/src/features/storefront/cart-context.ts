import { createContext, useContext } from 'react';
import type { CartItem } from './cart-store';

/**
 * Cart state shared by the storefront chrome (badge), the catalog/PDP
 * (quick add + steppers) and the cart page (lines + totals).
 *
 * Ownership: the provider is the only writer; consumers never touch
 * `sessionStorage`. `hydrated` flips to `true` once the persisted cart for
 * `shopSlug` has been read, so a page can tell "empty cart" apart from
 * "storage not read yet" without duplicating the storage read.
 */
export interface StorefrontCartContextValue {
  shopSlug: string;
  items: CartItem[];
  totalCount: number;
  subtotal: number;
  idempotencyKey: string;
  hydrated: boolean;
  addItem: (item: Omit<CartItem, 'quantity'>, delta?: number) => void;
  setQuantity: (productId: string, quantity: number) => void;
  removeItem: (productId: string) => void;
  /** Empties the cart and clears the persisted key. */
  clearCart: () => void;
  /** Alias of `clearCart` for the catalog/PDP call sites. */
  clear: () => void;
  getQuantity: (productId: string) => number;
}

export const StorefrontCartContext = createContext<StorefrontCartContextValue | null>(null);

export function useStorefrontCart(): StorefrontCartContextValue {
  const value = useContext(StorefrontCartContext);
  if (!value) {
    throw new Error('useStorefrontCart must be used inside StorefrontCartProvider.');
  }
  return value;
}
