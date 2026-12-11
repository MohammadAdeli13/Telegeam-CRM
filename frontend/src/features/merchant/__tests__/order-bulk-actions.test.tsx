import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-c §3.2 — bulk selection + bulk status.
 *
 * The contract is split in two halves: what the bar offers (selection state lives on
 * the page) and what the dialog sends (ids, target status, note) and then shows
 * (succeeded/failed counts and every rejected order). A partially failed batch must
 * never read as success.
 */

const harness = vi.hoisted(() => ({
  posts: [] as Array<{ path: string; body: unknown }>,
  bulkResult: null as unknown,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string, options?: { params?: { query?: Record<string, unknown> } }) => {
        const query = options?.params?.query ?? {};
        const ok = (data: unknown) => ({ data, response: new Response() });
        if (path === '/api/v1/merchant/orders') {
          if (query.pageSize === 1 && typeof query.status === 'string') {
            return ok({ items: [], total: query.status === 'Pending' ? 2 : 0, page: 1, pageSize: 1 });
          }
          return ok({ items: [firstOrder, secondOrder], total: 2, page: 1, pageSize: 20 });
        }
        if (path === '/api/v1/merchant/orders/filter-options') {
          return ok({ provinces: [], cities: [] });
        }
        if (path === '/api/v1/merchant/categories') {
          return ok({ items: [], total: 0, page: 1, pageSize: 100 });
        }
        if (path === '/api/v1/merchant/products') {
          return ok({ items: [], total: 0, page: 1, pageSize: 20 });
        }
        return ok(null);
      }),
      POST: vi.fn(async (path: string, options?: { body?: unknown }) => {
        harness.posts.push({ path, body: options?.body });
        if (path === '/api/v1/merchant/orders/bulk-status') {
          return { data: harness.bulkResult, response: new Response() };
        }
        return { data: null, response: new Response() };
      }),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      PUT: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
    },
  };
});

const FIRST_ID = '11111111-1111-1111-1111-111111111111';
const SECOND_ID = '22222222-2222-2222-2222-222222222222';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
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
    languageCode: 'en',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const firstOrder = {
  id: FIRST_ID,
  orderNumber: 1042,
  customerId: '00000000-0000-0000-0000-0000000000aa',
  customerDisplayName: 'Sara Ahmadi',
  status: 'Pending',
  subtotalAmount: 850_000,
  shippingAmount: 50_000,
  totalAmount: 900_000,
  currency: 'IRT',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  shippingCity: 'Tehran',
  carrierName: null,
  trackingCode: null,
  note: null,
  placedAt: '2026-11-29T09:30:00Z',
  rowVersion: '1',
};

const secondOrder = {
  ...firstOrder,
  id: SECOND_ID,
  orderNumber: 1043,
  customerDisplayName: 'Reza Karimi',
  totalAmount: 480_000,
  placedAt: '2026-11-30T11:00:00Z',
};

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

async function enterSelectionMode() {
  const user = userEvent.setup();
  await screen.findByText('#1042');
  await screen.findByText('#1043');
  await user.click(screen.getByRole('button', { name: 'Select multiple' }));
  await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
  return user;
}

function bulkPosts() {
  return harness.posts.filter((post) => post.path === '/api/v1/merchant/orders/bulk-status');
}

/**
 * The result panel has two «Close» controls: the dialog chrome's X and the footer
 * button. The footer one is the last in DOM order.
 */
async function closeResult(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  const buttons = within(dialog).getAllByRole('button', { name: 'Close' });
  const footer = buttons[buttons.length - 1];
  if (!footer) {
    throw new Error('the result panel has no close button');
  }
  await user.click(footer);
}

beforeEach(() => {
  setAppLanguage('en');
  harness.posts = [];
  harness.bulkResult = null;
  clearSession();
  setSession(session);
});

describe('bulk selection bar', () => {
  it('only exists while something is selected, and shows the live count', async () => {
    renderPage();
    await screen.findByText('#1042');

    // No selection mode → no checkboxes anywhere.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    const user = await enterSelectionMode();
    expect(screen.queryByText('Cancel selection')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change status in bulk' })).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Select order #1042' }));

    expect(await screen.findByText('1 orders selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change status in bulk' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print in bulk' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel selection' }));
    await waitFor(() => expect(screen.queryByText('1 orders selected')).toBeNull());
    expect(screen.getByRole('checkbox', { name: 'Select order #1042' })).not.toBeChecked();
  });

  it('select-all-on-page selects every visible row and clearing returns to zero', async () => {
    renderPage();
    const user = await enterSelectionMode();

    await user.click(screen.getByRole('button', { name: 'Select all on this page' }));

    expect(await screen.findByText('2 orders selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select order #1042' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select order #1043' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Select all on this page' }));
    await waitFor(() => expect(screen.queryByText('2 orders selected')).toBeNull());
  });
});

