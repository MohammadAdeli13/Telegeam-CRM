import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md C4-9 (chunk-4 wave C4-B) — the expanded order-row detail region.
 *
 * The `ModalDialog` detail path was deleted (chunk-4 lever L2); the detail grid
 * now renders inline inside the expanded `li`. This file pins that contract:
 * the 44 px disclosure semantics (aria-expanded/aria-controls, labelled region,
 * no dialog), the receipt lightbox inside the region, the bank-verification
 * banner, the payment approve/reject flows, the timeline fed by
 * `GET /orders/{id}/history`, and the C4-A5 optimistic status transitions
 * (snapshot + rollback, inline `role="status"` failure message, 409 refetch,
 * terminal statuses without action buttons).
 *
 * Illegal transitions are rejected client-side by construction: the action
 * buttons themselves are derived from `getNextOrderStatuses`
 * (`merchant-panel.test.tsx` pins that state machine), so no illegal control
 * can exist to click.
 */

const { hapticMock, clipboardMock } = vi.hoisted(() => ({
  hapticMock: vi.fn(),
  clipboardMock: vi.fn(),
}));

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
  return {
    ...actual,
    copyTextToClipboard: clipboardMock,
    triggerHaptic: hapticMock,
  };
});

const ORDER_ID = '11111111-1111-1111-1111-111111111111';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
};

const session = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const orderSummary = {
  id: ORDER_ID,
  orderNumber: 1042,
  customerId: '00000000-0000-0000-0000-0000000000aa',
  customerDisplayName: 'سارا محمدی',
  status: 'Pending',
  subtotalAmount: 850_000,
  shippingAmount: 50_000,
  totalAmount: 900_000,
  currency: 'IRT',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  shippingCity: 'تهران',
  carrierName: null,
  trackingCode: null,
  note: null,
  placedAt: '2026-11-29T09:30:00Z',
  rowVersion: '1',
};

const orderDetail = {
  ...orderSummary,
  shippingMethodNameSnapshot: 'پست پیشتاز',
  isShippingPayAtDestination: false,
  recipientName: 'سارا محمدی',
  recipientPhone: '09121234567',
  shippingProvince: 'تهران',
  shippingAddressSnapshot: 'خیابان ولیعصر، پلاک ۱۲',
  shippingPostalCode: '1234567890',
  receiptUrl: '/receipts/1042.jpg',
  receiptSubmittedAt: '2026-11-29T10:00:00Z',
  paymentVerifiedAt: null,
  paymentRejectionReason: null,
  paymentExpiresAt: null,
  shippedAt: null,
  items: [
    {
      id: '00000000-0000-0000-0000-0000000000b1',
      productId: '00000000-0000-0000-0000-0000000000b2',
      productNameSnapshot: 'کفش چرم',
      unitPrice: 850_000,
      quantity: 1,
      lineTotal: 850_000,
    },
  ],
  statusHistory: [],
};

const historyRows = [
  {
    id: '00000000-0000-0000-0000-0000000000c1',
    fromStatus: null,
    toStatus: 'Pending',
    actorUserId: null,
    actorRole: 'Customer',
    reason: null,
    occurredAt: '2026-11-29T09:30:00Z',
  },
];

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

/** Query options the page sends to `GET /api/v1/merchant/orders`. */
type OrdersQueryOptions = { params?: { query?: { pageSize?: number; status?: string } } };

/** Per-status totals served to the six `pageSize=1` count queries (C4-A3). */
const COUNTS: Record<string, number> = {
  Pending: 3,
  Confirmed: 5,
  Preparing: 2,
  Shipped: 4,
  Delivered: 8,
  Cancelled: 1,
};

/**
 * §5.2 — «تغییر به تأییدشده» is locked while a receipt waits for review, so the tests
 * that exercise the confirm path opt into a settled payment; the lock itself has its own
 * test below and keeps the default fixture (a submitted receipt).
 */
