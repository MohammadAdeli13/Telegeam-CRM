import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { apiClient } from '@/shared/api/client';
import { toNumber } from '@/shared/lib/format';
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
  /**
   * The applied coupon code (v0.3.0-b4 W3). Session-only UI state — it is never
   * persisted with the cart lines, is reset when the cart empties or the shop
   * changes, and travels to the server only as `PlaceOrderRequest.couponCode`.
   */
  couponCode: string | null;
  setCouponCode: (code: string | null) => void;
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

/** One product/quantity pair an order repeat needs re-validated before it enters the cart. */
export interface ReorderLine {
  productId: string;
  quantity: number;
}

/**
 * D-W2 progress of one reorder request. `orderId` is carried so the *list* surface can
 * render the busy label and the inline report on the row that was clicked, and nowhere else.
 */
export type ReorderStatus =
  | { orderId: string; phase: 'busy' }
  | { orderId: string; phase: 'done'; added: number; skipped: number }
  | { orderId: string; phase: 'failed'; error: unknown };

/**
 * D-W2 — «تکرار سفارش» (reorder) as a client-only cart merge over the existing endpoints.
 *
 * The order's historical snapshot (`OrderItemDto.unitPrice` / `productNameSnapshot`) is
 * never trusted: the lines are re-validated through `POST …/cart/validate` in **one**
 * request, and only the *current* name/price/stock/image from that response are written
 * into the cart. Lines the API reports as unavailable (or returns without a display name
 * at all) are counted as skipped so the customer is told, never silently dropped.
 *
 * The hook owns the request lifecycle only — busy flag, result, failure — so both order
 * surfaces share one implementation while keeping their own layout. It renders no chrome
 * and never navigates: the customer may want to repeat another order.
 */
export function useReorderOrder() {
  const { shopSlug, addItem } = useStorefrontCart();
  const [status, setStatus] = useState<ReorderStatus | null>(null);
  // A ref, not `status`: two clicks in the same tick both read the pre-render state.
  const inFlight = useRef(false);

  const reorder = useCallback(
    async (orderId: string, resolveLines: () => Promise<readonly ReorderLine[]>) => {
      if (inFlight.current) {
        return;
      }
      inFlight.current = true;
      setStatus({ orderId, phase: 'busy' });
      try {
        const lines = (await resolveLines()).filter((line) => line.quantity > 0);
        if (lines.length === 0) {
          // Reachable from the list surface, where the row summary carries no item count
          // and emptiness is only discovered by the detail fetch.
          throw new Error('order_has_no_items');
        }

        const { data, error } = await apiClient.POST('/api/v1/storefront/{shopSlug}/cart/validate', {
          params: { path: { shopSlug } },
          body: {
            items: lines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
          },
        });
        if (error || !data) {
          throw error ?? new Error('cart_validate_failed');
        }

        let added = 0;
        for (const line of data.items) {
          // `name` is not nullable in `CartItem`; a line the API cannot name would render as
          // an empty row, so it is reported as skipped instead of being added blank.
          const name = line.productName ?? line.nameEn ?? null;
          if (!line.isAvailable || !name) {
            continue;
          }
          addItem(
            {
              productId: line.productId,
              name,
              nameEn: line.nameEn ?? null,
              unitPrice: toNumber(line.unitPrice, 0),
              stock: toNumber(line.availableStock, 0),
              imageUrl: line.primaryImageUrl ?? null,
            },
            toNumber(line.requestedQuantity, 0),
          );
          added += 1;
        }

        // Anything the response does not hand back as an addable line is a skip — this also
        // covers a product that vanished from the shop between the order and the reorder.
        setStatus({ orderId, phase: 'done', added, skipped: Math.max(0, lines.length - added) });
      } catch (err) {
        setStatus({ orderId, phase: 'failed', error: err });
      } finally {
        inFlight.current = false;
      }
    },
    [addItem, shopSlug],
  );

  return { status, reorder };
}
