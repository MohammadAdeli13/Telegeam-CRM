import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DigitalDeliverySection } from '@/features/merchant/digital/DigitalDeliverySection';
import { DigitalProductBadges } from '@/features/merchant/digital/DigitalProductBadges';
import { OrderDigitalCard } from '@/features/merchant/digital/OrderDigitalCard';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import '@/shared/lib/i18n-v060';
import type { DigitalDeliveryConfigDto } from '@/shared/api/digital';

/**
 * v0.6.0 F2a — the merchant side of digital delivery.
 *
 * The module under test talks to the API through plain `fetch` (see
 * `shared/api/digital.ts`: the generated client has no `/digital-*` paths until the
 * W4 regeneration), so these tests stub `fetch` instead of mocking the API module —
 * the real URL building, problem parsing and cache invalidation all run.
 */
vi.mock('@/shared/api/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/session')>();
  return { ...actual, getAccessToken: () => 'test-token' };
});

const PRODUCT_ID = 'prod-1';
const TENANT_KEY = 'tenant-1';
const BASE = `/api/v1/merchant/products/${PRODUCT_ID}`;

type Handler = (body: string | null) => Response | Promise<Response>;

const routes = new Map<string, Handler>();
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const key = `${init?.method ?? 'GET'} ${url}`;
  const handler = routes.get(key);
  if (!handler) {
    throw new Error(`unstubbed ${key}`);
  }
  return handler(typeof init?.body === 'string' ? init.body : null);
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function config(overrides: Partial<DigitalDeliveryConfigDto> = {}): DigitalDeliveryConfigDto {
  return {
    enabled: false,
    deliveryType: 'None',
    staticContentText: null,
    deliveryNote: null,
    syncStockWithCodePool: false,
    file: null,
    freeCodeCount: 0,
    claimedCodeCount: 0,
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function renderSection() {
  return renderWithQuery(<DigitalDeliverySection tenantKey={TENANT_KEY} productId={PRODUCT_ID} />);
}

async function openSection(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Automatic digital delivery/ }));
}

