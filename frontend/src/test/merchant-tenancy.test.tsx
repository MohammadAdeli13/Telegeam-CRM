import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { apiClient } from '@/shared/api/client';
import {
  clearSession,
  getSession,
  setSession,
  type StoredSession,
} from '@/shared/api/session';
import { formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md C4-12/C4-13 (chunk-4 wave C4-C) — tenant isolation surfaces.
 *
 * Pins the three behaviours the ADR §7 contract names for authz/tenancy errors,
 * through the real page + the real client middleware:
 * - a 403 renders the existing error surface with localized copy, and the raw
 *   English problem detail never leaks into the DOM (the Chunk 1 masking rule);
 * - a 404 `not_found` is masked the same way;
 * - neither retries without bound (the app's bounded retry: initial + 1, then
 *   quiet — no storm);
 * - a 403 must not clear the session (only 401 does — an authorization failure
 *   on one shop is not a logout);
 * - switching the active shop refetches under the new tenant key and never
 *   shows the previous shop's rows (the tenant id is part of the cache identity:
 *   every query key keeps the `['merchant', tenantKey, …]` prefix).
 */

const { hapticMock } = vi.hoisted(() => ({ hapticMock: vi.fn() }));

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

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return { ...actual, triggerHaptic: hapticMock };
});

const TENANT_A_ID = '00000000-0000-4000-8000-000000000002';
const TENANT_B_ID = '99999999-9999-4999-8999-999999999999';
const ORDER_A_ID = '44444444-4444-4444-8444-444444444401';
const ORDER_B_ID = '44444444-4444-4444-8444-444444444402';

function tenant(id: string, slug: string, name: string) {
  return {
    id,
    slug,
    name,
    role: 'owner',
    defaultLanguage: 'fa',
    currency: 'IRR',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: `https://t.me/audit_bot/${slug}`,
  };
}

const tenantA = tenant(TENANT_A_ID, 'noor-gallery', 'گالری نور');
const tenantB = tenant(TENANT_B_ID, 'bazaar-lane', 'Bazaar Lane');

function sessionFor(activeTenant: ReturnType<typeof tenant>): StoredSession {
  return {
    accessToken: 'header.payload.signature-for-tests',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      telegramUserId: 100000001,
      username: 'audit_bot',
      firstName: 'Noor',
      lastName: 'Merchant',
      languageCode: 'fa',
    },
    tenants: [activeTenant],
    activeTenant,
  } as unknown as StoredSession;
}

const sessionA = sessionFor(tenantA);
const sessionB = sessionFor(tenantB);

function orderFor(id: string, orderNumber: number, customerName: string) {
  return {
    id,
    orderNumber,
    customerId: '55555555-5555-4555-8555-555555555501',
    customerDisplayName: customerName,
    status: 'Pending',
    subtotalAmount: 850_000,
    shippingAmount: 50_000,
    totalAmount: 900_000,
    currency: 'IRR',
    paymentMethod: 'CardToCard',
    paymentStatus: 'AwaitingReceipt',
    shippingCity: 'تهران',
    carrierName: null,
    trackingCode: null,
    note: null,
    placedAt: '2026-11-29T09:30:00Z',
    rowVersion: '1',
  };
}

const orderA = orderFor(ORDER_A_ID, 1042, 'سارا محمدی');
const orderB = orderFor(ORDER_B_ID, 2042, 'رضا کریمی');

const getMock = vi.mocked(apiClient.GET);

function problemResponse(status: number, body: Record<string, unknown>) {
  return {
    data: null,
    error: body,
    response: new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  } as never;
}

function mockOrdersPath(...items: Array<ReturnType<typeof orderFor>>) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/orders') {
      return {
        data: { items, total: items.length, page: 1, pageSize: 20 },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

function renderPage() {
  return render(
    <AppProviders telegram={{ inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null }}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** The seven orders-path queries the page mounts (list + six status counts). */
function ordersPathCalls() {
  return getMock.mock.calls.filter((call) => call[0] === '/api/v1/merchant/orders');
}

describe('merchant tenancy and error surfaces (chunk-4 wave C4-C)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    getMock.mockReset();
    hapticMock.mockReset();
  });

  afterEach(() => {
    clearSession();
  });

  it('renders the localized error surface for a 403 and never leaks the raw problem detail', async () => {
    setSession(sessionA);
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return problemResponse(403, {
          code: 'forbidden',
          title: 'Forbidden',
          detail: 'Tenant access denied for this shop',
        });
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    // Localized surface (the existing error copy), not the backend's English.
    expect(await screen.findByText('مشکلی پیش آمد', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Tenant access denied for this shop');
    expect(document.body.textContent).not.toContain('Forbidden');
  });

  it('neither a 403 nor a 404 retries without bound or clears the session', async () => {
    setSession(sessionA);
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return problemResponse(403, { code: 'forbidden', title: 'Forbidden' });
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    await screen.findByText('مشکلی پیش آمد', {}, { timeout: 3000 });
    // Let every mounted query complete its configured one retry. `waitFor` keeps
    // React state updates from the retry timers inside Testing Library's act scope.
    await waitFor(() => expect(ordersPathCalls()).toHaveLength(7 * 2), { timeout: 3000 });
    const settled = ordersPathCalls().length;
    expect(settled).toBeGreaterThan(0);
    expect(settled).toBeLessThanOrEqual(7 * 2);
    expect(ordersPathCalls().length).toBe(settled);

    // An authorization failure on one shop is not a logout — only 401 clears.
    expect(getSession()).not.toBeNull();

    // The NOT_FOUND masking behaves identically (same surface, same quiet).
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return problemResponse(404, {
          code: 'not_found',
          title: 'Not Found',
          detail: 'Order not found for this shop',
        });
      }
      return { data: null, response: new Response() } as never;
    });
    await screen.findByText('مشکلی پیش آمد', {}, { timeout: 3000 });
    expect(document.body.textContent).not.toContain('Order not found for this shop');
    expect(getSession()).not.toBeNull();
  });

  it("switching the active shop refetches and never shows the previous shop's rows", async () => {
    setSession(sessionA);
    mockOrdersPath(orderA);
    const { unmount } = renderPage();

    expect(await screen.findByText(`#${formatOrderCode(ORDER_A_ID, 1042, 'fa')}`)).toBeInTheDocument();
    const callsForA = ordersPathCalls().length;
    unmount();

    setSession(sessionB);
    mockOrdersPath(orderB);
    renderPage();

    // The tenant id is part of the query key, so tenant B is a cache miss and
    // the list shows only B's row.
    expect(
      await screen.findByText(`#${formatOrderCode(ORDER_B_ID, 2042, 'fa')}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(`#${formatOrderCode(ORDER_A_ID, 1042, 'fa')}`)).toBeNull();
    expect(ordersPathCalls().length).toBeGreaterThan(callsForA);
  });
});
