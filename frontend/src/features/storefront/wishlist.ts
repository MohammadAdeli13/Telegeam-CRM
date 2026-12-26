import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { apiClient, extractProblemCode } from '@/shared/api/client';
import { getSession } from '@/shared/api/session';
import { triggerHaptic } from '@/shared/lib/telegram';
import type { components } from '@/types/api';

/**
 * v0.6.0 §8.1 — buyer wishlist + back-in-stock, one module.
 *
 * State ownership (contract §1.2 law 2):
 *  - every list/flags value lives in the TanStack cache, never copied into local
 *    state — `useFavoriteProducts`, `useFavoriteShop`, `useFavoriteShops` are thin
 *    readers of the same keys, so a heart pressed on a catalogue card and on the
 *    PDP is one value with one writer;
 *  - `failure` is the only local state: a boolean latch that renders the
 *    `role="status"` line (the repo has no toast primitive, and an inline live
 *    region is what every other storefront surface uses);
 *  - the back-in-stock waiting list is a *session mirror*: the PDP seeds it from the
 *    product payload's `isSubscribed` (v0.4.1 §D.4 F2) and refreshes it from
 *    `GET …/back-in-stock`, cards only write to it, so a grid of sold-out tiles
 *    costs one request, not one per card.
 *
 * Every write is optimistic with rollback (contract §1.1): `onMutate` snapshots
 * the ids array and paints the new state, `onError` restores it, drops the
 * `error` haptic and raises the status line.
 *
 * Public web (`allowPublicWebCatalog`, no `initData`) is enforced by the callers:
 * every hook takes an `enabled` flag and the shell passes `false` there, so the
 * browser branch issues zero authenticated `/favorites` requests.
 */
export type FavoriteProductCard = components['schemas']['StorefrontProductSummaryDto'];

/** `FavoritesService.NormalizePaging` caps `pageSize` at 50 — the hydration limit. */
const MAX_FAVORITE_IDS = 50;

export interface FavoriteShop {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  savedAtUtc: string;
}

export interface FavoriteProductPage {
  items: FavoriteProductCard[];
  total: number;
  page: number;
  pageSize: number;
  productIds: string[];
}

interface FavoriteSummary {
  isFavoriteShop: boolean;
  favoriteProductCount: number;
}

/**
 * 3.3 — the tab badge («علاقه‌مندی‌های من») and the favourites page must always read the same
 * number. The badge comes from `/favorites/summary` while the list comes from
 * `/favorites/products`, so a product toggle used to leave the badge stale until some later
 * mount. Every product write now moves the cached summary by one in the same tick, and the
 * server's own count replaces it when the invalidated query refetches.
 */
function shiftFavoriteCount(queryClient: QueryClient, shopSlug: string, delta: number): void {
  if (delta === 0) {
    return;
  }
  const key = favoriteSummaryKey(shopSlug);
  const current = queryClient.getQueryData<FavoriteSummary>(key);
  if (!current) {
    return;
  }
  queryClient.setQueryData<FavoriteSummary>(key, {
    ...current,
    favoriteProductCount: Math.max(0, current.favoriteProductCount + delta),
  });
}

/**
 * The v0.6.0 wishlist routes are not in `src/types/api.d.ts` yet — LANE B
 * regenerates `contracts/openapi.json`, so this wave types them through the same
 * client instance (the bridge `StorefrontLayout` already uses for
 * `/api/v1/public/config`).
 */
interface WishlistRouteInit {
  params?: { path?: Record<string, string>; query?: Record<string, unknown> };
}

interface WishlistRouteResult {
  data?: unknown;
  error?: unknown;
  response: Response;
}

type WishlistRoute = (path: string, init?: WishlistRouteInit) => Promise<WishlistRouteResult>;

const wishlistClient = apiClient as unknown as {
  GET: WishlistRoute;
  POST: WishlistRoute;
  DELETE: WishlistRoute;
};