beforeEach(() => {
  setAppLanguage('en');
  routes.clear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  routes.set(`GET ${BASE}/digital-delivery`, () => json(config()));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('merchant digital-delivery section', () => {
  it('offers the four contract delivery types and gates stock sync to the code pool', async () => {
    const user = userEvent.setup();
    renderSection();
    await openSection(user);

    const group = await screen.findByTestId('digital-type-group');
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(group).toBeInTheDocument();
    for (const label of ['No delivery', 'Code pool', 'Fixed text', 'File']) {
      expect(screen.getByRole('radio', { name: label })).toBeInTheDocument();
    }

    const sync = screen.getByRole('switch', { name: 'Sync stock with the code count' });
    expect(sync).toBeDisabled();

    await user.click(screen.getByRole('radio', { name: 'Code pool' }));
    expect(screen.getByRole('switch', { name: 'Sync stock with the code count' })).toBeEnabled();
  });

  it('counts only the non-blank lines of the batch textarea', async () => {
    const user = userEvent.setup();
    routes.set(`GET ${BASE}/digital-codes?page=1&pageSize=10&reveal=false`, () =>
      json({ items: [], total: 0, freeCount: 0, claimedCount: 0 }),
    );
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'Code pool' }));

    await user.type(screen.getByLabelText('New codes (one per line)'), 'A1{Enter}{Enter}A2 {Enter}B3');

    const counter = screen.getByText(/Codes ready to add/);
    expect(counter).toHaveTextContent('3');
  });

  it('rejects a .svg before any byte is uploaded', async () => {
    const user = userEvent.setup();
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'File' }));

    const input = screen.getByTestId('digital-file-input');
    /* Hand the input a file directly: `user.upload` filters by the `accept` attribute,
       and the point here is that our own allow-list still rejects the file when a
       platform picker hands one over anyway. */
    const svg = new File(['<svg/>'], 'poster.svg', { type: 'image/svg+xml' });
    Object.defineProperty(input, 'files', { configurable: true, value: [svg] });
    fireEvent.change(input);

    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/digital-delivery/file'))).toBe(false);
  });

  it('rejects a file above the 20 MB cap client-side', async () => {
    const user = userEvent.setup();
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'File' }));

    const tooBig = new File([new ArrayBuffer(21 * 1024 * 1024)], 'course.mp4', { type: 'video/mp4' });
    await user.upload(screen.getByTestId('digital-file-input'), tooBig);

    expect(await screen.findByRole('status')).toHaveTextContent(/MB|too large|حجم/i);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/digital-delivery/file'))).toBe(false);
  });

  it('scopes variant file uploads to the selected variant', async () => {
    const variantId = 'variant-file-9';
    routes.set(`GET ${BASE}/digital-delivery?variantId=${variantId}`, () =>
      json(config({ deliveryType: 'FileAsset' })),
    );
    routes.set(
      `POST ${BASE}/digital-delivery/file?variantId=${variantId}`,
      () => json(config({ deliveryType: 'FileAsset', file: { fileName: 'guide.pdf', sizeBytes: 128, contentType: 'application/pdf' } })),
    );
    const user = userEvent.setup();
    renderWithQuery(
      <DigitalDeliverySection tenantKey={TENANT_KEY} productId={PRODUCT_ID} variantId={variantId} />,
    );
    await openSection(user);
    await user.upload(
      screen.getByTestId('digital-file-input'),
      new File(['guide'], 'guide.pdf', { type: 'application/pdf' }),
    );

    expect(await screen.findByText('guide.pdf')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url, init]) =>
      String(url) === `${BASE}/digital-delivery/file?variantId=${variantId}` && (init as RequestInit).method === 'POST',
    )).toBe(true);
  });

  it('imports exactly the typed lines and never sends a masked value back', async () => {
    const user = userEvent.setup();
    routes.set(`GET ${BASE}/digital-codes?page=1&pageSize=10&reveal=false`, () =>
      json({
        items: [{ id: 'code-1', value: '••••1234', isClaimed: false, claimedOrderId: null, claimedAtUtc: null }],
        total: 1,
        freeCount: 1,
        claimedCount: 0,
      }),
    );
    routes.set(`POST ${BASE}/digital-codes`, () => json({ added: 2, duplicates: 0, invalid: 0, freeCodeCount: 3 }));

    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'Code pool' }));
    await user.type(screen.getByLabelText('New codes (one per line)'), 'K-1{Enter}{Enter}K-2');
    await user.click(screen.getByRole('button', { name: 'Add codes' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) =>
        String(url).endsWith('/digital-codes') && (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(post).toBeDefined();
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({ codes: ['K-1', 'K-2'] });
    });

    expect(await screen.findByRole('status')).toHaveTextContent(/Added\s*2/);

    /* DTO isolation (§5.1): a masked value is display-only and must never travel back. */
    const serialised = fetchMock.mock.calls.map(([, init]) => String((init as RequestInit | undefined)?.body ?? ''));
    expect(serialised.some((body) => body.includes('••••') || body.includes('1234'))).toBe(false);
  });

  it('flags an enabled code pool that has no codes left', async () => {
    routes.set(`GET ${BASE}/digital-delivery`, () =>
      json(config({ enabled: true, deliveryType: 'CodePool', freeCodeCount: 0 })),
    );
    renderWithQuery(<DigitalProductBadges tenantKey={TENANT_KEY} productId={PRODUCT_ID} />);

    expect(await screen.findByText('Auto delivery')).toBeInTheDocument();
    expect(screen.getByText('No codes left')).toBeInTheDocument();
  });

  it('scopes variant delivery reads and code-pool writes without a product-level fallback', async () => {
    const variantId = 'variant-7';
    const scopedBase = `${BASE}/digital-delivery?variantId=${variantId}`;
    routes.set(`GET ${scopedBase}`, () => json(config()));
    routes.set(
      `GET ${BASE}/digital-codes?page=1&pageSize=10&reveal=false&variantId=${variantId}`,
      () => json({ items: [], total: 0, freeCount: 0, claimedCount: 0 }),
    );
    const user = userEvent.setup();
    renderWithQuery(
      <DigitalDeliverySection tenantKey={TENANT_KEY} productId={PRODUCT_ID} variantId={variantId} />,
    );
    await openSection(user);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === scopedBase)).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === `${BASE}/digital-delivery`)).toBe(false);
    await user.click(screen.getByRole('radio', { name: 'Code pool' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`digital-codes?page=1&pageSize=10&reveal=false&variantId=${variantId}`))).toBe(true),
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/digital-codes?page=1&pageSize=10&reveal=false') && !String(url).includes('variantId='))).toBe(false);
  });

  it('keeps the retry action disabled while in flight and reports the counts', async () => {
    routes.set(`GET ${BASE}/digital-delivery`, () =>
      json(config({ enabled: true, deliveryType: 'CodePool', freeCodeCount: 1 })),
    );
    let release: (response: Response) => void = () => {};
    routes.set(`POST /api/v1/merchant/orders/order-1/digital-delivery/retry`, () => {
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });

    const user = userEvent.setup();
    renderWithQuery(
      <OrderDigitalCard
        tenantKey={TENANT_KEY}
        orderId="order-1"
        items={[{ productId: PRODUCT_ID, productNameSnapshot: 'e-book', quantity: 2 }]}
        paymentStatus="Verified"
      />,
    );

    const retry = await screen.findByRole('button', { name: 'Complete or resend delivery' });
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled());

    release(json({ retried: 2, delivered: 1, outOfStock: 1 }));

    expect(await screen.findByText(/Still out of stock/)).toHaveTextContent('1');
  });

  it('hides the order card when no line in the basket is digital', async () => {
    renderWithQuery(
      <OrderDigitalCard
        tenantKey={TENANT_KEY}
        orderId="order-2"
        items={[{ productId: PRODUCT_ID, productNameSnapshot: 'mug', quantity: 1 }]}
        paymentStatus="Verified"
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('order-digital-card')).not.toBeInTheDocument());
  });

  /**
   * §7.1 — with an empty pool the «کدهای ذخیره‌شده» block and its reveal switch are
   * noise (they can only ever say «۰»), so they are not rendered at all.
   */
  it('hides the stored-codes block and the reveal switch while the pool is empty', async () => {
    routes.set(`GET ${BASE}/digital-codes?page=1&pageSize=10&reveal=false`, () =>
      json({ items: [], total: 0, freeCount: 0, claimedCount: 0 }),
    );
    const user = userEvent.setup();
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'Code pool' }));

    await waitFor(() =>
      expect(screen.queryByTestId('digital-codes-stored')).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('switch', { name: 'Show code values' })).not.toBeInTheDocument();
    // The one stat that stays: the batch textarea helper.
    expect(screen.getByText(/up to 5,000 codes per import/)).toBeInTheDocument();
  });

  /**
   * §7.1 — a stored code is not deleted on the first click: the row delete opens the
   * shared confirm dialog and names the (masked) value.
   */
  it('asks through a confirm dialog before deleting a stored code', async () => {
    routes.set(`GET ${BASE}/digital-codes?page=1&pageSize=10&reveal=false`, () =>
      json({
        items: [{ id: 'code-1', value: '••••1234', isClaimed: false, claimedOrderId: null, claimedAtUtc: null }],
        total: 1,
        freeCount: 1,
        claimedCount: 0,
      }),
    );
    const user = userEvent.setup();
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'Code pool' }));

    await user.click(await screen.findByRole('button', { name: 'Delete code' }));

    expect(screen.getByRole('dialog')).toHaveTextContent('Delete code “••••1234”?');
    const deleted = () =>
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).includes('/digital-codes/code-1') &&
          (init as RequestInit | undefined)?.method === 'DELETE',
      );
    expect(deleted()).toBe(false);
  });

  /** §7.1 — the note's cap is visible as a live counter, grouped («۱,۰۰۰» in fa). */
  it('shows a live character counter under the delivery note', async () => {
    const user = userEvent.setup();
    renderSection();
    await openSection(user);
    await user.click(await screen.findByRole('radio', { name: 'Code pool' }));

    const note = screen.getByLabelText('Delivery note');
    await user.type(note, 'hello');

    expect(screen.getByTestId('digital-note-counter')).toHaveTextContent('5 of 1,000');
    expect(screen.getByText('Shown next to the delivered items.')).toBeInTheDocument();
  });
});