describe('bulk status dialog', () => {
  it('warns that Cancelled returns stock and cannot be undone', async () => {
    renderPage();
    const user = await enterSelectionMode();
    await user.click(screen.getByRole('checkbox', { name: 'Select order #1042' }));
    await user.click(await screen.findByRole('button', { name: 'Change status in bulk' }));

    const dialog = await screen.findByRole('dialog', { name: 'Change status for several orders' });
    expect(
      within(dialog).queryByText(
        'Choosing Cancelled returns these orders’ stock to inventory and cannot be undone.',
      ),
    ).toBeNull();

    await user.selectOptions(within(dialog).getByLabelText('Target status'), 'Cancelled');

    expect(
      within(dialog).getByText(
        'Choosing Cancelled returns these orders’ stock to inventory and cannot be undone.',
      ),
    ).toBeInTheDocument();
  });

  it('posts the selected ids, target status and note, and renders the mixed result honestly', async () => {
    harness.bulkResult = {
      totalRequested: 2,
      succeededCount: 1,
      failedCount: 1,
      results: [
        { orderId: FIRST_ID, orderNumber: 1042, succeeded: true, errorCode: null },
        { orderId: SECOND_ID, orderNumber: 1043, succeeded: false, errorCode: 'order_not_found' },
      ],
    };

    renderPage();
    const user = await enterSelectionMode();
    await user.click(screen.getByRole('checkbox', { name: 'Select order #1042' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select order #1043' }));
    await user.click(await screen.findByRole('button', { name: 'Change status in bulk' }));

    const dialog = await screen.findByRole('dialog', { name: 'Change status for several orders' });
    await user.selectOptions(within(dialog).getByLabelText('Target status'), 'Confirmed');
    await user.type(within(dialog).getByLabelText('Note (optional)'), '  packed for courier  ');
    await user.click(within(dialog).getByRole('button', { name: 'Apply status' }));

    await waitFor(() => expect(bulkPosts()).toHaveLength(1));
    expect(bulkPosts()[0]?.body).toEqual({
      orderIds: [FIRST_ID, SECOND_ID],
      targetStatus: 'Confirmed',
      note: 'packed for courier',
    });

    expect(await within(dialog).findByText('1 orders updated and 1 rejected.')).toBeInTheDocument();
    expect(within(dialog).getByText('Rejected orders')).toBeInTheDocument();
    const rejectedRow = within(dialog).getByText('#1043').closest('li');
    expect(rejectedRow).not.toBeNull();
    expect(rejectedRow).toHaveTextContent('This order was not found.');
    expect(within(dialog).queryByText('#1042')).toBeNull();

    // The rejected order stays selected so a retry is one tap away.
    await closeResult(user, dialog);
    expect(await screen.findByText('1 orders selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select order #1043' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select order #1042' })).not.toBeChecked();
  });

  it('a fully successful batch shows no rejected block and clears the selection', async () => {
    harness.bulkResult = {
      totalRequested: 2,
      succeededCount: 2,
      failedCount: 0,
      results: [
        { orderId: FIRST_ID, orderNumber: 1042, succeeded: true, errorCode: null },
        { orderId: SECOND_ID, orderNumber: 1043, succeeded: true, errorCode: null },
      ],
    };

    renderPage();
    const user = await enterSelectionMode();
    await user.click(screen.getByRole('button', { name: 'Select all on this page' }));
    await user.click(await screen.findByRole('button', { name: 'Change status in bulk' }));

    const dialog = await screen.findByRole('dialog', { name: 'Change status for several orders' });
    await user.selectOptions(within(dialog).getByLabelText('Target status'), 'Confirmed');
    await user.click(within(dialog).getByRole('button', { name: 'Apply status' }));

    expect(await within(dialog).findByText('2 orders updated and 0 rejected.')).toBeInTheDocument();
    expect(within(dialog).queryByText('Rejected orders')).toBeNull();

    await closeResult(user, dialog);
    await waitFor(() => expect(screen.queryByText(/orders selected/)).toBeNull());
  });
});
