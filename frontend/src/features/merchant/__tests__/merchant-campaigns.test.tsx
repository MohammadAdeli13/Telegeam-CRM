import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignComposer } from '@/features/merchant/campaigns/CampaignComposer';
import { CampaignHistoryTab } from '@/features/merchant/campaigns/CampaignHistoryTab';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import '@/shared/lib/i18n-v060';
import type { CampaignDto, CampaignPreviewDto } from '@/shared/api/campaigns';

/**
 * v0.6.0 F2b — the merchant campaigns surface.
 *
 * Both modules call the API through the plain `fetch` helper
 * (`shared/api/request.ts`), because the generated client has no `/campaigns`
 * path until the W4 regeneration, so `fetch` is stubbed here: URL building, the
 * `Idempotency-Key` header, RFC 7807 parsing and cache invalidation all run for
 * real. Queries are found by role and label, never by class or test id, except
 * for the two hooks that no accessible name can address (the counter and the
 * progress value) — those use the repo's existing `data-testid` convention.
 */
vi.mock('@/shared/api/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/session')>();
  return { ...actual, getAccessToken: () => 'test-token' };
});

/**
 * The composer also reads the two *generated* endpoints (tags, products) through
 * `apiClient`, which resolves `globalThis.fetch` when `openapi-fetch` is created —
 * before this file can stub it. Those two calls are therefore mocked at the client
 * boundary, exactly as the other merchant page tests do, while every `/campaigns*`
 * call goes through the real hand-written `requestJson` helper above and is stubbed
 * at the `fetch` layer.
 */
const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return { ...actual, apiClient: { ...actual.apiClient, GET: apiGet } };
});

const TENANT_KEY = 'tenant-1';
const MERCHANT = '/api/v1/merchant';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

type Handler = (call: Call) => Response | Promise<Response>;

const routes = new Map<string, Handler>();
const calls: Call[] = [];

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  const call: Call = {
    method: init?.method ?? 'GET',
    url,
    headers,
    body: typeof init?.body === 'string' ? init.body : null,
  };
  calls.push(call);
  const handler = routes.get(`${call.method} ${url}`);
  if (!handler) {
    throw new Error(`unstubbed ${call.method} ${url}`);
  }
  return handler(call);
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function problem(code: string, status: number, extra: Record<string, unknown> = {}): Response {
  return json({ code, status, ...extra }, status);
}

function preview(overrides: Partial<CampaignPreviewDto> = {}): CampaignPreviewDto {
  return {
    totalMatched: 42,
    eligibleCount: 30,
    skippedOptOutCount: 9,
    skippedBlockedCount: 3,
    remainingDailyQuota: 250,
    ...overrides,
  };
}