const userKey = () => getSession()?.user.id ?? 'anon';
export const favoriteIdsKey = (shopSlug: string) => ['storefront-favorite-ids', shopSlug, userKey()] as const;
export const favoriteSummaryKey = (shopSlug: string) => ['storefront-favorites-summary', shopSlug, userKey()] as const;
export const favoriteProductsKey = (shopSlug: string) => ['storefront-favorites-products', shopSlug, userKey()] as const;
export const favoriteShopsKey = () => ['storefront-favorite-shops', userKey()] as const;
export const backInStockKey = (shopSlug: string) => ['storefront-back-in-stock', shopSlug, userKey()] as const;
export const backInStockStatusKey = (shopSlug: string, productId: string) =>
  ['storefront-back-in-stock-status', shopSlug, productId, userKey()] as const;

/**
 * The product detail query (`GET /storefront/{slug}/products/{id}`).
 *
 * v0.4.1 §D.4 F2 — this payload already carries the server's own `isSubscribed`
 * answer (computed from the same `UserId` the write route uses, §D.3). The key
 * lives here because the back-in-stock write is now a *second* writer of that
 * field: on a successful subscribe/revoke the mutation moves the cached product
 * with the flag, so the PDP can never paint a stale `isSubscribed` after a
 * navigation or a refetch inside the stale window.
 */
export const storefrontProductKey = (shopSlug: string, productId: string) =>
  ['storefront-product', shopSlug, productId, userKey()] as const;

type StorefrontProductDetail = components['schemas']['StorefrontProductDetailDto'];

function shopPath(shopSlug: string, suffix: string): string {
  return `/api/v1/storefront/${encodeURIComponent(shopSlug)}/${suffix}`;
}

function requestFailed(status: number, code?: string): Error {
  return Object.assign(new Error(`wishlist_request_failed_${status}`), { status, code });
}

/** Unwraps one route call; any non-2xx (or a transport error) throws with its status. */
async function readJson<T>(call: Promise<WishlistRouteResult>): Promise<T> {
  const { data, error, response } = await call;
  if (error || !response?.ok) {
    // The problem body carries the code that tells the two 409/422 refusals apart;
    // a transport failure has neither, so both stay `undefined`.
    throw requestFailed(response?.status ?? 0, extractProblemCode(error) ?? undefined);
  }
  return data as T;
}

function statusOf(error: unknown): number {
  return error && typeof error === 'object' && 'status' in error
    ? Number((error as { status?: number }).status ?? 0)
    : 0;
}

function codeOf(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error
    ? ((error as { code?: unknown }).code as string | undefined) ?? null
    : null;
}

/** The four `storefront.backInStock.*` failure leaves (v0.4.0 §7.3). */
export type BackInStockFailure =
  | 'failed'
  | 'alreadyBack'
  | 'productInStock'
  | 'productNotAvailable';

/**
 * Maps one refused subscribe/revoke to its copy leaf. The code wins over the
 * status: `product_in_stock` (409) and `product_not_available` (422) are the two
 * refusals the server actually explains, and a 409 with no code is the legacy
 * "the product came back, refresh" answer.
 */
export function backInStockFailure(error: unknown): BackInStockFailure {
  switch (codeOf(error)) {
    case 'product_in_stock':
      return 'productInStock';
    case 'product_not_available':
      return 'productNotAvailable';
    default:
      return statusOf(error) === 409 ? 'alreadyBack' : 'failed';
  }
}

/** One written list → `Set` for O(1) lookups in a grid of cards. */
function toIdList(value: unknown): string[] {
  return Array.isArray(value) ? (value as string[]) : [];
}

/**
 * The single writer of a shop's waiting list. Three callers feed it — the product
 * payload seed, the route-6 refresh and the optimistic toggle — so they all go
 * through one idempotent write instead of three copies of the same reducer.
 */
/**
 * v0.7.0 — the waiting list is a flat id set. A variant subscription is stored under
 * `productId:variantId`, so two options of one product track independently, while a
 * product-level subscription keeps the bare id (the pre-v0.7.0 shape).
 */
