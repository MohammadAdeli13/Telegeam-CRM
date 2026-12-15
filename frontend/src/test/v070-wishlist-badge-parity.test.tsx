import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { apiClient } from '@/shared/api/client';
import {
  favoriteIdsKey,
  favoriteProductsKey,
  favoriteSummaryKey,
  useFavoriteProducts,
  useFavoriteShop,
} from '@/features/storefront/wishlist';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

const SHOP = 'demo-shop';
const PRODUCT = '11111111-2222-3333-4444-555555555555';

const summaryOf = (count: number) => ({ isFavoriteShop: false, favoriteProductCount: count });
const emptyPage = { items: [], productIds: [], total: 0 };

/**
 * 3.3 — «the tab badge and the favourites page must read the same number».
 *
 * The badge reads `/favorites/summary.favoriteProductCount` while the list reads
 * `/favorites/products`, so the two only agree if a product write moves the cached summary
 * in the same tick. These tests drive the real hooks against a real `QueryClient` and a
 * server that answers with its own count, which is what the storefront does.
 */
describe('3.3 — favourite count parity', () => {
  let serverCount = 2;

  beforeEach(() => {
    serverCount = 2;
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();

    getMock.mockImplementation(
      async (path) =>
        ({
          data: String(path).endsWith('favorites/summary') ? summaryOf(serverCount) : emptyPage,
          response: new Response(),
        }) as never,
    );
    postMock.mockImplementation(async () => {
      serverCount = 3;
      return {
        data: { isFavorite: true },
        response: new Response(JSON.stringify({ isFavorite: true })),
      } as never;
    });
    deleteMock.mockImplementation(async () => {
      serverCount = 2;
      return {
        data: { isFavorite: false },
        response: new Response(JSON.stringify({ isFavorite: false })),
      } as never;
    });
  });

  function renderWishlist() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(favoriteIdsKey(SHOP), []);
    queryClient.setQueryData(favoriteProductsKey(SHOP), emptyPage);
    queryClient.setQueryData(favoriteSummaryKey(SHOP), summaryOf(2));

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const rendered = renderHook(
      () => ({
        products: useFavoriteProducts(SHOP, true),
        shop: useFavoriteShop(SHOP, true),
      }),
      { wrapper },
    );
    return { ...rendered, queryClient };
  }

  it('moves the badge and the list together, then lets the server settle the number', async () => {
    const { result, queryClient } = renderWishlist();

    await waitFor(() => expect(result.current.products.ids).not.toBeNull());
    expect(result.current.shop.count).toBe(2);

    await act(async () => {
      result.current.products.toggle(PRODUCT, true);
    });

    // No refetch has landed yet: the optimistic write is what the paged tab shows.
    await waitFor(() => expect(result.current.products.isFavorite(PRODUCT)).toBe(true));
    expect(
      queryClient.getQueryData<{ favoriteProductCount: number }>(favoriteSummaryKey(SHOP))
        ?.favoriteProductCount,
    ).toBe(3);
    expect(result.current.shop.count).toBe(3);

    // The invalidated summary refetches against a server that agrees — no drift, no blank.
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current.shop.count).toBe(3);
    expect(result.current.products.isFavorite(PRODUCT)).toBe(true);

    await act(async () => {
      result.current.products.toggle(PRODUCT, false);
    });
    await waitFor(() => expect(result.current.products.isFavorite(PRODUCT)).toBe(false));
    expect(result.current.shop.count).toBe(2);

    await waitFor(() => expect(result.current.shop.count).toBe(2));
  });

  it('rolls the badge back with the list when the write is refused', async () => {
    const { result, queryClient } = renderWishlist();

    await waitFor(() => expect(result.current.products.ids).not.toBeNull());
    postMock.mockImplementation(async () => {
      throw new Error('offline');
    });

    await act(async () => {
      result.current.products.toggle(PRODUCT, true);
    });
    await waitFor(() => expect(result.current.products.failure).toBe(true));

    // Both the ids cache and the summary go back to the single server value — a failed
    // write must never leave the badge one ahead of the list.
    expect(
      queryClient.getQueryData<{ favoriteProductCount: number }>(favoriteSummaryKey(SHOP))
        ?.favoriteProductCount,
    ).toBe(2);
    expect(result.current.shop.count).toBe(2);
    expect(result.current.products.isFavorite(PRODUCT)).toBe(false);
  });
});
