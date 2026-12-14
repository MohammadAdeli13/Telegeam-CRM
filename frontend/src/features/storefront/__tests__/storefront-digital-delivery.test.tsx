import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DigitalDeliveryCard } from '@/features/storefront/DigitalDeliveryCard';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import '@/shared/lib/i18n-v060';
import type { BuyerDigitalDeliveryDto } from '@/shared/api/digital';

/**
 * v0.6.0 F2a — the buyer's «اقلام تحویل‌شده» card.
 *
 * Same approach as the merchant suite: `shared/api/digital.ts` uses plain `fetch`,
 * so the tests stub `fetch` and let the real request builder run. The download test
 * is the security-critical one: the minted token must reach `window.open` and must
 * not be observable in the rendered document (§5.4).
 */
vi.mock('@/shared/api/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/session')>();
  return { ...actual, getAccessToken: () => 'test-token' };
});

const SHOP = 'noor-gallery';
const ORDER = 'order-1';
const TOKEN_ROUTE = `POST /api/v1/storefront/${SHOP}/orders/${ORDER}/digital-delivery/del-1/download-token`;
const RESEND_ROUTE = `POST /api/v1/storefront/${SHOP}/orders/${ORDER}/digital-delivery/resend-telegram`;

const routes = new Map<string, () => Response>();
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const handler = routes.get(`${init?.method ?? 'GET'} ${url}`);
  if (!handler) {
    throw new Error(`unstubbed ${init?.method ?? 'GET'} ${url}`);
  }
  return handler();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const delivered: BuyerDigitalDeliveryDto = {
  deliveryId: 'del-1',
  productId: 'prod-1',
  productName: 'Handmade e-book',
  deliveryType: 'CodePool',
  status: 'Delivered',
  items: [
    { index: 0, value: 'K-AAA-111' },
    { index: 1, value: 'K-BBB-222' },
  ],
  deliveryNote: 'Install within 24 hours.',
  file: { fileName: 'guide.pdf', sizeBytes: 2_411_724, hasDownload: true },
};

const outOfStock: BuyerDigitalDeliveryDto = {
  deliveryId: 'del-2',
  productId: 'prod-2',
  productName: 'Out of stock course',
  deliveryType: 'CodePool',
  status: 'OutOfStock',
  items: [],
  deliveryNote: null,
  file: null,
};

function renderCard(deliveries: BuyerDigitalDeliveryDto[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DigitalDeliveryCard shopSlug={SHOP} orderId={ORDER} deliveries={deliveries} />
    </QueryClientProvider>,
  );
}

let clipboardWrite: ReturnType<typeof vi.fn>;

/** `userEvent.setup()` replaces `navigator.clipboard` with its own stub, so this is
 *  re-applied after the setup call in the copy test. */
function installClipboard() {
  clipboardWrite = vi.fn().mockResolvedValue(undefined);
  /* A stable getter: Node's own `navigator` hands out a fresh clipboard object on
     every access, so spying on an instance would never be the thing the component
     calls. One object, one spy, returned every time. */
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    get: () => ({ writeText: clipboardWrite, readText: vi.fn() }),
  });
}

beforeEach(() => {
  setAppLanguage('en');
  routes.clear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  installClipboard();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('buyer digital delivery card', () => {
  it('is absent when the order has no delivered digital row', () => {
    const { container } = renderCard([outOfStock]);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders only Delivered rows, in an ltr monospace box per value', () => {
    renderCard([delivered, outOfStock]);

    expect(screen.getByText('Delivered items')).toBeInTheDocument();
    expect(screen.getByText('Handmade e-book')).toBeInTheDocument();
    expect(screen.queryByText('Out of stock course')).not.toBeInTheDocument();

    const box = screen.getByText('K-AAA-111');
    expect(box.tagName).toBe('CODE');
    expect(box).toHaveAttribute('dir', 'ltr');
    expect(box.className).toContain('font-mono');
    expect(screen.getByText('Install within 24 hours.')).toBeInTheDocument();
  });

  it('copies the exact value to the clipboard', async () => {
    const user = userEvent.setup();
    installClipboard();
    renderCard([delivered]);

    await user.click(screen.getAllByRole('button', { name: 'Copy' })[0] as HTMLElement);

    await waitFor(() => {
      expect(clipboardWrite).toHaveBeenCalledWith('K-AAA-111');
    });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('mints a download token once and keeps it out of the document', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({}) as Window);
    let minted = 0;
    routes.set(TOKEN_ROUTE, () => {
      minted += 1;
      return json({
        token: 'tok-secret-9f2',
        fileName: 'guide.pdf',
        contentType: 'application/pdf',
        sizeBytes: 2_411_724,
        expiresAtUtc: '2026-12-14T03:20:00Z',
      });
    });

    const { container } = renderCard([delivered]);
    await user.click(screen.getByRole('button', { name: 'Download file' }));

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    expect(minted).toBe(1);
    expect(openSpy.mock.calls[0]?.[0]).toBe('/api/v1/public/digital-downloads/tok-secret-9f2');
    expect(openSpy.mock.calls[0]?.[2]).toContain('noopener');
    expect(container.innerHTML.includes('tok-secret-9f2')).toBe(false);
    expect(document.body.innerHTML.includes('tok-secret-9f2')).toBe(false);
  });

  it('explains the 429 on resend instead of retrying blindly', async () => {
    const user = userEvent.setup();
    routes.set(RESEND_ROUTE, () => json({ code: 'resend_rate_limited' }, 429));

    renderCard([delivered]);
    await user.click(screen.getByRole('button', { name: 'Resend in Telegram' }));

    expect(
      await screen.findByText('Too many resend requests — try again in a few minutes.'),
    ).toBeInTheDocument();
  });

  it('confirms a successful resend', async () => {
    const user = userEvent.setup();
    routes.set(RESEND_ROUTE, () => json({ sent: 2 }));

    renderCard([delivered]);
    await user.click(screen.getByRole('button', { name: 'Resend in Telegram' }));

    expect(
      await screen.findByText('The items were sent to your Telegram chat again.'),
    ).toBeInTheDocument();
  });
});