function waitingId(productId: string, variantId?: string | null): string {
  return variantId ? `${productId}:${variantId}` : productId;
}

function setWaiting(
  queryClient: QueryClient,
  shopSlug: string,
  productId: string,
  waiting: boolean,
): void {
  queryClient.setQueryData<string[]>(backInStockKey(shopSlug), (current) => {
    const list = toIdList(current);
    if (waiting) return list.includes(productId) ? list : [productId, ...list];
    return list.filter((id) => id !== productId);
  });
}

/**
 * The wishlist of *this* shop: `ids` hydrates every heart in one pass
 * (contract §8.1 route 1 returns the flat `productIds` array for exactly this),
 * `toggle` is the optimistic writer.
 */
export function useFavoriteProducts(shopSlug: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState(false);

  const idsQuery = useQuery({
    queryKey: favoriteIdsKey(shopSlug),
    enabled: Boolean(shopSlug) && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const page = await readJson<FavoriteProductPage | null>(
        wishlistClient.GET(shopPath(shopSlug, 'favorites/products'), {
          params: { query: { page: 1, pageSize: MAX_FAVORITE_IDS } },
        }),
      );
      return toIdList(page?.productIds);
    },
  });

  const mutation = useMutation({
    mutationFn: async ({ productId, next }: { productId: string; next: boolean }) => {
      const path = shopPath(shopSlug, `favorites/products/${encodeURIComponent(productId)}`);
      if (!next) {
        await readJson<null>(wishlistClient.DELETE(path));
        return false;
      }
      const state = await readJson<{ isFavorite?: boolean } | null>(wishlistClient.POST(path));
      return state?.isFavorite !== false;
    },
    onMutate: async ({ productId, next }) => {
      await queryClient.cancelQueries({ queryKey: favoriteIdsKey(shopSlug) });
      const previous = toIdList(queryClient.getQueryData(favoriteIdsKey(shopSlug)));
      const alreadySaved = previous.includes(productId);
      const optimistic = next
        ? alreadySaved
          ? previous
          : [productId, ...previous]
        : previous.filter((id) => id !== productId);
      queryClient.setQueryData(favoriteIdsKey(shopSlug), optimistic);
      // 3.3 — the badge moves with the list, in the same tick.
      const countDelta = next === alreadySaved ? 0 : next ? 1 : -1;
      shiftFavoriteCount(queryClient, shopSlug, countDelta);
      setFailure(false);
      return { previous, countDelta };
    },
    onError: (_error, _variables, context) => {
      queryClient.setQueryData(favoriteIdsKey(shopSlug), context?.previous ?? []);
      shiftFavoriteCount(queryClient, shopSlug, -(context?.countDelta ?? 0));
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      // Mark the aggregate readers stale without a network call: they refetch the
      // next time the favourites page or the header mounts. The summary keeps its cached
      // number (invalidating never blanks data) and reconciles against the server while the
      // tab bar is on screen, so the badge cannot drift from the list it labels.
      queryClient.invalidateQueries({ queryKey: favoriteProductsKey(shopSlug), refetchType: 'none' });
      queryClient.invalidateQueries({ queryKey: favoriteSummaryKey(shopSlug), refetchType: 'active' });
    },
  });

  const { mutate } = mutation;
  const toggle = useCallback(
    (productId: string, next: boolean) => {
      triggerHaptic('selection');
      mutate({ productId, next });
    },
    [mutate],
  );

  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(() => {
      setFailure(false);
    }, 5_000);
    return () => {
      clearTimeout(timer);
    };
  }, [failure]);

  const ids = idsQuery.data ? new Set(idsQuery.data) : null;

  return {
    ids,
    isFavorite: (productId: string) => ids?.has(productId) ?? false,
    toggle,
    pending: mutation.isPending,
    failure,
  };
}