type PaymentFixture = 'ReceiptSubmitted' | 'None';

function mockApi(payment: PaymentFixture = 'ReceiptSubmitted') {
  const summary = { ...orderSummary, paymentStatus: payment };
  const detail = { ...orderDetail, paymentStatus: payment };
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/orders') {
      return { data: page([summary], 1), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}') {
      return { data: detail, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}/history') {
      return { data: historyRows, response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  postMock.mockResolvedValue({ data: detail, response: new Response() } as never);
  patchMock.mockResolvedValue({ data: detail, response: new Response() } as never);
}

function mockApiWithCounts(payment: PaymentFixture = 'ReceiptSubmitted') {
  const summary = { ...orderSummary, paymentStatus: payment };
  const detail = { ...orderDetail, paymentStatus: payment };
  getMock.mockImplementation(async (path, options) => {
    if (path === '/api/v1/merchant/orders') {
      const query = (options as unknown as OrdersQueryOptions | undefined)?.params?.query;
      if (query?.pageSize === 1 && query.status) {
        return { data: page([], COUNTS[query.status] ?? 0), response: new Response() } as never;
      }
      return { data: page([summary], 7), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}') {
      return { data: detail, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}/history') {
      return { data: historyRows, response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  postMock.mockResolvedValue({ data: detail, response: new Response() } as never);
  patchMock.mockResolvedValue({ data: detail, response: new Response() } as never);
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Expands the only order's detail region in the fixture. */
async function openDetail(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'جزئیات' }));
  await screen.findByRole('button', { name: 'مشاهده تصویر فیش در اندازه کامل' });
}

/** Same, for a settled payment: there is no receipt, so the region is keyed on its heading. */
async function openDetailPaid(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'جزئیات' }));
  await screen.findByRole('heading', { level: 3, name: 'تغییر وضعیت سفارش' });
}