function campaign(overrides: Partial<CampaignDto> = {}): CampaignDto {
  return {
    id: 'c1',
    title: 'Weekend sale',
    messageBody: 'Hello {customer_name}, 20% off today.',
    audienceType: 'All',
    ctaType: 'Storefront',
    status: 'Sending',
    totalMatched: 42,
    eligibleCount: 30,
    skippedOptOutCount: 9,
    skippedBlockedCount: 3,
    sentCount: 12,
    failedCount: 1,
    blockedCount: 0,
    createdAtUtc: '2026-12-14T08:00:00Z',
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/**
 * §4.1/§4.3 — token and tag runs are wrapped in U+2068/U+2069 so the braces and the
 * `#` never mirror; assertions read the text with those isolates removed.
 */
function stripIsolates(value: string): string {
  return value.replace(/[\u2068\u2069]/g, '');
}

async function fillDraft(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Message title'), 'Weekend sale');
  await user.type(screen.getByLabelText('Message text'), 'Hello {customer_name}, 20% off today.');
}

beforeEach(() => {
  setAppLanguage('en');
  routes.clear();
  calls.length = 0;
  fetchMock.mockClear();
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path === '/api/v1/merchant/tags') {
      return { data: [{ id: 'tag-1', name: 'VIP' }] };
    }
    if (path === '/api/v1/merchant/products') {
      return { data: { items: [{ id: 'p1', name: 'Mug', nameEn: 'Mug' }], total: 1 } };
    }
    throw new Error(`unstubbed GET ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  routes.set(`POST ${MERCHANT}/campaigns/preview`, () => json(preview()));
  routes.set(`POST ${MERCHANT}/campaigns/test-send`, () => json({ sent: true }));
  routes.set(`GET ${MERCHANT}/campaigns?page=1&pageSize=20`, () =>
    json({ items: [campaign()], total: 1 }),
  );
  routes.set(`GET ${MERCHANT}/campaigns/c1`, () => json(campaign()));
  routes.set(`POST ${MERCHANT}/campaigns/c1/cancel`, () => json(campaign({ status: 'Cancelled' })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('campaign composer', () => {
  it('shows exactly the extra field each audience needs', async () => {
    const user = userEvent.setup();
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    expect(screen.queryByLabelText('Days without an order')).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Inactive for a while' }));
    expect(await screen.findByLabelText('Days without an order')).toBeInTheDocument();
    expect(screen.queryByText('Customer tag')).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'By tag' }));
    // §4.3 — the tag chips are FSI-isolated so `#` cannot mirror, so the text node
    // carries U+2068/U+2069 around the label: match the substring, not the whole string.
    expect(await screen.findByText(/#VIP/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Days without an order')).not.toBeInTheDocument();
  });

  it('counts characters and inserts the two substitution tokens at the caret', async () => {
    const user = userEvent.setup();
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    const body = screen.getByLabelText('Message text');
    await user.type(body, 'Hi ');
    await user.click(screen.getByRole('button', { name: 'Customer name' }));

    expect(body).toHaveValue('Hi {customer_name}');
    expect(screen.getByTestId('campaign-body-counter')).toHaveTextContent('18');
    expect(screen.getByTestId('campaign-body-counter')).toHaveTextContent(/2,?000/);

    // §4.1 — the preview must equal the outgoing text, so the token stays literal
    // (never a fake «Dear customer») and the bubble keeps the 📢 the real message carries.
    // The token itself is bidi-isolated, hence the isolate-stripping read.
    const previewText = stripIsolates(
      screen.getByTestId('campaign-preview-body').textContent ?? '',
    );
    expect(previewText).toBe('Hi {customer_name}');
    expect(previewText).not.toContain('Dear customer');
    expect(screen.getByText(/📢/)).toBeInTheDocument();
  });

  it('sends the server preview numbers and blocks a send with zero eligible customers', async () => {
    const user = userEvent.setup();
    routes.set(`POST ${MERCHANT}/campaigns/preview`, () =>
      json(preview({ eligibleCount: 0, skippedOptOutCount: 42, skippedBlockedCount: 0 })),
    );
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    await fillDraft(user);
    await user.click(screen.getByRole('button', { name: 'Review and send' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Will receive it')).toBeInTheDocument();
    // Numbers come straight from the preview payload, never recomputed client-side.
    const stat = (key: string) => dialog.querySelector(`[data-stat="${key}"]`)?.textContent ?? '';
    expect(stat('matched')).toBe('42');
    expect(stat('eligible')).toBe('0');
    expect(stat('optOut')).toBe('42');
    expect(stat('quota')).toBe('250');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Nobody is eligible right now, so nothing will be sent.',
    );
    expect(within(dialog).getByRole('button', { name: 'Send now' })).toBeDisabled();
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/campaigns'))).toBe(
      false,
    );
  });

  it('sends one Idempotency-Key, reuses it on retry and mints a new one after success', async () => {
    const user = userEvent.setup();
    const keys: string[] = [];
    let attempt = 0;
    routes.set(`POST ${MERCHANT}/campaigns`, (call) => {
      keys.push(call.headers['idempotency-key'] ?? '');
      attempt += 1;
      if (attempt === 1) {
        return problem('campaign_rate_limited', 429, { retryAfterSeconds: 30 });
      }
      return json(campaign(), 201);
    });
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    await fillDraft(user);
    await user.click(screen.getByRole('button', { name: 'Review and send' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Will receive it');

    await user.click(within(dialog).getByRole('button', { name: 'Send now' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The send limit is used up for now. Try again later.',
    );

    // Same draft, same key: the server can replay instead of sending twice.
    await user.click(within(dialog).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Success resets the key, so an identical draft cannot be replayed as a no-op.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Review and send' }));
    const second = await screen.findByRole('dialog');
    await within(second).findByText('Will receive it');
    await user.click(within(second).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('surfaces the test-send 429 with its retryAfterSeconds', async () => {
    const user = userEvent.setup();
    routes.set(`POST ${MERCHANT}/campaigns/test-send`, () =>
      problem('campaign_rate_limited', 429, { retryAfterSeconds: 30 }),
    );
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    await fillDraft(user);
    await user.click(screen.getByRole('button', { name: 'Send a test to myself' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The send limit is used up for now. Try again later.');
    expect(alert).toHaveTextContent('Try again in 30 seconds');
  });
});

describe('campaign history', () => {
  it('shows progress from sentCount/eligibleCount and confirms a stop', async () => {
    const user = userEvent.setup();
    renderWithQuery(<CampaignHistoryTab tenantKey={TENANT_KEY} />);

    const progress = await screen.findByRole('progressbar', { name: 'Delivery progress' });
    expect(progress).toHaveAttribute('aria-valuenow', '40');
    // §4.2 — «۱ از ۲ · ۵۰٪» shape: the sent count leads, the whole value is one
    // bidi-safe run, and the percent carries the locale's own sign.
    expect(screen.getByTestId('campaign-progress-text')).toHaveTextContent('12 of 30 · 40%');
    expect(screen.getByText('Sending')).toBeTruthy();
    expect(screen.getByText('Weekend sale')).toBeInTheDocument();
    // §4.2 — «زمان ساخت» carries the clock time next to the date.
    expect(screen.getByText(/\d{1,2}:\d{2}/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop sending' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Stop sending this message?');

    await user.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith('/campaigns/c1/cancel'))).toBe(true),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Sending stopped.');
  });
});

/**
 * §4.2 — the counters and the history progress in the shipping language: Persian digits,
 * an ASCII thousands separator, «از» between the two numbers, and one bidi-safe run.
 */
describe('v0.4.0 QA sweep — campaign counters and progress in Persian', () => {
  it('reads «۰ از ۱۲۰» for the empty title and «۶۰ از ۲,۰۰۰» for the body', async () => {
    setAppLanguage('fa');
    const user = userEvent.setup();
    renderWithQuery(<CampaignComposer tenantKey={TENANT_KEY} shopName="Nika" onCreated={() => {}} />);

    expect(screen.getByTestId('campaign-title-counter')).toHaveTextContent('۰ از ۱۲۰');

    await user.type(screen.getByLabelText('متن پیام'), 'x'.repeat(60));
    expect(screen.getByTestId('campaign-body-counter')).toHaveTextContent('۶۰ از ۲,۰۰۰');
  });

  it('reads «۱ از ۲ · ۵۰٪» on the history card', async () => {
    setAppLanguage('fa');
    routes.set(
      'GET /api/v1/merchant/campaigns?page=1&pageSize=20',
      () =>
        json({
          items: [
            campaign({ status: 'Completed', sentCount: 1, eligibleCount: 2, failedCount: 0 }),
          ],
          total: 1,
        }),
    );
    renderWithQuery(<CampaignHistoryTab tenantKey={TENANT_KEY} />);

    const progress = await screen.findByRole('progressbar', { name: 'روند ارسال' });
    expect(progress).toHaveAttribute('aria-valuenow', '50');
    expect(progress).toHaveAttribute('aria-valuetext', '۱ از ۲ · ۵۰٪');
    expect(screen.getByTestId('campaign-progress-text')).toHaveTextContent('۱ از ۲ · ۵۰٪');
  });
});
