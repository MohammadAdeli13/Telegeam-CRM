import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StorefrontCartContext, type StorefrontCartContextValue } from './cart-context';
import {
  addCartItem,
  cartLineKey,
  computeCartCount,
  computeCartSubtotal,
  createEmptyCartState,
  generateIdempotencyKey,
  loadCartState,
  removeCartItem,
  removeCartLine,
  saveCartState,
  setCartItemQuantity,
  setCartLineQuantity,
  type CartItem,
  type PersistedCartState,
} from './cart-store';

/**
 * Owns the storefront cart (DESIGN_SPEC §5 card/overlay scale does not apply
 * here — this file renders no chrome).
 *
 * Write policy: `sessionStorage` is written **only** from a mutation callback
 * (`addItem` / `setQuantity` / `removeItem` / `clearCart`), never from a render
 * or an effect, so mounting the provider can never drop or rewrite a cart that
 * the customer saved in another tab of the Mini App.
 *
 * Every mutation rotates `idempotencyKey`, which the checkout POST sends as
 * `Idempotency-Key`: a changed cart must never reuse the key of a request whose
 * body differed.
 *
 * v0.3.0-b4 W3 — the applied coupon code is session-only context state: it is
 * never persisted (the stored shape stays `{ items, idempotencyKey }`), it is
 * dropped the moment the cart empties or the shop changes, and a removed cart
 * line that takes the total under the minimum is re-priced by the cart page's
 * preview query, which clears the code through `setCouponCode(null)`.
 */
export function StorefrontCartProvider({
  shopSlug,
  children,
}: {
  shopSlug: string;
  children: ReactNode;
}) {
  const [state, setState] = useState<PersistedCartState>(() => loadCartState(shopSlug));
  const [hydrated, setHydrated] = useState(shopSlug === '');
  const [couponCode, setCouponCodeState] = useState<string | null>(null);
  // Mirror of `state` so a mutation can compute + persist the next value outside
  // the `setState` updater (writing storage inside an updater runs twice under
  // StrictMode and is not a pure render function).
  const stateRef = useRef(state);

  // Slug change = a different shop's cart. Read it (never write it) and mark the
  // provider hydrated. `hydrated` starts false so a page can render its skeleton
  // on the very first frame. A coupon validated against the previous shop's cart
  // is meaningless here, so it is dropped too.
  useEffect(() => {
    const next = loadCartState(shopSlug);
    stateRef.current = next;
    setState(next);
    setHydrated(true);
    setCouponCodeState(null);
  }, [shopSlug]);

  const setCouponCode = useCallback((code: string | null) => {
    setCouponCodeState(code);
  }, []);

  const commit = useCallback(
    (next: PersistedCartState) => {
      stateRef.current = next;
      setState(next);
      saveCartState(shopSlug, next);
    },
    [shopSlug],
  );

  const addItem = useCallback(
    (item: Omit<CartItem, 'quantity'>, delta = 1) => {
      const items = addCartItem(stateRef.current.items, item, delta);
      if (items.length === stateRef.current.items.length && items.every((next, index) => next === stateRef.current.items[index])) {
        // Nothing changed (out of stock or delta <= 0) — do not rotate the key.
        return;
      }
      commit({ items, idempotencyKey: generateIdempotencyKey() });
    },
    [commit],
  );

  const setQuantity = useCallback(
    (productId: string, quantity: number, variantId?: string | null) => {
      const current = stateRef.current.items;
      const items =
        variantId === undefined || variantId === null
          ? setCartItemQuantity(current, productId, quantity)
          : setCartLineQuantity(current, cartLineKey({ productId, variantId }), quantity);
      // An emptied cart cannot keep a coupon: the code is cleared with it.
      if (items.length === 0) {
        setCouponCodeState(null);
      }
      commit({ items, idempotencyKey: generateIdempotencyKey() });
    },
    [commit],
  );

  const removeItem = useCallback(
    (productId: string, variantId?: string | null) => {
      const current = stateRef.current.items;
      const items =
        variantId === undefined || variantId === null
          ? removeCartItem(current, productId)
          : removeCartLine(current, cartLineKey({ productId, variantId }));
      if (items.length === current.length) {
        return;
      }
      if (items.length === 0) {
        setCouponCodeState(null);
      }
      commit({ items, idempotencyKey: generateIdempotencyKey() });
    },
    [commit],
  );

  const clearCart = useCallback(() => {
    if (stateRef.current.items.length === 0) {
      return;
    }
    setCouponCodeState(null);
    commit(createEmptyCartState());
  }, [commit]);

  const getQuantity = useCallback(
    (productId: string, variantId?: string | null) =>
      state.items.find(
        (item) =>
          item.productId === productId &&
          (variantId === undefined || variantId === null
            ? item.variantId === undefined
            : item.variantId === variantId),
      )?.quantity ?? 0,
    [state.items],
  );

  const value = useMemo<StorefrontCartContextValue>(
    () => ({
      shopSlug,
      items: state.items,
      totalCount: computeCartCount(state.items),
      subtotal: computeCartSubtotal(state.items),
      idempotencyKey: state.idempotencyKey,
      hydrated,
      couponCode,
      setCouponCode,
      addItem,
      setQuantity,
      removeItem,
      clearCart,
      clear: clearCart,
      getQuantity,
    }),
    [
      shopSlug,
      state,
      hydrated,
      couponCode,
      setCouponCode,
      addItem,
      setQuantity,
      removeItem,
      clearCart,
      getQuantity,
    ],
  );

  return (
    <StorefrontCartContext.Provider value={value}>{children}</StorefrontCartContext.Provider>
  );
}
