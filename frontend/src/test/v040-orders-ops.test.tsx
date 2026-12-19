import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderBulkStatusDialog } from '@/features/merchant/OrderBulkStatusDialog';
import { QuickOrderTable } from '@/features/merchant/QuickOrderTable';
import { TrackingImportDialog } from '@/features/merchant/TrackingImportDialog';
import { MERCHANT_FEATURE, useMerchantFeatures } from '@/features/merchant/useMerchantFeatures';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { operations } from '@/types/api';

/**
 * v0.4.0 §2.9 (F1.7) — the order-operations surfaces against a mocked typed client.
 *
 * Everything here is user-facing behaviour, not implementation detail: what the
 * merchant sees, what the request carries, and what a rejected write does to the
 * screen. The write paths are asserted on their *contract* — `rowVersion` on both
 * inline edits, `mode` + `Idempotency-Key` on the atomic write, a multipart body on
 * the import — because that is what makes a retry safe.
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
const post = vi.mocked(apiClient.POST);
const patch = vi.mocked(apiClient.PATCH);

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <DirectionProvider dir="ltr">
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </DirectionProvider>,
  );
}

const ORDER = {
  id: 'o1',
  orderNumber: 101,
  customerDisplayName: 'Sara',
  placedAt: '2026-11-04T09:30:00Z',
  status: 'Preparing',
  paymentMethod: 'CardToCard',
  paymentStatus: 'Verified',
  totalAmount: 250000,
  currency: 'IRT',
  carrierName: null as string | null,
  trackingCode: null as string | null,
  // §5.1 — a delivery order: the row carries a destination snapshot, so the quick table
  // keeps its «رهگیری» column (an instant-delivery row would hide it).
  shippingAddressSnapshot: 'Valiasr St, No. 12',
  shippingCity: 'Tehran',
  rowVersion: 3,
};

const QUICK_QUERY = { page: 1, pageSize: 100 } as NonNullable<
  operations['Merchant_Orders_List']['parameters']['query']
>;

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  setAppLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('merchant feature flags', () => {
  function FlagProbe() {
    const { has } = useMerchantFeatures('tenant-1');
    return <p>{has(MERCHANT_FEATURE.quickTable) ? 'table-on' : 'table-off'}</p>;
  }

  it('degrades to “all flags off” on 403 instead of failing the surface', async () => {
    get.mockResolvedValueOnce({
      data: undefined,
      error: { code: 'feature_disabled' },
      response: { status: 403 },
    } as never);

    renderWithQuery(<FlagProbe />);
    expect(await screen.findByText('table-off')).toBeInTheDocument();
  });

  it('reads the flags the API reports', async () => {
    get.mockResolvedValueOnce({
      data: { flags: { [MERCHANT_FEATURE.quickTable]: true } },
      error: undefined,
      response: { status: 200 },
    } as never);

    renderWithQuery(<FlagProbe />);
    expect(await screen.findByText('table-on')).toBeInTheDocument();
  });
});

describe('quick order table', () => {
  it('sends the row version with an inline status change', async () => {
    get.mockResolvedValueOnce({
      data: { items: [ORDER], total: 1 },
      error: undefined,
      response: { status: 200 },
    } as never);
    patch.mockResolvedValueOnce({ data: ORDER, error: undefined, response: { status: 200 } } as never);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);
    const select = (await screen.findByRole('combobox')) as HTMLSelectElement;

    // The status the row already holds is never offered as a "next" status; pick one
    // that the transition graph allows ('Preparing' fails or moves forward).
    const option = [...select.options].find((candidate) => candidate.value !== 'Preparing');
    expect(option).toBeDefined();
    await userEvent.selectOptions(select, option!.value);

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/api/v1/merchant/orders/{id}/status',
        expect.objectContaining({
          params: { path: { id: 'o1' } },
          body: expect.objectContaining({ status: option!.value, rowVersion: 3 }),
        }),
      ),
    );
  });

  it('refreshes on a concurrency conflict instead of pretending it saved', async () => {
    get.mockResolvedValue({
      data: { items: [ORDER], total: 1 },
      error: undefined,
      response: { status: 200 },
    } as never);
    patch.mockResolvedValueOnce({
      data: undefined,
      error: { code: 'concurrency_conflict' },
      response: { status: 409 },
    } as never);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);
    const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
    const option = [...select.options].find((candidate) => candidate.value !== 'Preparing');
    await userEvent.selectOptions(select, option!.value);

    expect(
      await screen.findByText('This order changed meanwhile; the row was refreshed.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
  });

  it('sends carrier, code and row version on an inline tracking edit, and Escape cancels', async () => {
    get.mockResolvedValueOnce({
      data: { items: [ORDER], total: 1 },
      error: undefined,
      response: { status: 200 },
    } as never);
    patch.mockResolvedValueOnce({
      data: { ...ORDER, carrierName: 'Post', trackingCode: 'TRK-1' },
      error: undefined,
      response: { status: 200 },
    } as never);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);
    await userEvent.click(await screen.findByRole('button', { name: /Edit tracking for order/i }));

    const carrier = screen.getByLabelText('Carrier');
    const code = screen.getByLabelText('Tracking code');
    await userEvent.type(carrier, 'Post');
    await userEvent.type(code, 'TRK-1');

    // Escape closes the editor without writing.
    await userEvent.type(code, '{Escape}');
    expect(screen.queryByLabelText('Tracking code')).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /Edit tracking for order/i }));
    await userEvent.type(screen.getByLabelText('Carrier'), 'Post');
    await userEvent.type(screen.getByLabelText('Tracking code'), 'TRK-1');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/api/v1/merchant/orders/{id}/tracking',
        expect.objectContaining({
          params: { path: { id: 'o1' } },
          body: { carrierName: 'Post', trackingCode: 'TRK-1', rowVersion: 3 },
        }),
      ),
    );
  });
});

describe('tracking import dialog', () => {
  const PREVIEW = {
    mode: 'partial',
    counts: { total: 5, matched: 1, notFound: 1, invalid: 2, duplicate: 1 },
    rows: [
      { line: 1, orderNumber: 101, trackingCode: 'TRK-1', carrier: 'Post', orderId: 'o1', currentStatus: 'Preparing', match: true, errorCode: null, errorMessage: null },
      { line: 2, orderNumber: 999, trackingCode: 'TRK-2', carrier: null, orderId: null, currentStatus: null, match: false, errorCode: 'order_not_found', errorMessage: null },
      { line: 3, orderNumber: 102, trackingCode: 'TRK-3', carrier: null, orderId: null, currentStatus: null, match: false, errorCode: 'ambiguous_order', errorMessage: null },
      { line: 4, orderNumber: 103, trackingCode: '', carrier: null, orderId: 'o3', currentStatus: 'Shipped', match: true, errorCode: 'tracking_invalid', errorMessage: null },
      { line: 5, orderNumber: 101, trackingCode: 'TRK-1', carrier: null, orderId: 'o1', currentStatus: 'Preparing', match: true, errorCode: 'duplicate_in_file', errorMessage: null },
    ],
  };

  const RESULT = {
    mode: 'partial',
    counts: { total: 2, matched: 2, notFound: 0, invalid: 0, duplicate: 0 },
    applied: 2,
    rejected: 0,
    rows: [
      { line: 1, orderNumber: 101, trackingCode: 'TRK-1', carrier: 'Post', orderId: 'o1', currentStatus: 'Preparing', match: true, errorCode: null, errorMessage: null },
      { line: 2, orderNumber: 102, trackingCode: 'TRK-2', carrier: null, orderId: 'o2', currentStatus: 'Preparing', match: true, errorCode: null, errorMessage: null },
    ],
  };

  function pickFile() {
    const input = document.querySelector('#tracking-import-file') as HTMLInputElement;
    const file = new File(['order,code\n101,TRK-1\n'], 'tracking.csv', { type: 'text/csv' });
    return userEvent.upload(input, file);
  }

  it('renders every match class in the preview and applies with a keyed multipart post', async () => {
    post.mockResolvedValueOnce({
      data: PREVIEW,
      error: undefined,
      response: { status: 200, headers: new Headers() },
    } as never);
    post.mockResolvedValueOnce({
      data: RESULT,
      error: undefined,
      response: { status: 200, headers: new Headers() },
    } as never);

    renderWithQuery(<TrackingImportDialog open tenantKey="tenant-1" onClose={() => undefined} />);
    await pickFile();
    await userEvent.click(screen.getByRole('button', { name: 'Preview file' }));

    await screen.findByText('Matched');
    expect(screen.getByText('Order not found')).toBeInTheDocument();
    expect(screen.getByText('More than one order')).toBeInTheDocument();
    expect(screen.getByText('Invalid')).toBeInTheDocument();
    expect(screen.getByText('Duplicate in file')).toBeInTheDocument();

    // The import defaults to the safe per-order mode; select it explicitly so the
    // two invalid rows in this file do not disable the apply button.
    await userEvent.click(
      within(screen.getByRole('radiogroup')).getByRole('radio', { name: 'Order by order' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Apply changes' }));

    const applyCall = post.mock.calls.find(
      (call) => call[0] === '/api/v1/merchant/orders/tracking-import',
    );
    expect(applyCall).toBeDefined();
    const applyOptions = (applyCall?.[1] ?? {}) as Record<string, unknown>;
    expect(applyOptions.params).toEqual({ query: { mode: 'partial' } });
    expect(applyOptions.body).toBeInstanceOf(FormData);
    const importKey = (applyOptions.headers as Record<string, string> | undefined)?.['Idempotency-Key'] ?? '';
    expect(importKey.length).toBeGreaterThan(0);

    expect(await screen.findByText(/2 applied/)).toBeInTheDocument();
  });

  it('blocks an oversize file in the browser and never uploads it', async () => {
    renderWithQuery(<TrackingImportDialog open tenantKey="tenant-1" onClose={() => undefined} />);
    const input = document.querySelector('#tracking-import-file') as HTMLInputElement;
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.csv', { type: 'text/csv' });
    await userEvent.upload(input, big);

    expect(await screen.findByText('The file must be 1 MiB or smaller.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  /**
   * v0.5.0 item 6 — the raw `<input type="file">` is gone from the surface: the
   * control is a design-system button, the chosen file is named in the dialog, and
   * a separate remove action clears it (re-picking the same file must work again).
   */
  it('uses the design-system picker, names the chosen file, and clears it', async () => {
    post.mockResolvedValueOnce({
      data: PREVIEW,
      error: undefined,
      response: { status: 200, headers: new Headers() },
    } as never);
    renderWithQuery(<TrackingImportDialog open tenantKey="tenant-1" onClose={() => undefined} />);

    const trigger = screen.getByRole('button', { name: 'Choose a file' });
    const input = document.querySelector('#tracking-import-file') as HTMLInputElement;
    // The native input stays as the picker's plumbing only: clipped, out of the
    // tab order, and never announced as a control of its own.
    expect(input).toHaveClass('sr-only');
    expect(input).toHaveAttribute('tabindex', '-1');
    expect(input).toHaveAttribute('aria-hidden', 'true');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', '.csv,.xlsx');

    await userEvent.upload(input, new File(['order,code\n101,TRK-1\n'], 'tracking.csv', { type: 'text/csv' }));

    expect(await screen.findByText('tracking.csv')).toBeInTheDocument();
    expect(trigger).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove the chosen file' }));
    expect(screen.queryByText('tracking.csv')).not.toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  /**
   * v0.8.1 §D7b — the regression this pins is the WebView's own raw file input
   * ("Choose File / No file chosen") reappearing in the fa dialog. The visible
   * control is the design-system button labelled «انتخاب فایل»; the native input
   * is clipped, out of the tab order and hidden from the accessibility tree.
   */
  it('shows the Persian «انتخاب فایل» button and keeps the native input hidden', () => {
    setAppLanguage('fa');
    renderWithQuery(<TrackingImportDialog open tenantKey="tenant-1" onClose={() => undefined} />);

    expect(screen.getByRole('button', { name: 'انتخاب فایل' })).toBeInTheDocument();
    const input = document.querySelector('#tracking-import-file') as HTMLInputElement;
    expect(input).toHaveClass('sr-only');
    expect(input).toHaveAttribute('aria-hidden', 'true');
    expect(input).toHaveAttribute('tabindex', '-1');
    // Nothing in the dialog leaks the browser's untranslated file chrome.
    expect(document.body.textContent ?? '').not.toContain('Choose File');
    expect(document.body.textContent ?? '').not.toContain('No file chosen');
  });
});

