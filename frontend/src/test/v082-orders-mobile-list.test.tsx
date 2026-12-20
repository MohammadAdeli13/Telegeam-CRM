import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickOrderTable } from '@/features/merchant/QuickOrderTable';
import { apiClient } from '@/shared/api/client';
import { formatDate, formatMoney, formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { operations } from '@/types/api';

/**
 * v0.8.2 axis 2 — the mobile (<640px) orders view is a compact two-line list with
 * no wide table and no sticky horizontal scroll. jsdom has no layout engine, so the
 * contract pinned here is the DOM shape that produces it: the list branch renders
 * one row per order, each with a line-1 identity row (code/name/date) and a line-2
 * action row (status/amount/action), while the desktop table is not in the tree.
 */

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PUT: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const get = vi.mocked(apiClient.GET);

const ORDER = {
  id: 'o1',
  orderNumber: 1009,
  customerDisplayName: 'Sara Ahmadi',
  placedAt: '2026-11-04T09:30:00Z',
  status: 'Preparing',
  paymentMethod: 'CardToCard',
  paymentStatus: 'Verified',
  totalAmount: 250000,
  currency: 'IRT',
  carrierName: null as string | null,
  trackingCode: null as string | null,
  shippingAddressSnapshot: 'Valiasr St, No. 12',
  shippingCity: 'Tehran',
  rowVersion: 3,
};

const QUICK_QUERY = { page: 1, pageSize: 100 } as NonNullable<
  operations['Merchant_Orders_List']['parameters']['query']
>;

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <DirectionProvider dir="rtl">
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </DirectionProvider>,
  );
}

function stubMatchMedia(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

beforeEach(() => {
  get.mockReset();
  setAppLanguage('fa');
  get.mockResolvedValue({
    data: { items: [ORDER], total: 1 },
    error: undefined,
    response: { status: 200 },
  } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('QuickOrderTable mobile compact list (v0.8.2)', () => {
  it('renders a two-line list row instead of the wide table under 640px', async () => {
    stubMatchMedia(true);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    const row = await screen.findByTestId('quick-order-mobile-row');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByTestId('quick-orders-surface')).toBeInTheDocument();

    // v0.8.3 axis 1 — one integrated table-like list with a compact label header, not separate cards.
    const header = screen.getByTestId('quick-order-mobile-header');
    expect(header).toHaveTextContent('شماره / مشتری');
    expect(header).toHaveTextContent('تاریخ / مبلغ');
    const list = screen.getByRole('list', { name: 'جدول سفارش‌ها' });
    expect(list).toHaveClass('divide-y');
    expect(list.contains(row)).toBe(true);
    expect(row.children).toHaveLength(2);

    const line1 = row.querySelector('[data-testid="quick-order-row-line-1"]');
    const line2 = row.querySelector('[data-testid="quick-order-row-line-2"]');
    expect(line1).not.toBeNull();
    expect(line2).not.toBeNull();

    expect(line1).toHaveTextContent(`#${formatOrderCode(ORDER.id, ORDER.orderNumber, 'fa')}`);
    expect(line1).toHaveTextContent('Sara Ahmadi');
    expect(line1).toHaveTextContent(formatDate(ORDER.placedAt, 'fa'));

    expect(line2?.querySelector('select')).not.toBeNull();
    expect(line2).toHaveTextContent(formatMoney(ORDER.totalAmount, ORDER.currency, 'fa'));
    expect(line2?.querySelector('button')).not.toBeNull();
  });

  it('keeps the desktop table at >=640px', async () => {
    stubMatchMedia(false);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByTestId('quick-order-mobile-row')).not.toBeInTheDocument();
  });
});
