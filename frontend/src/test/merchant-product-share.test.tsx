import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { resetPreparedShareCache, warmPreparedShare } from '@/features/storefront/prepared-share-cache';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * W3-6 — merchant product row share, prepared on demand.
 *
 * The row warms ONE prepared message id on intent (`pointerdown` / pointerenter /
 * focus) — never on mount — and the tap handler is synchronous: it consumes the
 * cached id, hands it to `shareMessage`, or falls back to `t.me/share/url` in the
 * same tick. A module-scope rolling budget caps warm requests at 8 per 60 s so a
 * hover pass across a long product list can never spend the user's rate limit.
 */
const { mockRoutes } = vi.hoisted(() => ({ mockRoutes: {} as Record<string, unknown> }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
      POST: vi.fn(),
      PATCH: vi.fn(),
      PUT: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const SHOP_SLUG = 'noor-gallery';
const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';

const tenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: SHOP_SLUG,
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};

const category = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'Mugs',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
};

function makeProduct(index: number) {
  const suffix = `${100 + index}`;
  return {
    id: `00000000-0000-0000-0000-000000000${suffix}`,
    categoryId: category.id,
    name: `Product ${suffix}`,
    nameEn: null,
    description: null,
    price: 250000,
    stock: 5,
    isActive: true,
    primaryImageUrl: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    shortId: `short-${suffix}`,
    miniAppProductUrl: `https://t.me/test_bot/app?startapp=shop_${SHOP_SLUG}__p_short-${suffix}`,
  };
}

const products = [makeProduct(0), makeProduct(1), makeProduct(2)];

function seedMerchantSession() {
  setSession({
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'en',
    },
    tenants: [tenant],
    activeTenant: tenant,
  });
}

function installMiniApp() {
  const shareMessage = vi.fn();
  const openTelegramLink = vi.fn();
  window.Telegram = {
    WebApp: {
      initData: INIT_DATA,
      isVersionAtLeast: () => true,
      shareMessage,
      openTelegramLink,
      HapticFeedback: { notificationOccurred: vi.fn() },
    },
  };
  return { shareMessage, openTelegramLink };
}

function seedProducts(list: ReturnType<typeof makeProduct>[]) {
  mockRoutes['/api/v1/merchant/categories'] = { items: [category] };
  mockRoutes['/api/v1/merchant/products'] = {
    items: list,
    page: 1,
    pageSize: 20,
    total: list.length,
  };
}

function renderProducts() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantProductsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Let the resolved POST settle into the module cache before the next intent. */
async function flushMicrotasks() {
  for (let tick = 0; tick < 8; tick += 1) {
    await Promise.resolve();
  }
}

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function postBodies(): Record<string, unknown>[] {
  return (postMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }?]>).map(
    (call) => call[1]?.body ?? {},
  );
}

beforeEach(() => {
  setAppLanguage('en');
  getMock.mockClear();
  postMock.mockReset();
  resetPreparedShareCache();
  seedMerchantSession();
  seedProducts(products);
});

afterEach(() => {
  delete window.Telegram;
  resetPreparedShareCache();
  vi.restoreAllMocks();
  clearSession();
});

