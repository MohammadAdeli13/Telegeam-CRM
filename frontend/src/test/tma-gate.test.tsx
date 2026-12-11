import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { TmaOnlyGate } from '@/app/TmaOnlyGate';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn((path?: string) =>
        Promise.resolve({
          data:
            path === '/api/v1/public/config'
              ? { miniAppBaseLink: 'https://t.me/example_bot/shop' }
              : null,
          response: new Response(),
        }),
      ),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

function CatalogProbe() {
  useQuery({
    queryKey: ['storefront-catalog-probe'],
    queryFn: async () => {
      const { data } = await apiClient.GET('/api/v1/storefront/{shopSlug}/products', {
        params: { path: { shopSlug: 'demo-shop' } },
      });
      return data ?? null;
    },
  });
  return <div>catalog-tree</div>;
}

function MerchantProbe() {
  useQuery({
    queryKey: ['merchant-panel-probe'],
    queryFn: async () => {
      const { data } = await apiClient.GET('/api/v1/merchant/shop');
      return data ?? null;
    },
  });
  return <div>merchant-tree</div>;
}

function renderGate(path: string, children = <CatalogProbe />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <TmaOnlyGate>{children}</TmaOnlyGate>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('TmaOnlyGate (ADR-0003 §3.8)', () => {
  const getMock = vi.mocked(apiClient.GET);

  beforeEach(() => {
    getMock.mockClear();
    setAppLanguage('fa');
    window.Telegram = { WebApp: { initData: '' } };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('mounts the public catalog outside Telegram and issues no request itself', async () => {
    renderGate('/s/demo-shop');

    // ADR-0015 §4: `/s/**` is public content — the storefront decides from the
    // shop DTO whether the visitor sees the catalog or the Telegram lock.
    expect(await screen.findByText('catalog-tree')).toBeInTheDocument();
    expect(screen.queryByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید')).toBeNull();

    const requestedPaths = getMock.mock.calls.map((call) => String(call[0]));
    // The gate fetches nothing: no merchant read, no redirect probe.
    expect(requestedPaths.some((path) => path.startsWith('/api/v1/merchant'))).toBe(false);
    expect(requestedPaths).not.toContain('/api/v1/public/tma-redirect');
  });

  it('mounts catalog content routes and locks cart/orders outside Telegram', async () => {
    const { unmount } = renderGate('/s/demo-shop/products/abc-123');
    expect(await screen.findByText('catalog-tree')).toBeInTheDocument();
    unmount();

    renderGate('/s/demo-shop/about');
    expect(await screen.findByText('catalog-tree')).toBeInTheDocument();

    // Cart and my-orders need a Telegram identity, so they keep the lock.
    for (const path of ['/s/demo-shop/cart', '/s/demo-shop/orders', '/s/demo-shop/orders/xyz']) {
      const view = renderGate(path);
      expect(
        screen.getByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید'),
      ).toBeInTheDocument();
      view.unmount();
    }
  });

  it('never locks inside Telegram, even for cart and orders', async () => {
    window.Telegram = {
      WebApp: { initData: 'query_id=AAH&hash=deadbeef' },
    };

    for (const path of ['/s/demo-shop/cart', '/s/demo-shop/orders']) {
      const view = renderGate(path);
      expect(await screen.findByText('catalog-tree')).toBeInTheDocument();
      expect(screen.queryByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید')).toBeNull();
      view.unmount();
    }
  });

  it('mounts the business tree when initData is present', async () => {
    window.Telegram = {
      WebApp: { initData: 'query_id=AAH&hash=deadbeef' },
    };

    renderGate('/s/demo-shop');

    expect(await screen.findByText('catalog-tree')).toBeInTheDocument();
    expect(screen.queryByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید')).toBeNull();

    const requestedPaths = getMock.mock.calls.map((call) => String(call[0]));
    expect(requestedPaths).toContain('/api/v1/storefront/{shopSlug}/products');
  });

  it('never mounts the merchant panel outside Telegram and fires no merchant query', async () => {
    renderGate('/merchant', <MerchantProbe />);

    expect(screen.queryByText('merchant-tree')).toBeNull();
    expect(screen.getByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید')).toBeInTheDocument();

    // The fallback for /merchant has no shop context, so no redirect lookup either;
    // the only public read is the runtime config (no business payload).
    const requestedPaths = getMock.mock.calls.map((call) => String(call[0]));
    expect(requestedPaths.some((path) => path.startsWith('/api/v1/merchant'))).toBe(false);
    expect(requestedPaths).not.toContain('/api/v1/public/tma-redirect');
    expect(requestedPaths.every((path) => path === '/api/v1/public/config')).toBe(true);
  });

  it('mounts the business tree when enforcement is switched off (VITE_ENFORCE_TMA_ONLY=false)', async () => {
    vi.stubEnv('VITE_ENFORCE_TMA_ONLY', 'false');

    renderGate('/s/demo-shop');

    expect(await screen.findByText('catalog-tree')).toBeInTheDocument();
    expect(screen.queryByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید')).toBeNull();
  });
});