describe('MerchantOrdersPage detail region (chunk-4 wave C4-B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    postMock.mockReset();
    patchMock.mockReset();
    hapticMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
  });

  it('expands the row inline with a labelled region and no dialog, and collapses again', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const expand = await screen.findByRole('button', { name: 'جزئیات' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(expand).toHaveClass('size-11');

    await user.click(expand);

    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(expand).toHaveAttribute('aria-controls', `orders-detail-${ORDER_ID}`);
    const region = screen.getByRole('region', { name: '#۱۰۴۲' });
    expect(region).toHaveAttribute('id', `orders-detail-${ORDER_ID}`);
    // L2: the modal path is gone — the grid is inline, not a dialog.
    expect(screen.queryByRole('dialog')).toBeNull();
    // The timeline is fed by the history endpoint.
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/history', {
        params: { path: { id: ORDER_ID } },
      });
    });
    expect(screen.getByRole('heading', { level: 3, name: 'اقلام سفارش' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'تغییر وضعیت سفارش' })).toBeInTheDocument();

    await user.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: '#۱۰۴۲' })).toBeNull();
  });

  it('renders the entire multiline buyer note without truncating expanded details (FR-3)', async () => {
    const note = `${'لطفاً پیش از ارسال تماس بگیرید. '.repeat(30)}\nپایان یادداشت مشتری`;
    mockApi();
    getMock.mockImplementation(async (path, options) => {
      if (path === '/api/v1/merchant/orders/{id}') return ({ data: { ...orderDetail, note }, response: new Response() }) as never;
      if (path === '/api/v1/merchant/orders/{id}/history') return ({ data: historyRows, response: new Response() }) as never;
      if (path === '/api/v1/merchant/orders') {
        const query = (options as unknown as OrdersQueryOptions | undefined)?.params?.query;
        return ({ data: page(query?.pageSize === 1 ? [] : [orderSummary], query?.pageSize === 1 ? 0 : 1), response: new Response() }) as never;
      }
      return ({ data: null, response: new Response() }) as never;
    });
    const user = userEvent.setup();
    renderPage();
    await openDetail(user);
    const region = screen.getByRole('region', { name: '#۱۰۴۲' });
    const paragraph = within(region).getByText(/پایان یادداشت مشتری/);
    expect(paragraph.textContent).toBe(note);
    expect(paragraph).toHaveClass('whitespace-pre-wrap', 'break-words');
    for (let element: HTMLElement | null = paragraph; element && region.contains(element); element = element.parentElement) {
      expect(element.className).not.toMatch(/truncate|line-clamp|overflow-hidden/);
    }
  });

  it('opens the receipt in the lightbox with a counter and closes it on Escape', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.click(
      screen.getByRole('button', { name: 'مشاهده تصویر فیش در اندازه کامل' }),
    );

    const lightbox = await screen.findByRole('dialog', { name: 'تصویر فیش واریزی' });
    expect(lightbox).toHaveAttribute('aria-modal', 'true');

    const counter = screen.getByText('1 / 1');
    expect(counter).toHaveAttribute('aria-live', 'polite');
    expect(counter).toHaveClass('tabular-nums');

    expect(within(lightbox).getByAltText('تصویر فیش واریزی')).toHaveAttribute(
      'src',
      '/receipts/1042.jpg',
    );

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'تصویر فیش واریزی' })).toBeNull();
    });
  });

  it('renders a bank-verification banner with the formatted amount and order number', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(formatMoney(900_000, 'IRT', 'fa'));
    expect(banner).toHaveTextContent(`#${formatOrderCode(ORDER_ID, 1042, 'fa')}`);
    expect(banner).toHaveTextContent('مبلغ واریز');
    expect(banner).toHaveTextContent('زمان ارسال فیش');

    const amount = within(banner).getByText(formatMoney(900_000, 'IRT', 'fa'));
    expect(amount).toHaveClass('tabular-nums');

    // W7-9 — «شماره سفارش» and its value form ONE start-aligned block exactly like
    // «مبلغ واریز»: the `<dd>` keeps the document direction (no `dir` that would
    // flip its text to the opposite edge) and only the `#code` run is isolated.
    const orderRef = banner.querySelector('dd bdi[dir="ltr"]');
    expect(orderRef).not.toBeNull();
    expect(orderRef).toHaveTextContent(`#${formatOrderCode(ORDER_ID, 1042, 'fa')}`);
    expect(orderRef).toHaveClass('tabular-nums');
    const refCell = orderRef?.closest('dd') as HTMLElement;
    expect(refCell).not.toHaveAttribute('dir');
    expect(refCell.closest('div')).toHaveClass('min-w-0', 'space-y-0.5');
    expect(amount.closest('div')).toHaveClass('min-w-0', 'space-y-0.5');
    expect(amount.closest('div')).not.toBe(refCell.closest('div'));
  });

  it('approves the payment through the existing handler with approve=true and no reason', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.click(screen.getByRole('button', { name: 'تأیید پرداخت' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: ORDER_ID } },
        body: { approve: true, reason: null },
      });
    });
    expect(hapticMock).toHaveBeenCalledWith('success');
  });

  it('renders the receipt summary card and copies the exact amount (Wave 10 B-3)', async () => {
    const user = userEvent.setup();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
    mockApi();
    renderPage();
    await openDetail(user);

    const heading = screen.getByRole('heading', { level: 3, name: 'خلاصه فیش' });
    const card = heading.parentElement as HTMLElement;

    // Order reference: `dir="ltr"`, isolated and tabular.
    const reference = within(card).getByText(`#${formatOrderCode(ORDER_ID, 1042, 'fa')}`);
    expect(reference).toHaveAttribute('dir', 'ltr');
    expect(reference).toHaveClass('tabular-nums', '[unicode-bidi:isolate]');

    // The exact amount the merchant must match in the bank.
    const amount = within(card).getByText(formatMoney(900_000, 'IRT', 'fa'));
    expect(amount.tagName).toBe('BDI');
    expect(amount).toHaveClass('tabular-nums');

    await user.click(within(card).getByRole('button', { name: 'کپی مبلغ' }));

    // Wave 10 review fix — ASCII digits: a banking app's amount field does not accept ۹۰۰۰۰۰.
    await waitFor(() => expect(clipboardMock).toHaveBeenCalledWith('900000'));
    // One-tap copy feedback swaps the label to «مبلغ کپی شد».
    expect(await within(card).findByRole('button', { name: 'مبلغ کپی شد' })).toBeInTheDocument();

    // The shop stub in this suite answers `{ data: null }`, so the destination row must simply be
    // absent — never an empty frame or a thrown render (Wave 10 review fix).
    expect(within(card).queryByText('کارت مقصد واریز')).toBeNull();

    // The anti-fraud warning and both balanced decision buttons survive.
    expect(screen.getByRole('status')).toHaveTextContent(
      'پیش از تأیید، حتماً واریز مبلغ را در پیامک بانک یا همراه‌بانک خود بررسی کنید.',
    );
    expect(screen.getByRole('button', { name: 'تأیید پرداخت' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'رد فیش' })).toBeInTheDocument();
  });

  it('rejects the receipt through the reason flow with approve=false', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.type(screen.getByLabelText('دلیل رد فیش (اختیاری)'), 'مبلغ ناقص است');
    await user.click(screen.getByRole('button', { name: 'رد فیش' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: ORDER_ID } },
        body: { approve: false, reason: 'مبلغ ناقص است' },
      });
    });
  });

  it('shows a human reason verbatim but never leaks an enum or system boilerplate (B10)', async () => {
    const user = userEvent.setup();

    const history = [
      {
        id: '00000000-0000-0000-0000-0000000000d1',
        fromStatus: null,
        toStatus: 'Pending',
        actorUserId: null,
        actorRole: 'Customer',
        reason: null,
        occurredAt: '2026-11-29T09:30:00Z',
      },
      {
        id: '00000000-0000-0000-0000-0000000000d2',
        fromStatus: 'Pending',
        toStatus: 'Confirmed',
        actorUserId: null,
        actorRole: 'MerchantOwner',
        reason: 'auto_confirmed',
        occurredAt: '2026-11-29T09:31:00Z',
      },
      {
        id: '00000000-0000-0000-0000-0000000000d3',
        fromStatus: 'Confirmed',
        toStatus: 'Preparing',
        actorUserId: null,
        actorRole: 'MerchantOwner',
        reason: 'Order placed.',
        occurredAt: '2026-11-29T09:32:00Z',
      },
      {
        id: '00000000-0000-0000-0000-0000000000d4',
        fromStatus: 'Preparing',
        toStatus: 'Shipped',
        actorUserId: null,
        actorRole: 'MerchantOwner',
        reason: 'Posted with Tipax, tracking 123456',
        occurredAt: '2026-11-29T09:33:00Z',
      },
      {
        id: '00000000-0000-0000-0000-0000000000d5',
        fromStatus: 'Shipped',
        toStatus: 'Delivered',
        actorUserId: null,
        actorRole: 'MerchantOwner',
        reason: 'تحویل به مشتری در محل کار',
        occurredAt: '2026-11-29T09:34:00Z',
      },
    ];

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return { data: page([{ ...orderSummary, status: 'Delivered' }], 1), response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}') {
        return { data: { ...orderDetail, status: 'Delivered' }, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}/history') {
        return { data: history, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    renderPage();
    await openDetail(user);

    // A note a human typed is content, not noise — keeping it is the contract.
    expect(await screen.findByText('Posted with Tipax, tracking 123456')).toBeInTheDocument();
    expect(await screen.findByText('تحویل به مشتری در محل کار')).toBeInTheDocument();

    // Machine reasons never reach the timeline.
    expect(screen.queryByText('auto_confirmed')).not.toBeInTheDocument();
    expect(screen.queryByText('Order placed.')).not.toBeInTheDocument();
  });

  it('labels the creation row "order placed" when the history entry omits fromStatus', async () => {
    const user = userEvent.setup();

    // The API serialises with `DefaultIgnoreCondition = WhenWritingNull`, so the
    // creation row arrives with no `fromStatus` key at all (undefined — not the
    // explicit `null` the generated DTO type declares). The auto-confirm row
    // keeps its `reason`.
    const historyWithOmittedFromStatus = [
      {
        id: '00000000-0000-0000-0000-0000000000c1',
        toStatus: 'Pending',
        actorUserId: null,
        actorRole: 'Customer',
        reason: null,
        occurredAt: '2026-11-29T09:30:00Z',
      },
      {
        id: '00000000-0000-0000-0000-0000000000c2',
        fromStatus: 'Pending',
        toStatus: 'Confirmed',
        actorUserId: null,
        actorRole: 'MerchantOwner',
        reason: 'auto_confirmed',
        occurredAt: '2026-11-29T09:31:00Z',
      },
    ];

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return {
          data: page([{ ...orderSummary, status: 'Confirmed' }], 1),
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}') {
        return { data: { ...orderDetail, status: 'Confirmed' }, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}/history') {
        return { data: historyWithOmittedFromStatus, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    renderPage();
    await openDetail(user);

    const timelineTitle = screen.getByRole('heading', { level: 3, name: 'تاریخچه وضعیت' });
    const timeline = timelineTitle.nextElementSibling;
    expect(timeline?.tagName).toBe('OL');

    const rows = within(timeline as HTMLElement).getAllByRole('listitem');
    expect(rows).toHaveLength(2);

    // Creation row: no previous status ⇒ the explanatory note must still render.
    // Auto-confirm row: reason path unchanged.
    const rowNotes = rows.map((row) => row.querySelector('p')?.textContent ?? null);
    expect(rowNotes).toEqual(['سفارش ثبت شد', 'سفارش خودکار تأیید شد']);
  });

  it('offers only state-machine transitions and fires PATCH with the snapshot rowVersion', async () => {
    const user = userEvent.setup();
    mockApi('None');
    renderPage();
    await openDetailPaid(user);

    const change = screen.getByRole('button', { name: 'تغییر به «تأییدشده»' });
    expect(change).toHaveClass('min-h-11', 'w-full');
    // FR-4: the destructive cancel action is its own explicit label.
    const cancel = screen.getByRole('button', { name: 'لغو سفارش' });
    expect(cancel).toHaveClass('min-h-11', 'w-full');
    const reason = document.getElementById('order-reason');
    expect(reason).not.toBeNull();
    // §5.2 — both actions sit below the inputs they consume: the next-step row above
    // the note/carrier fields, and the destructive cancel *under* the reason field.
    expect(change.compareDocumentPosition(reason as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((reason as Node).compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'تغییر به «تأییدشده»' }));

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/status', {
        params: { path: { id: ORDER_ID } },
        body: {
          status: 'Confirmed',
          reason: null,
          rowVersion: 1,
          carrierName: null,
          trackingCode: null,
        },
      });
    });
    expect(hapticMock).toHaveBeenCalledWith('success');
  });

  it('patches the row and counts optimistically, rolls back on failure with an inline message', async () => {
    const user = userEvent.setup();
    mockApiWithCounts('None');
    let rejectPatch: (error: unknown) => void = () => {};
    patchMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        }) as never,
    );
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'جزئیات' }));
    const row = screen.getAllByText('#۱۰۴۲')[0]?.closest('li');
    if (!row) {
      throw new Error('order row not found');
    }
    // Wave 9 §3.2 — the per-status counts live inside the shared filter sheet.
    const readCounts = async () => {
      await user.click(screen.getByRole('button', { name: /فیلترها/ }));
      const sheet = await screen.findByRole('dialog');
      const text = sheet.textContent ?? '';
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      return text;
    };

    await user.click(screen.getByRole('button', { name: 'تغییر به «تأییدشده»' }));

    // Optimistic state (ADR §6.4): the row badge flips, the action buttons move
    // to the next legal transitions, and the affected per-status counts shift —
    // all before the request resolves.
    await waitFor(() => {
      expect(within(row).getAllByText('تأییدشده').length).toBeGreaterThanOrEqual(1);
    });
    expect(
      screen.getByRole('button', { name: 'تغییر به «در حال آماده‌سازی»' }),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const optimisticCounts = await readCounts();
    expect(optimisticCounts).toMatch(/تأییدشده\s*۶/);
    expect(optimisticCounts).toMatch(/در انتظار تأیید\s*۲/);
    expect(hapticMock).not.toHaveBeenCalledWith('error');

    rejectPatch({ code: 'stock_restored', detail: 'خطای آزمون: موجودی بازگردانی نشد' });

    // Rolled back to the snapshot, with an inline role="status" message — never
    // role="alert". D-C5-8: `stock_restored` is not on the allow-list, so the
    // localized generic copy renders and the raw server detail stays invisible.
    await waitFor(() => {
      expect(hapticMock).toHaveBeenCalledWith('error');
    });
    const message = await screen.findByText('ارتباط برقرار نشد. یک بار دیگر امتحان کنید.');
    expect(message).toHaveAttribute('role', 'status');
    expect(document.body.textContent ?? '').not.toContain('موجودی بازگردانی نشد');
    await waitFor(() => {
      // The timeline badge keeps the old status text too, hence getAllByText.
      expect(within(row).getAllByText('در انتظار تأیید').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByRole('button', { name: 'تغییر به «تأییدشده»' })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rolledBackCounts = await readCounts();
    expect(rolledBackCounts).toMatch(/در انتظار تأیید\s*۳/);
    expect(rolledBackCounts).toMatch(/تأییدشده\s*۵/);
  });

  it('rolls back a 409 concurrency conflict with the existing message and refetches', async () => {
    const user = userEvent.setup();
    mockApiWithCounts('None');
    patchMock.mockRejectedValue({ code: 'concurrency_conflict', detail: 'row version mismatch' });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'جزئیات' }));
    const callsBefore = getMock.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'تغییر به «تأییدشده»' }));

    const message = await screen.findByText(
      'این سفارش همین حالا تغییر کرده است. صفحه را به‌روزرسانی کنید و دوباره تلاش کنید.',
    );
    expect(message).toHaveAttribute('role', 'status');
    // The stale optimistic guess is discarded and the server state is refetched.
    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    expect(screen.getByRole('button', { name: 'تغییر به «تأییدشده»' })).toBeInTheDocument();
  });

  it('groups status actions: next step row(s) above a visually separated destructive cancel row (P1-7)', async () => {
    const user = userEvent.setup();
    mockApi('None');
    renderPage();
    await openDetailPaid(user);

    const change = screen.getByRole('button', { name: 'تغییر به «تأییدشده»' });
    const cancel = screen.getByRole('button', { name: 'لغو سفارش' });

    // Every transition keeps its 44px floor and never shrinks in a flex row.
    expect(change).toHaveClass('min-h-11', 'shrink-0');
    expect(cancel).toHaveClass('min-h-11', 'shrink-0');

    // Predictable grouping: primary next-step action first, then the note/carrier
    // fields, then the destructive cancel in its own bordered row — never interleaved,
    // never a grid pair where the destructive tap sits beside the next-step tap.
    const reason = document.getElementById('order-reason') as HTMLElement;
    expect(change.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reason.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cancel.parentElement?.parentElement).not.toBe(change.parentElement);

    // Destructive separation: the cancel row carries the divider styling and the
    // destructive ink; the next-step action stays a primary fill.
    const cancelRow = cancel.parentElement as HTMLElement;
    expect(cancelRow).toHaveClass('border-t', 'border-border', 'pt-2');
    expect(cancel).toHaveClass('text-destructive-soft-foreground');
    expect(change.className).not.toContain('destructive');

    // The cancel still opens its inline confirm block (rollback state preserved).
    expect(screen.queryByRole('button', { name: 'تأیید' })).toBeNull();
    await user.click(cancel);
    const confirm = await screen.findByRole('button', { name: 'تأیید' });
    expect(confirm).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'انصراف' })).toHaveClass('min-h-11');
    expect(screen.getByText('با لغو سفارش، موجودی همه اقلام خودکار به انبار برمی‌گردد.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'انصراف' }));
    expect(screen.queryByRole('button', { name: 'تأیید' })).toBeNull();
  });

  it('locks «تغییر به تأییدشده» while the payment receipt waits for review (§5.2)', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    const change = screen.getByRole('button', { name: 'تغییر به «تأییدشده»' });
    expect(change).toBeDisabled();
    expect(change).toHaveAttribute('aria-describedby', 'order-confirm-locked');
    expect(document.getElementById('order-confirm-locked')).toHaveTextContent(
      'تا بررسی فیش پرداخت، تأیید سفارش قفل است.',
    );

    // The lock must not be a silent no-op: the tap does nothing and never fires PATCH.
    await user.click(change);
    expect(patchMock).not.toHaveBeenCalled();
    // Cancel is a different decision and stays available.
    expect(screen.getByRole('button', { name: 'لغو سفارش' })).toBeEnabled();
  });

  it('hides carrier fields for an instant-delivery order and shows «مبلغ نهایی» (§5.2)', async () => {
    const user = userEvent.setup();
    mockApi('None');
    const instant = {
      ...orderDetail,
      status: 'Preparing',
      paymentStatus: 'None',
      shippingMethodNameSnapshot: null,
      shippingCity: null,
      shippingProvince: null,
      shippingAddressSnapshot: null,
      shippingPostalCode: null,
      carrierName: null,
      trackingCode: null,
    };
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return { data: page([{ ...instant, items: [] }], 1), response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}') {
        return { data: instant, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}/history') {
        return { data: historyRows, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();
    await openDetailPaid(user);

    // No destination ⇒ no carrier/tracking inputs, just the reason they are absent.
    expect(screen.queryByLabelText('شرکت حمل‌ونقل (اختیاری)')).toBeNull();
    expect(screen.queryByLabelText('کد رهگیری (اختیاری)')).toBeNull();
    expect(screen.getByText('ارسال آنی است؛ باربری و رهگیری ثبت نمی‌شود.')).toBeInTheDocument();

    // The money card always carries the explicit «مبلغ نهایی» row.
    const money = screen.getByTestId('order-money-summary');
    expect(within(money).getByText('مبلغ نهایی')).toBeInTheDocument();
    expect(within(money).getByText('خلاصهٔ پرداخت')).toBeInTheDocument();
  });

  it('renders no transition actions for a terminal status', async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return {
          data: page([{ ...orderSummary, status: 'Delivered', paymentStatus: 'Verified' }], 1),
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}') {
        return {
          data: { ...orderDetail, status: 'Delivered', paymentStatus: 'Verified' },
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}/history') {
        return {
          data: [
            ...historyRows,
            {
              id: '00000000-0000-0000-0000-0000000000c3',
              fromStatus: 'Shipped',
              toStatus: 'Delivered',
              actorUserId: null,
              actorRole: 'MerchantOwner',
              reason: null,
              occurredAt: '2026-11-30T08:00:00Z',
            },
          ],
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'جزئیات' }));

    expect(
      screen.getByText('این سفارش به وضعیت نهایی رسیده و قابل تغییر نیست.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /تغییر به «/ })).toBeNull();
    expect(screen.queryByLabelText('توضیح یا دلیل (اختیاری)')).toBeNull();
    expect(screen.queryByLabelText('شرکت حمل‌ونقل (اختیاری)')).toBeNull();
  });
});