/** «Save this shop» — one boolean from `GET …/favorites/summary` (route 7). */
export function useFavoriteShop(shopSlug: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState(false);

  const summaryQuery = useQuery({
    queryKey: favoriteSummaryKey(shopSlug),
    enabled: Boolean(shopSlug) && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const data = await readJson<FavoriteSummary | null>(
        wishlistClient.GET(shopPath(shopSlug, 'favorites/summary')),
      );
      return {
        isFavoriteShop: Boolean(data?.isFavoriteShop),
        favoriteProductCount: Number(data?.favoriteProductCount ?? 0),
      } satisfies FavoriteSummary;
    },
  });

  const isSaved = summaryQuery.data?.isFavoriteShop ?? false;

  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      const path = shopPath(shopSlug, 'favorite');
      if (!next) {
        await readJson<null>(wishlistClient.DELETE(path));
        return false;
      }
      const state = await readJson<{ isFavorite?: boolean } | null>(wishlistClient.POST(path));
      return state?.isFavorite !== false;
    },
    onMutate: async (next: boolean) => {
      await queryClient.cancelQueries({ queryKey: favoriteSummaryKey(shopSlug) });
      const previous = queryClient.getQueryData<FavoriteSummary>(favoriteSummaryKey(shopSlug));
      queryClient.setQueryData<FavoriteSummary>(favoriteSummaryKey(shopSlug), {
        isFavoriteShop: next,
        favoriteProductCount: previous?.favoriteProductCount ?? 0,
      });
      setFailure(false);
      return { previous };
    },
    onError: (_error, _next, context) => {
      if (context?.previous) {
        queryClient.setQueryData(favoriteSummaryKey(shopSlug), context.previous);
      }
      queryClient.invalidateQueries({ queryKey: favoriteSummaryKey(shopSlug), refetchType: 'none' });
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: favoriteShopsKey(), refetchType: 'none' });
    },
  });

  const { mutate } = mutation;
  const toggle = useCallback(() => {
    triggerHaptic('selection');
    mutate(!isSaved);
  }, [isSaved, mutate]);

  return { isSaved, count: summaryQuery.data?.favoriteProductCount ?? 0, toggle, failure };
}

/**
 * The favourites page's product list — route 1 again, but keeping the cards.
 * The response also carries `productIds`, so one request hydrates both the page
 * and every heart on every other surface (single source of truth, law 2).
 *
 * `remove` is the page's quick action: it drops the row from the list cache and
 * the id from the heart set in the same `onMutate`, then rolls both back on error.
 */
export function useFavoriteProductList(shopSlug: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState(false);

  const query = useQuery({
    queryKey: favoriteProductsKey(shopSlug),
    enabled: Boolean(shopSlug) && enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const page = await readJson<FavoriteProductPage | null>(
        wishlistClient.GET(shopPath(shopSlug, 'favorites/products'), {
          params: { query: { page: 1, pageSize: MAX_FAVORITE_IDS } },
        }),
      );
      const resolved: FavoriteProductPage = page ?? {
        items: [],
        total: 0,
        page: 1,
        pageSize: MAX_FAVORITE_IDS,
        productIds: [],
      };
      queryClient.setQueryData(favoriteIdsKey(shopSlug), toIdList(resolved.productIds));
      return resolved;
    },
  });

  const mutation = useMutation({
    mutationFn: async (productId: string) => {
      await readJson<null>(
        wishlistClient.DELETE(shopPath(shopSlug, `favorites/products/${encodeURIComponent(productId)}`)),
      );
      return productId;
    },
    onMutate: async (productId: string) => {
      await queryClient.cancelQueries({ queryKey: favoriteProductsKey(shopSlug) });
      const previousList = queryClient.getQueryData<FavoriteProductPage>(favoriteProductsKey(shopSlug));
      const previousIds = toIdList(queryClient.getQueryData(favoriteIdsKey(shopSlug)));
      if (previousList) {
        queryClient.setQueryData<FavoriteProductPage>(favoriteProductsKey(shopSlug), {
          ...previousList,
          items: previousList.items.filter((item) => item.id !== productId),
          productIds: previousList.productIds.filter((id) => id !== productId),
          total: Math.max(0, previousList.total - 1),
        });
      }
      queryClient.setQueryData(
        favoriteIdsKey(shopSlug),
        previousIds.filter((id) => id !== productId),
      );
      // 3.3 — the badge follows the removed row instead of waiting for a refetch.
      const countDelta = previousIds.includes(productId) ? -1 : 0;
      shiftFavoriteCount(queryClient, shopSlug, countDelta);
      setFailure(false);
      return { previousList, previousIds, countDelta };
    },
    onError: (_error, _productId, context) => {
      if (context?.previousList) {
        queryClient.setQueryData(favoriteProductsKey(shopSlug), context.previousList);
      }
      if (context?.previousIds) {
        queryClient.setQueryData(favoriteIdsKey(shopSlug), context.previousIds);
      }
      shiftFavoriteCount(queryClient, shopSlug, -(context?.countDelta ?? 0));
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: favoriteSummaryKey(shopSlug), refetchType: 'active' });
    },
  });

  const { mutate } = mutation;
  const remove = useCallback(
    (productId: string) => {
      triggerHaptic('selection');
      mutate(productId);
    },
    [mutate],
  );

  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(() => {
      setFailure(false);
    }, 5_000);
    return () => {
      clearTimeout(timer);
    };
  }, [failure]);

  return {
    items: query.data?.items ?? [],
    total: query.data?.total ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    remove,
    failure,
  };
}

