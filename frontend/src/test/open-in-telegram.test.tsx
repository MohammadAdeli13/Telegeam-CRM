import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMiniAppBaseLink } from '@/app/tma-entry';
import { OpenInTelegramPage } from '@/features/storefront/OpenInTelegramPage';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 2A — brand-led browser entry (`TASKS.md` row 2.7).
 *
 * The shop name is the only field read from `/api/v1/public/tma-redirect`; the page
 * renders it as the headline and exposes a single primary CTA whose href comes from
 * `buildOpenInTelegramUrl` backed by `/api/v1/public/config` (so the runtime bot
 * base + `startapp=shop_<slug>` survive). No raw payload key may appear as text in
 * the DOM, and the blocking copy must still say the shop opens inside Telegram.
 */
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

const SHOP_URL = 'https://t.me/example_bot/shop';

function renderPage(pathname: string, onRecheck = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <OpenInTelegramPage pathname={pathname} onRecheck={onRecheck} />
    </QueryClientProvider>,
  );
}

function mockConfig(baseLink: string | null = SHOP_URL) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/public/config') {
      return {
        data: {
          botUsername: 'example_bot',
          miniAppShortName: 'shop',
          miniAppBaseLink: baseLink,
          publicBaseUrl: 'https://shop.example',
        },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/public/tma-redirect') {
      return {
        data: { shopSlug: 'noor-gallery', shopName: 'نور گالری', miniAppUrl: SHOP_URL },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

describe('OpenInTelegramPage (v0.2.5 Wave 2A)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    mockConfig();
  });

  afterEach(() => {
    setMiniAppBaseLink(null);
  });

  it('renders the shop name as the headline with a single mini-app CTA', async () => {
    renderPage('/s/noor-gallery');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'نور گالری' }),
    ).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute(
      'href',
      `${SHOP_URL}?startapp=shop_noor-gallery`,
    );
    expect(links[0]).toHaveAccessibleName(/باز کردن در تلگرام/);

    // The blocking copy still states the shop lives inside Telegram.
    expect(
      screen.getByText('برای ادامه، مینی‌اپ را در تلگرام باز کنید'),
    ).toBeInTheDocument();
    expect(screen.getByText(/داخل مینی‌اپ تلگرام/)).toBeInTheDocument();
  });

  it('never renders a raw API payload key as text', async () => {
    renderPage('/s/noor-gallery');
    await screen.findByRole('heading', { level: 1, name: 'نور گالری' });

    const text = document.body.textContent ?? '';
    for (const key of ['shopName', 'shopSlug', 'miniAppUrl', 'miniAppBaseLink', 'startParam']) {
      expect(text).not.toContain(key);
    }
  });

  it('falls back to the configured bot address when the path carries no shop', async () => {
    renderPage('/merchant');

    const link = await screen.findByRole('link', { name: /باز کردن در تلگرام/ });
    expect(link).toHaveAttribute('href', SHOP_URL);
    // No shop context ⇒ no enrichment request; only the runtime config is read.
    expect(getMock).not.toHaveBeenCalledWith(
      '/api/v1/public/tma-redirect',
      expect.anything(),
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'جرس' }),
    ).toBeInTheDocument();
  });

  it('disables the CTA instead of linking when the runtime config is unavailable', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/public/config') {
        return {
          data: undefined,
          error: { code: 'config_unavailable' },
          response: new Response(null, { status: 503 }),
        } as never;
      }
      return {
        data: { shopSlug: 'noor-gallery', shopName: 'نور گالری', miniAppUrl: null },
        response: new Response(),
      } as never;
    });

    renderPage('/s/noor-gallery');

    await screen.findByRole('heading', { level: 1, name: 'نور گالری' });
    const cta = screen.getByRole('button', { name: /باز کردن در تلگرام/ });
    expect(cta).toBeDisabled();
    expect(cta).toHaveAttribute('aria-disabled', 'true');
    expect(cta).not.toHaveAttribute('href');
    expect(screen.queryByRole('link', { name: /باز کردن در تلگرام/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: /دوباره بررسی کنید/ }),
    ).toBeInTheDocument();
  });
});
