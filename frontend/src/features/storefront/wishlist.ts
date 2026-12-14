import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '@/shared/api/client';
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
 *  - the back-in-stock waiting list is a *session mirror*: the PDP seeds it from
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

export const favoriteIdsKey = (shopSlug: string) => ['storefront-favorite-ids', shopSlug] as const;
export const favoriteSummaryKey = (shopSlug: string) => ['storefront-favorites-summary', shopSlug] as const;
export const favoriteProductsKey = (shopSlug: string) => ['storefront-favorites-products', shopSlug] as const;
export const favoriteShopsKey = () => ['storefront-favorite-shops'] as const;
export const backInStockKey = (shopSlug: string) => ['storefront-back-in-stock', shopSlug] as const;
export const backInStockStatusKey = (shopSlug: string, productId: string) =>
  ['storefront-back-in-stock-status', shopSlug, productId] as const;

function shopPath(shopSlug: string, suffix: string): string {
  return `/api/v1/storefront/${encodeURIComponent(shopSlug)}/${suffix}`;
}

function requestFailed(status: number): Error {
  return Object.assign(new Error(`wishlist_request_failed_${status}`), { status });
}

/** Unwraps one route call; any non-2xx (or a transport error) throws with its status. */
async function readJson<T>(call: Promise<WishlistRouteResult>): Promise<T> {
  const { data, error, response } = await call;
  if (error || !response?.ok) {
    throw requestFailed(response?.status ?? 0);
  }
  return data as T;
}

function statusOf(error: unknown): number {
  return error && typeof error === 'object' && 'status' in error
    ? Number((error as { status?: number }).status ?? 0)
    : 0;
}

/** One written list → `Set` for O(1) lookups in a grid of cards. */
function toIdList(value: unknown): string[] {
  return Array.isArray(value) ? (value as string[]) : [];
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
      const optimistic = next
        ? previous.includes(productId)
          ? previous
          : [productId, ...previous]
        : previous.filter((id) => id !== productId);
      queryClient.setQueryData(favoriteIdsKey(shopSlug), optimistic);
      setFailure(false);
      return { previous };
    },
    onError: (_error, _variables, context) => {
      queryClient.setQueryData(favoriteIdsKey(shopSlug), context?.previous ?? []);
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      // Mark the aggregate readers stale without a network call: they refetch the
      // next time the favourites page or the header mounts.
      queryClient.invalidateQueries({ queryKey: favoriteProductsKey(shopSlug), refetchType: 'none' });
      queryClient.invalidateQueries({ queryKey: favoriteSummaryKey(shopSlug), refetchType: 'none' });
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
      setFailure(false);
      return { previousList, previousIds };
    },
    onError: (_error, _productId, context) => {
      if (context?.previousList) {
        queryClient.setQueryData(favoriteProductsKey(shopSlug), context.previousList);
      }
      if (context?.previousIds) {
        queryClient.setQueryData(favoriteIdsKey(shopSlug), context.previousIds);
      }
      triggerHaptic('error');
      setFailure(true);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: favoriteSummaryKey(shopSlug), refetchType: 'none' });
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
 * seeded by the PDP (`GET …/back-in-stock`) and written by every bell.
 */
export function useBackInStock(shopSlug: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<{ message: 'failed' | 'alreadyBack' } | null>(null);

  const waitingQuery = useQuery({
    queryKey: backInStockKey(shopSlug),
    // Never fetched: the PDP seeds it from the per-product route, the cards only
    // read/write it. `enabled: false` keeps the catalogue at one request.
    enabled: false,
    initialData: [] as string[],
    staleTime: Infinity,
    queryFn: () => Promise.resolve([] as string[]),
  });

  const writeWaiting = useCallback(
    (productId: string, waiting: boolean) => {
      queryClient.setQueryData<string[]>(backInStockKey(shopSlug), (current) => {
        const list = toIdList(current);
        if (waiting) return list.includes(productId) ? list : [productId, ...list];
        return list.filter((id) => id !== productId);
      });
    },
    [queryClient, shopSlug],
  );

  const mutation = useMutation({
    mutationFn: async ({ productId, next }: { productId: string; next: boolean }) => {
      const path = shopPath(shopSlug, `products/${encodeURIComponent(productId)}/back-in-stock`);
      if (!next) {
        await readJson<null>(wishlistClient.DELETE(path));
        return false;
      }
      const state = await readJson<{ subscribed?: boolean } | null>(wishlistClient.POST(path));
      return state?.subscribed !== false;
    },
    onMutate: async ({ productId, next }) => {
      await queryClient.cancelQueries({ queryKey: backInStockKey(shopSlug) });
      const previous = toIdList(queryClient.getQueryData(backInStockKey(shopSlug)));
      writeWaiting(productId, next);
      setFailure(null);
      return { previous };
    },
    onError: (error, _variables, context) => {
      queryClient.setQueryData(backInStockKey(shopSlug), context?.previous ?? []);
      triggerHaptic('error');
      setFailure({ message: statusOf(error) === 409 ? 'alreadyBack' : 'failed' });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: favoriteProductsKey(shopSlug), refetchType: 'none' });
    },
  });

  const { mutate } = mutation;
  const toggle = useCallback(
    (productId: string, next: boolean) => {
      if (!enabled) return;
      triggerHaptic('selection');
      mutate({ productId, next });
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
    isWaiting: (productId: string) => ids.has(productId),
    toggle,
    seed: writeWaiting,
    failure,
  };
}

/** The PDP's own read of `GET …/back-in-stock` (route 6), seeded into the list. */
export function useBackInStockStatus(shopSlug: string, productId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: backInStockStatusKey(shopSlug, productId),
    enabled: Boolean(shopSlug && productId) && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const data = await readJson<{ subscribed?: boolean } | null>(
        wishlistClient.GET(shopPath(shopSlug, `products/${encodeURIComponent(productId)}/back-in-stock`)),
      );
      return Boolean(data?.subscribed);
    },
  });

  useEffect(() => {
    if (statusQuery.data === undefined) return;
    queryClient.setQueryData<string[]>(backInStockKey(shopSlug), (current) => {
      const list = toIdList(current);
      if (statusQuery.data) return list.includes(productId) ? list : [productId, ...list];
      return list.filter((id) => id !== productId);
    });
  }, [productId, queryClient, shopSlug, statusQuery.data]);

  return statusQuery;
}