describe('MerchantProductsPage — row share (W3-6)', () => {
  it('posts nothing on mount even with several products', async () => {
    installMiniApp();
    renderProducts();

    expect(await screen.findByText('Product 100')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Share product' })).toHaveLength(3);
    await flushMicrotasks();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('warms exactly once for one product intent, and a second intent inside TTL adds none', async () => {
    installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-row-1' },
      response: new Response(),
    } as never);

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });

    fireEvent.pointerDown(firstShare as HTMLElement);
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/telegram/prepared-share');
    expect(postBodies()[0]).toEqual({
      kind: 'product',
      shopSlug: SHOP_SLUG,
      productId: products[0]?.id,
    });
    expect(postBodies()[0]).not.toHaveProperty('initData');

    await flushMicrotasks();
    fireEvent.pointerDown(firstShare as HTMLElement);
    fireEvent.pointerDown(firstShare as HTMLElement);
    await flushMicrotasks();
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('spends the warm id on the tap: shareMessage opens, openTelegramLink never runs', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-row-1' },
      response: new Response(),
    } as never);

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });
    fireEvent.pointerDown(firstShare as HTMLElement);
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    fireEvent.click(firstShare as HTMLElement);

    expect(shareMessage).toHaveBeenCalledWith('pm-row-1', expect.any(Function));
    expect(openTelegramLink).not.toHaveBeenCalled();
  });

  it('falls back to the legacy share link when the warm request fails', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({ error: { code: 'rate_limited' }, response: new Response() } as never);

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });
    fireEvent.click(firstShare as HTMLElement);

    await waitFor(() => expect(openTelegramLink).toHaveBeenCalledTimes(1));
    const url = String(openTelegramLink.mock.calls[0]?.[0]);
    expect(url.startsWith('https://t.me/share/url?')).toBe(true);
    expect(decodeURIComponent(url)).toContain(products[0]?.miniAppProductUrl ?? '');
    expect(shareMessage).not.toHaveBeenCalled();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shares a cached id immediately, without a tap-time POST', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-seeded' },
      response: new Response(),
    } as never);
    // Seed the module cache the way an intent warm-up would.
    await warmPreparedShare(SHOP_SLUG, products[0]?.id ?? '');

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });
    postMock.mockClear();

    fireEvent.click(firstShare as HTMLElement);

    expect(shareMessage).toHaveBeenCalledWith('pm-seeded', expect.any(Function));
    expect(openTelegramLink).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('warms the id on an uncached first tap and shares it instead of t.me/share/url', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    let resolvePost = (_value: unknown) => undefined as void;
    postMock.mockReturnValue(
      new Promise((resolve) => {
        resolvePost = resolve as (value: unknown) => void;
      }) as never,
    );

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });

    fireEvent.click(firstShare as HTMLElement);

    // The row shows an inline spinner and locks itself while the id is minted.
    await waitFor(() => expect(firstShare).toBeDisabled());
    expect(firstShare?.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');

    resolvePost({ data: { preparedMessageId: 'pm-tap' }, response: new Response() });

    await waitFor(() =>
      expect(shareMessage).toHaveBeenCalledWith('pm-tap', expect.any(Function)),
    );
    expect(openTelegramLink).not.toHaveBeenCalled();
    expect(postMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(firstShare).not.toBeDisabled());
  });

  it('keeps the synchronous legacy fallback on a client without shareMessage', async () => {
    const openTelegramLink = vi.fn();
    window.Telegram = { WebApp: { initData: INIT_DATA, openTelegramLink } };

    renderProducts();
    const [firstShare] = await screen.findAllByRole('button', { name: 'Share product' });

    fireEvent.click(firstShare as HTMLElement);

    // Asserted synchronously after the dispatch: no network round-trip preceded it.
    expect(openTelegramLink).toHaveBeenCalledTimes(1);
    expect(String(openTelegramLink.mock.calls[0]?.[0])).toMatch(/^https:\/\/t\.me\/share\/url\?/);
    expect(postMock).not.toHaveBeenCalled();
  });

  it('caps warm requests at 8 per rolling 60 s', async () => {
    installMiniApp();
    const nine = Array.from({ length: 9 }, (_, index) => makeProduct(index));
    seedProducts(nine);
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-budget' },
      response: new Response(),
    } as never);

    renderProducts();
    const buttons = await screen.findAllByRole('button', { name: 'Share product' });
    expect(buttons).toHaveLength(9);

    for (const button of buttons) {
      fireEvent.pointerDown(button);
    }

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(8));
    await flushMicrotasks();
    expect(postMock).toHaveBeenCalledTimes(8);
  });
});