/** «فروشگاه‌های محبوب من» — the user-level list (route 8), newest first. */
export function useFavoriteShops(enabled: boolean) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState(false);

  const shopsQuery = useQuery({
    queryKey: favoriteShopsKey(),
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const data = await readJson<{ items?: FavoriteShop[] } | null>(
        wishlistClient.GET('/api/v1/customer/favorite-shops'),
      );
      return data?.items ?? [];
    },
  });

  const mutation = useMutation({
    mutationFn: async (slug: string) => {
      await readJson<null>(wishlistClient.DELETE(shopPath(slug, 'favorite')));
      return slug;
    },
    onMutate: async (slug: string) => {
      await queryClient.cancelQueries({ queryKey: favoriteShopsKey() });
      const previous = queryClient.getQueryData<FavoriteShop[]>(favoriteShopsKey()) ?? [];
      queryClient.setQueryData(
        favoriteShopsKey(),
        previous.filter((shop) => shop.slug !== slug),
      );
      setFailure(false);
      return { previous };
    },
    onError: (_error, _slug, context) => {
      queryClient.setQueryData(favoriteShopsKey(), context?.previous ?? []);
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: favoriteShopsKey(), refetchType: 'none' });
    },
  });

  const { mutate } = mutation;
  const remove = useCallback(
    (slug: string) => {
      triggerHaptic('selection');
      mutate(slug);
    },
    [mutate],
  );

  return {
    shops: shopsQuery.data ?? [],
    isLoading: shopsQuery.isLoading,
    isError: shopsQuery.isError,
    refetch: shopsQuery.refetch,
    remove,
    failure,
  };
}

/**
 * «خبرم کن موجود شد» toggle. A waiting list lives in one cache entry per shop,
 * seeded by the PDP and written by every bell.
 *
 * v0.4.1 §D-BIS-1 — a registered subscription used to be known to the client only
 * through route 6 (`GET …/products/{id}/back-in-stock`), a *second* request that
 * could 401/404/dead-network while the product payload itself already answered
 * (`isSubscribed`, §D.4 F2). The list therefore starts empty, the badge renders
 * unselected, and the shopper cannot tell «never registered» from «registered but
 * the read failed» — the reported «the bell reverts after a reload» defect.
 * The payload now seeds the list and a failed route 6 is a no-answer, not a `false`.
 *
 * The four failure leaves are distinct messages, not four ways to say «failed»:
 *  - `failed` — the write genuinely failed (transport, 5xx, rate limit);
 *  - `alreadyBack` — an uncoded 409: the legacy "this product is back, refresh" row;
 *  - `productInStock` — 409 `product_in_stock`: the product is buyable right now,
 *    so the copy points at the buy button instead of the bell;
 *  - `productNotAvailable` — 422 `product_not_available`: the product was withdrawn
 *    from sale, so a notification would never fire.
 * `BackInStockService.SubscribeAsync` is the only writer of those two codes, so the
 * code — not the status — decides the message: a 409 can be either of the first two.
 */
