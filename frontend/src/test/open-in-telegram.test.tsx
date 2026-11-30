import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenInTelegramPage } from '@/features/storefront/OpenInTelegramPage';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 2A — brand-led browser entry (`TASKS.md` row 2.7).
 *
 * The shop name is the only field read from `/api/v1/public/tma-redirect`; the page
 * renders it as the headline and exposes a single primary CTA whose href comes from
 * `buildOpenInTelegramUrl` (so `startapp=shop_<slug>` survives). No raw payload key
 * may appear as text in the DOM, and the blocking copy must still say the shop opens
 * inside Telegram.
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

const SHOP_URL = 'https://t.me/Tlgrm_CRM_bot/SHOP';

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

describe('OpenInTelegramPage (v0.2.5 Wave 2A)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/public/tma-redirect') {
        return {
          data: { shopSlug: 'noor-gallery', shopName: 'نور گالری', miniAppUrl: SHOP_URL },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });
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
    for (const key of ['shopName', 'shopSlug', 'miniAppUrl', 'shortId', 'startParam']) {
      expect(text).not.toContain(key);
    }
  });

  it('falls back to the bot address when the path carries no shop', async () => {
    renderPage('/merchant');

    const link = screen.getByRole('link', { name: /باز کردن در تلگرام/ });
    expect(link).toHaveAttribute('href', SHOP_URL);
    // No shop context ⇒ no enrichment request is fired.
    expect(getMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { level: 1, name: 'تلگرام CRM' }),
    ).toBeInTheDocument();
  });
});
