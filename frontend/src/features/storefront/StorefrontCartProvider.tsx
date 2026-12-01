import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StorefrontCartContext, type StorefrontCartContextValue } from './cart-context';
import {
  addCartItem,
  computeCartCount,
  computeCartSubtotal,
  createEmptyCartState,
  generateIdempotencyKey,
  loadCartState,
  removeCartItem,
  saveCartState,
  setCartItemQuantity,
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
  // Mirror of `state` so a mutation can compute + persist the next value outside
  // the `setState` updater (writing storage inside an updater runs twice under
  // StrictMode and is not a pure render function).
  const stateRef = useRef(state);

  // Slug change = a different shop's cart. Read it (never write it) and mark the
  // provider hydrated. `hydrated` starts false so a page can render its skeleton
  // on the very first frame.
  useEffect(() => {
    const next = loadCartState(shopSlug);
    stateRef.current = next;
    setState(next);
    setHydrated(true);
  }, [shopSlug]);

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
    (productId: string, quantity: number) => {
      const items = setCartItemQuantity(stateRef.current.items, productId, quantity);
      commit({ items, idempotencyKey: generateIdempotencyKey() });
    },
    [commit],
  );

  const removeItem = useCallback(
    (productId: string) => {
      const items = removeCartItem(stateRef.current.items, productId);
      if (items.length === stateRef.current.items.length) {
        return;
      }
      commit({ items, idempotencyKey: generateIdempotencyKey() });
    },
    [commit],
  );

  const clearCart = useCallback(() => {
    if (stateRef.current.items.length === 0) {
      return;
    }
    commit(createEmptyCartState());
  }, [commit]);

  const getQuantity = useCallback(
    (productId: string) => state.items.find((item) => item.productId === productId)?.quantity ?? 0,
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
      addItem,
      setQuantity,
      removeItem,
      clearCart,
      clear: clearCart,
      getQuantity,
    }),
    [shopSlug, state, hydrated, addItem, setQuantity, removeItem, clearCart, getQuantity],
  );

  return (
    <StorefrontCartContext.Provider value={value}>{children}</StorefrontCartContext.Provider>
  );
}