/**
 * v0.4.0 QA sweep §5.1 — the quick table's triaged structure: a status select that can
 * hold «در انتظار تأیید», a pinned opaque order-number column that paints over the rows
 * it scrolls past, and a tracking action that only exists for orders that actually ship.
 */
describe('quick order table structure (v0.4.0 QA sweep)', () => {
  const DIGITAL = {
    ...ORDER,
    id: 'o2',
    orderNumber: 102,
    trackingCode: null as string | null,
    carrierName: null as string | null,
    shippingAddressSnapshot: null as string | null,
    shippingCity: null as string | null,
  };

  function mockRows(rows: unknown[]) {
    get.mockResolvedValue({
      data: { items: rows, total: rows.length },
      error: undefined,
      response: { status: 200, headers: new Headers() },
    } as never);
  }

  it('keeps the status select wide enough for its longest label and names it', async () => {
    mockRows([ORDER]);
    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    const select = await screen.findByRole('combobox', { name: 'Status' });
    expect(select).toHaveClass('min-w-28', 'min-h-11', 'whitespace-nowrap');
    // The cell no longer declares its own min-width: the fixed-layout colgroup
    // owns column widths (v0.8.1 §B2 — status is the 10rem third column, wide
    // enough for the full «در انتظار تأیید» label at 16px), so no single cell
    // can stretch its column and squeeze the neighbours.
    expect(select.closest('td')).not.toHaveClass('min-w-28');
    const tableEl = screen.getByRole('table', { name: 'Orders table' });
    expect(tableEl).toHaveClass('table-fixed');
    expect(tableEl.querySelectorAll('col')[2]).toHaveClass('w-40');
  });

  it('isolates Latin customer names so end-truncation keeps the start of the name (v0.8.1 §B2)', async () => {
    mockRows([
      { ...ORDER, customerDisplayName: 'Mohammad Adeli' },
      { ...ORDER, id: 'o2', orderNumber: 102, customerDisplayName: 'گالری نور' },
    ]);
    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    const latinCell = (await screen.findByText('Mohammad Adeli')).closest('td') as HTMLElement;
    expect(latinCell).toHaveAttribute('dir', 'ltr');
    expect(latinCell).toHaveClass('[unicode-bidi:isolate]', 'truncate', 'text-start', 'min-w-0');

    const persianCell = screen.getByText('گالری نور').closest('td') as HTMLElement;
    expect(persianCell).not.toHaveAttribute('dir');
    expect(persianCell).not.toHaveClass('[unicode-bidi:isolate]');
    expect(persianCell).toHaveClass('truncate');
  });

  it('pins an opaque order-number column above the rows it scrolls past', async () => {
    mockRows([ORDER]);
    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    const header = await screen.findByRole('columnheader', { name: 'Order' });
    expect(header).toHaveClass('sticky', 'start-0', 'z-30', 'bg-card');

    const firstRow = screen.getAllByRole('row')[1] as HTMLElement;
    const cell = within(firstRow).getAllByRole('cell')[0] as HTMLElement;
    expect(cell).toHaveClass('sticky', 'start-0', 'z-10', 'bg-card');
    expect(cell.className).toContain('border-e');
    expect(within(cell).getByRole('button', { name: /#?\s*101/ })).toHaveTextContent('#101');

    // `border-separate` is what lets the pinned background paint over its neighbour, and
    // the bound height is what gives `sticky top-0` something to stick to.
    const table = screen.getByRole('table', { name: 'Orders table' });
    expect(table).toHaveClass('border-separate');
    expect(table.parentElement).toHaveClass('overflow-auto', 'overflow-x-auto', 'w-full', 'max-w-full', 'min-w-0');
    expect(table.querySelector('thead')).toHaveClass('sticky', 'top-0', 'z-20', 'bg-card');

    // Horizontal scroll is confined to the table box: every ancestor up to the
    // page root is width-bounded and clips on x, so the document itself can
    // never scroll sideways (RTL or LTR) and take the whole page with it.
    const section = table.closest('section') as HTMLElement;
    // v0.8.2 — the orders surface is full-bleed (its own horizontal padding keeps the
    // content where it was) so the geometry probe can anchor header, bottom nav and the
    // orders surface to the same ±1 px viewport edge.
    expect(section).toHaveClass(
      '-mx-4',
      'w-auto',
      'max-w-none',
      'min-w-0',
      'overflow-x-clip',
      'px-4',
      'sm:mx-0',
      'sm:w-full',
    );
    expect(firstRow).toHaveClass('align-middle');
  });

  it('hides tracking for an instant-delivery row and offers an edit when a code exists', async () => {
    mockRows([DIGITAL]);
    const { unmount } = renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    // No destination and no code anywhere ⇒ the whole column goes away.
    expect(await screen.findByText('#102')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Tracking' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit tracking/ })).not.toBeInTheDocument();
    unmount();

    mockRows([{ ...DIGITAL, trackingCode: 'TRK-1', carrierName: 'Post' }]);
    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    expect(await screen.findByRole('columnheader', { name: 'Tracking' })).toBeInTheDocument();
    const edit = await screen.findByRole('button', { name: /Edit tracking for order/ });
    expect(edit).toHaveClass('min-h-11');
    expect(edit).toHaveTextContent('Edit tracking');
  });

  it('keeps the column for a mixed list but says tracking is not required on the digital row', async () => {
    mockRows([ORDER, DIGITAL]);
    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    expect(await screen.findByRole('columnheader', { name: 'Tracking' })).toBeInTheDocument();
    // One delivery row ⇒ the column stays; the instant row reports why it is empty.
    expect(
      screen.getByText('Instant delivery — no tracking'),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Edit tracking|^Tracking$/ }).length).toBeGreaterThan(0);
  });
});

describe('atomic bulk status', () => {
  const PREVIEW = {
    mode: 'atomic',
    totalCount: 2,
    invalidCount: 1,
    items: [
      {
        orderId: 'o1',
        orderNumber: 101,
        currentStatus: 'Preparing',
        targetStatus: 'Shipped',
        valid: true,
        errorCode: null,
        stockEffect: [{ productId: 'p1', productName: 'Kettle', delta: -1 }],
      },
      {
        orderId: 'o2',
        orderNumber: 102,
        currentStatus: 'Pending',
        targetStatus: 'Shipped',
        valid: false,
        errorCode: 'order_not_shipped',
        stockEffect: [],
      },
    ],
  };

  async function openPreview() {
    renderWithQuery(
      <OrderBulkStatusDialog
        open
        tenantKey="tenant-1"
        orderIds={['o1', 'o2']}
        atomicEnabled
        rowVersions={{ o1: 3, o2: 4 }}
        onClose={() => undefined}
      />,
    );

    const target = document.querySelector('#bulk-target-status') as HTMLSelectElement;
    await userEvent.selectOptions(target, 'Shipped');
    await userEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await screen.findByText('Per-order outcome');
  }

  it('blocks “apply” in atomic mode while a row cannot change', async () => {
    post.mockResolvedValueOnce({ data: PREVIEW, error: undefined, response: { status: 200 } } as never);

    await openPreview();

    expect(screen.getByText('Kettle: -1')).toBeInTheDocument();
    expect(
      await screen.findByText('All-or-nothing is blocked while any order cannot change.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeDisabled();

    // The mode lives in the selection step; going back is how a merchant overrides it.
    await userEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    const modeGroup = screen.getByRole('radiogroup');
    expect(within(modeGroup).getByRole('radio', { name: 'Order by order' })).toBeInTheDocument();
  });

  it('sends mode, target and expected row versions with an idempotency key', async () => {
    // Selection → atomic preview (blocked) → back → per-order preview → apply.
    post.mockResolvedValueOnce({ data: PREVIEW, error: undefined, response: { status: 200 } } as never);
    post.mockResolvedValueOnce({
      data: { ...PREVIEW, mode: 'partial' },
      error: undefined,
      response: { status: 200 },
    } as never);
    post.mockResolvedValueOnce({
      data: {
        mode: 'partial',
        totalRequested: 2,
        succeededCount: 1,
        failedCount: 1,
        applied: 1,
        rejected: 1,
        results: [
          { orderId: 'o1', orderNumber: 101, succeeded: true, errorCode: null },
          { orderId: 'o2', orderNumber: 102, succeeded: false, errorCode: 'order_not_shipped' },
        ],
      },
      error: undefined,
      response: { status: 200 },
    } as never);

    await openPreview();
    await userEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    await userEvent.click(
      within(screen.getByRole('radiogroup')).getByRole('radio', { name: 'Order by order' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await screen.findByText('Per-order outcome');
    await userEvent.click(screen.getByRole('button', { name: 'Apply changes' }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    const applyCall = post.mock.calls[2] as unknown as [string, Record<string, unknown>] | undefined;
    expect(applyCall).toBeDefined();
    const [endpoint, options] = applyCall!;
    expect(endpoint).toBe('/api/v1/merchant/orders/bulk-status');
    expect(options.body).toMatchObject({
      orderIds: ['o1', 'o2'],
      targetStatus: 'Shipped',
      mode: 'partial',
      expectedRowVersions: { o1: 3, o2: 4 },
    });
    expect(((options.headers as Record<string, string>)['Idempotency-Key'] ?? '').length).toBeGreaterThan(0);
  });

  it('renders the replay banner when the same payload is replayed', async () => {
    post.mockResolvedValueOnce({
      data: {
        mode: 'atomic',
        totalCount: 1,
        invalidCount: 0,
        items: [
          {
            orderId: 'o1',
            orderNumber: 101,
            currentStatus: 'Preparing',
            targetStatus: 'Shipped',
            valid: true,
            errorCode: null,
            stockEffect: [],
          },
        ],
      },
      error: undefined,
      response: { status: 200 },
    } as never);
    post.mockResolvedValueOnce({
      data: {
        mode: 'atomic',
        totalRequested: 1,
        succeededCount: 1,
        failedCount: 0,
        applied: 1,
        rejected: 0,
        results: [{ orderId: 'o1', orderNumber: 101, succeeded: true, errorCode: null }],
      },
      error: undefined,
      response: { status: 200, headers: new Headers({ 'Idempotent-Replay': 'true' }) },
    } as never);

    await openPreview();
    await userEvent.click(screen.getByRole('button', { name: 'Apply changes' }));

    expect(
      await screen.findByText('Played back from the earlier request; nothing was applied twice.'),
    ).toBeInTheDocument();
  });
});