export function useBackInStock(
  shopSlug: string,
  enabled: boolean,
  /**
   * The product payload's own answer (`StorefrontProductDetailDto.isSubscribed`).
   * `isSubscribed: undefined` (payload still loading, or a product route that did
   * not answer) leaves the list untouched; `false` is an explicit «not subscribed».
   */
  authoritative?: { productId: string; isSubscribed: boolean | undefined },
) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<{ message: BackInStockFailure } | null>(null);

  const waitingQuery = useQuery({
    queryKey: backInStockKey(shopSlug),
    // Never fetched: the PDP seeds it from the per-product payload, the cards only
    // read/write it. `enabled: false` keeps the catalogue at one request.
    enabled: false,
    initialData: [] as string[],
    staleTime: Infinity,
    queryFn: () => Promise.resolve([] as string[]),
  });

  const writeWaiting = useCallback(
    (productId: string, waiting: boolean) => {
      setWaiting(queryClient, shopSlug, productId, waiting);
    },
    [queryClient, shopSlug],
  );

  const authoritativeProductId = authoritative?.productId ?? '';
  const authoritativeSubscribed = authoritative?.isSubscribed;

  useEffect(() => {
    if (!shopSlug || !authoritativeProductId) return;
    if (typeof authoritativeSubscribed !== 'boolean') return;
    setWaiting(queryClient, shopSlug, authoritativeProductId, authoritativeSubscribed);
  }, [authoritativeProductId, authoritativeSubscribed, queryClient, shopSlug]);

  const mutation = useMutation({
    mutationFn: async ({
      productId,
      variantId,
      next,
    }: {
      productId: string;
      variantId?: string | null;
      next: boolean;
    }) => {
      // v0.7.0 — `variantId` is an optional *query* param on this route, so the same
      // subscription endpoint tracks one option instead of the whole product.
      const suffix = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
      const path =
        shopPath(shopSlug, `products/${encodeURIComponent(productId)}/back-in-stock`) + suffix;
      if (!next) {
        await readJson<null>(wishlistClient.DELETE(path));
        return false;
      }
      const state = await readJson<{ subscribed?: boolean } | null>(wishlistClient.POST(path));
      return state?.subscribed !== false;
    },
    onMutate: async ({ productId, variantId, next }) => {
      await queryClient.cancelQueries({ queryKey: backInStockKey(shopSlug) });
      const previous = toIdList(queryClient.getQueryData(backInStockKey(shopSlug)));
      writeWaiting(waitingId(productId, variantId), next);
      setFailure(null);
      return { previous };
    },
    /**
     * v0.4.1 §D-BIS-4 — a successful write moves the cached product and the cached
     * route-6 answer with it. Without this the PDP could re-seed `false` from a
     * pre-write payload (remount) or from a stale route-6 entry (unsubscribe wrote
     * the list, but the 60 s status cache still said `subscribed: true`) and the
     * bell would silently revert.
     */
    onSuccess: (subscribed, { productId, variantId }) => {
      // A variant subscription never rewrites the product-level `isSubscribed` flag the
      // payload carries — that flag describes the whole product, not the chosen option —
      // but it must move the variant's own cached status read, or the next mount inside
      // the 60 s stale window would paint the pre-write answer back over the write.
      if (variantId) {
        queryClient.setQueryData<{ subscribed: boolean }>(
          [...backInStockStatusKey(shopSlug, productId), variantId],
          { subscribed },
        );
        return;
      }
      const productKey = storefrontProductKey(shopSlug, productId);
      const cachedProduct = queryClient.getQueryData<StorefrontProductDetail | null>(productKey);
      if (cachedProduct) {
        queryClient.setQueryData<StorefrontProductDetail>(productKey, {
          ...cachedProduct,
          isSubscribed: subscribed,
        });
      }
      queryClient.setQueryData<{ subscribed: boolean }>(
        backInStockStatusKey(shopSlug, productId),
        { subscribed },
      );
    },
    onError: (error, _variables, context) => {
      queryClient.setQueryData(backInStockKey(shopSlug), context?.previous ?? []);
      triggerHaptic('error');
      setFailure({ message: backInStockFailure(error) });
    },
    onSettled: (_data, _error, { productId }) => {
      queryClient.invalidateQueries({ queryKey: favoriteProductsKey(shopSlug), refetchType: 'none' });
      // Mark stale without refetching: the cached flag is already correct after
      // onSuccess (and rolled back after onError); the next mount/refetch of the
      // PDP reconciles against the server instead of resurrecting the old value.
      queryClient.invalidateQueries({
        queryKey: storefrontProductKey(shopSlug, productId),
        refetchType: 'none',
      });
    },
  });

  const { mutate } = mutation;
  const toggle = useCallback(
    (productId: string, next: boolean, variantId?: string | null) => {
      if (!enabled) return;
      triggerHaptic('selection');
      mutate({ productId, variantId, next });
    },
    [enabled, mutate],
  );

  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(() => {
      setFailure(null);
    }, 5_000);
    return () => {
      clearTimeout(timer);
    };
  }, [failure]);

  const ids = new Set(toIdList(waitingQuery.data));

  return {
    isWaiting: (productId: string, variantId?: string | null) =>
      ids.has(waitingId(productId, variantId)),
    toggle,
    seed: writeWaiting,
    failure,
  };
}

/**
 * The PDP's refresh read of `GET …/products/{id}/back-in-stock` (route 6).
 *
 * v0.4.1 §D.4 F2/F4 — this route is a *refresh*, never the source of truth: the
 * product payload already carries `isSubscribed`. A 401 (session still resolving,
 * or a token the write route would reject anyway), a 404 for a stale short id, or
 * a transport failure therefore resolves to `null` — «no answer» — instead of
 * throwing, surfacing an error state, or latching `false` over a payload seed.
 * Only an explicit `subscribed: false` clears the waiting list.
 */
export function useBackInStockStatus(
  shopSlug: string,
  productId: string,
  enabled: boolean,
  /** v0.7.0 — when set, the status read is scoped to one option of the product. */
  variantId?: string | null,
) {
  const queryClient = useQueryClient();

  /**
   * v0.7.0 — the cache key keeps its pre-v0.7.0 two-element shape for a product-level
   * subscription (`variantId` null) so the toggle's own `setQueryData` in `onSuccess`
   * writes the very key this query reads; a variant subscription appends its id.
   */
  const statusQueryKey = (targetVariantId: string | null | undefined) =>
    targetVariantId
      ? [...backInStockStatusKey(shopSlug, productId), targetVariantId]
      : backInStockStatusKey(shopSlug, productId);

  const statusQuery = useQuery({
    // The variant id is part of the key: two options of one product must not share a
    // cached answer, or switching chips would show the previous option's bell state.
    queryKey: statusQueryKey(variantId),
    enabled: Boolean(shopSlug && productId) && enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<{ subscribed: boolean } | null> => {
      try {
        const suffix = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
        const data = await readJson<{ subscribed?: boolean } | null>(
          wishlistClient.GET(
            shopPath(shopSlug, `products/${encodeURIComponent(productId)}/back-in-stock`) + suffix,
          ),
        );
        return { subscribed: Boolean(data?.subscribed) };
      } catch {
        // Non-fatal by contract: no answer means «keep the payload seed».
        return null;
      }
    },
  });

  const answer = statusQuery.data;

  useEffect(() => {
    if (!answer) return;
    setWaiting(queryClient, shopSlug, waitingId(productId, variantId), answer.subscribed);
  }, [answer, productId, queryClient, shopSlug, variantId]);

  return statusQuery;
}

