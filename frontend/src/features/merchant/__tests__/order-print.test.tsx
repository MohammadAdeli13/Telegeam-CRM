import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { OrderPrintDialog } from '@/features/merchant/OrderPrintDialog';
import {
  buildPrintDocument,
  escapeHtml,
  printFileName,
  type PrintDocumentInput,
  type PrintLabels,
  type PrintOrder,
  type PrintPalette,
  type PrintShop,
} from '@/features/merchant/print/print-document';
import {
  downloadPrintFile,
  printFileExtension,
  savedPrintFileName,
} from '@/features/merchant/print/print-client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-c §3.3 — invoice / shipping-label printing.
 *
 * Three layers, each asserted where it belongs:
 *  1. the builder is a pure function of data + labels, so the document content is
 *     asserted on its own HTML instead of through a rendered dialog;
 *  2. the client owns the two irreversible browser actions (print frame, Blob
 *     download) and is the only place a test may stub them;
 *  3. the page must send exactly the ids the merchant selected to `/print-data`.
 */

const harness = vi.hoisted(() => ({
  posts: [] as Array<{
    path: string;
    body: Record<string, unknown>;
    query: Record<string, unknown>;
  }>,
  printData: null as unknown,
  printHtml: vi.fn<(html: string) => Promise<boolean>>(),
  // F1-6 — the `print-document` response and the Telegram surface the dialog probes.
  // v0.4.1 — `code` is the structured problem code the 422 body carries (`code` is what
  // `extractProblemCode` reads), so a test can drive the allow-list copy path.
  printDocument: { status: 200, data: { downloadUrl: '', fileName: '' }, code: '' } as {
    status: number;
    data: { downloadUrl: string; fileName: string } | null;
    code: string;
  },
  inTelegram: false,
  // v0.4.1 — an unresolved gate lets a test observe the per-button "preparing" state
  // before the POST settles.
  printGate: null as Promise<void> | null,
  bridge: vi.fn<(url: string, fileName: string, onResult?: (accepted: boolean) => void) => boolean>(),
  openTelegramLink: vi.fn<(url: string) => boolean>(),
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
          return ok({ items: [firstOrderSummary, secondOrderSummary], total: 2, page: 1, pageSize: 20 });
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
      POST: vi.fn(
        async (
          path: string,
          options?: {
            body?: { orderIds?: string[] } & Record<string, unknown>;
            params?: { query?: Record<string, unknown> };
          },
        ) => {
          harness.posts.push({
            path,
            body: (options?.body ?? {}) as Record<string, unknown>,
            query: options?.params?.query ?? {},
          });
          if (path === '/api/v1/merchant/orders/print-data') {
            const requested = options?.body?.orderIds ?? [];
            const data = harness.printData as { shop: PrintShop; orders: PrintOrder[] };
            return {
              data: {
                shop: data.shop,
                orders: data.orders.filter((order) => requested.includes(order.orderId)),
              },
              response: new Response(),
            };
          }
          if (path === '/api/v1/merchant/orders/print-document') {
            if (harness.printGate) {
              await harness.printGate;
            }
            const { status, data, code } = harness.printDocument;
            return {
              data: status < 400 ? data : null,
              error:
                status < 400
                  ? undefined
                  : { title: 'print-document failed', code: code || undefined },
              response: new Response(null, { status }),
            };
          }
          return { data: null, response: new Response() };
        },
      ),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      PUT: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
    },
  };
});

// The print frame is never opened in jsdom; the download helper stays real so the
// object-URL lifecycle can be asserted. The wrapper delegates on every call, so a
// test can swap `harness.printHtml` per case.
vi.mock('@/features/merchant/print/print-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/merchant/print/print-client')>();
  return {
    ...actual,
    printHtmlDocument: (html: string) => harness.printHtml(html),
  };
});

// F1-6 — the download ladder is Telegram-version dependent, so the three primitives are
// swapped for recorders while every other helper keeps its real implementation.
vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    isInsideTelegram: () => harness.inTelegram,
    downloadFileViaBridge: (url: string, fileName: string, onResult?: (ok: boolean) => void) =>
      harness.bridge(url, fileName, onResult),
    openTelegramLink: (url: string) => harness.openTelegramLink(url),
  };
});

const FIRST_ID = '11111111-1111-1111-1111-111111111111';
const SECOND_ID = '22222222-2222-2222-2222-222222222222';

const shop: PrintShop = {
  name: 'Noor Gallery',
  logoUrl: null,
  phone: '02188776655',
  address: 'Vali-Asr 12, Tehran',
};

const labels: PrintLabels = {
  invoice: 'INVOICE',
  label: 'LABEL',
  sender: 'SENDER',
  recipient: 'RECIPIENT',
  buyer: 'BUYER',
  address: 'ADDRESS',
  phone: 'PHONE',
  postalCode: 'POSTAL',
  orderNumber: 'ORDER NO',
  orderDate: 'ORDER DATE',
  items: 'ITEMS',
  itemCount: 'ITEM COUNT',
  shippingMethod: 'SHIPPING METHOD',
  trackingCode: 'TRACKING',
  subtotal: 'SUBTOTAL',
  discount: 'DISCOUNT',
  couponCode: 'COUPON',
  shipping: 'SHIPPING',
  total: 'TOTAL',
  customerNote: 'NOTE',
  quantity: 'QTY',
  unitPrice: 'UNIT',
  lineTotal: 'LINE',
  product: 'ITEM',
  empty: 'EMPTY',
};

const palette: PrintPalette = {
  paper: '#FFFFFF',
  ink: '#01161E',
  muted: '#41626E',
  border: '#D4E0DC',
};

const printOrder: PrintOrder = {
  orderId: FIRST_ID,
  orderNumber: 1042,
  placedAtUtc: '2026-11-29T09:30:00Z',
  status: 'Pending',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  customerName: 'Sara Ahmadi',
  recipientName: 'Reza Karimi',
  recipientPhone: '09121234567',
  shippingProvince: 'Tehran',
  shippingCity: 'Tehran',
  shippingAddress: 'Vali-Asr 12',
  shippingPostalCode: '1234567890',
  shippingMethodName: 'Post',
  carrierName: 'Tipax',
  trackingCode: 'TRK-99-88-77',
  subtotalAmount: 500_000,
  discountAmount: 20_000,
  couponCode: 'WELCOME10',
  shippingAmount: 50_000,
  totalAmount: 530_000,
  currency: 'IRT',
  customerNote: 'Leave at the door',
  items: [
    { productTitle: 'Wool shawl', quantity: 2, unitPrice: 100_000, lineTotal: 200_000 },
    { productTitle: 'Silk scarf', quantity: 1, unitPrice: 300_000, lineTotal: 300_000 },
  ],
};

const secondPrintOrder: PrintOrder = {
  ...printOrder,
  orderId: SECOND_ID,
  orderNumber: 1043,
  customerName: 'Maryam Sadeghi',
  recipientName: 'Maryam Sadeghi',
  items: [{ productTitle: 'Cotton shirt', quantity: 1, unitPrice: 480_000, lineTotal: 480_000 }],
};

function buildInput(overrides: Partial<PrintDocumentInput> = {}): PrintDocumentInput {
  return {
    shop,
    orders: [printOrder],
    docType: 'invoice',
    paper: 'a4',
    language: 'en',
    shopCurrency: 'IRT',
    labels,
    ...overrides,
  };
}

function parseDocument(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/** The live preview is an iframe with `srcDoc`; jsdom does not render it, so the
 *  document is re-parsed from the attribute. */
function previewHtml(dialog: HTMLElement): string {
  const frame = within(dialog).getByTitle('Print preview');
  return frame.getAttribute('srcDoc') ?? '';
}

function activeTenantFixture() {
  return {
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
}

const activeTenant = activeTenantFixture();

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

const firstOrderSummary = {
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

const secondOrderSummary = {
  ...firstOrderSummary,
  id: SECOND_ID,
  orderNumber: 1043,
  customerDisplayName: 'Maryam Sadeghi',
  totalAmount: 480_000,
};

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

beforeEach(() => {
  setAppLanguage('en');
  harness.posts = [];
  harness.printHtml = vi.fn<(html: string) => Promise<boolean>>(async () => true);
  harness.printData = { shop, orders: [printOrder, secondPrintOrder] };
  harness.printDocument = {
    status: 200,
    data: { downloadUrl: 'https://files.test/print/invoice-1.pdf', fileName: 'invoice-1.pdf' },
    code: '',
  };
  harness.inTelegram = false;
  harness.printGate = null;
  harness.bridge = vi.fn<
    (url: string, fileName: string, onResult?: (accepted: boolean) => void) => boolean
  >(() => false);
  harness.openTelegramLink = vi.fn<(url: string) => boolean>(() => true);
  clearSession();
  setSession(session);
});

describe('print document builder', () => {
  it('lays out the invoice: shop block, buyer block, item table and totals', () => {
    const doc = parseDocument(buildPrintDocument(buildInput(), palette));

    const invoice = doc.querySelector('section.doc');
    expect(invoice).not.toBeNull();
    expect(invoice?.getAttribute('aria-label')).toBe('INVOICE');

    // Shop block.
    expect(doc.querySelector('.shop-name')?.textContent).toBe('Noor Gallery');
    expect(doc.querySelector('.shop-line')?.textContent).toContain('02188776655');
    expect(doc.body.textContent).toContain('Vali-Asr 12, Tehran');

    // Buyer block.
    const party = doc.querySelector('section.party');
    expect(party?.getAttribute('aria-label')).toBe('BUYER');
    expect(party?.querySelector('.party-name')?.textContent).toBe('Sara Ahmadi');
    expect(party?.textContent).toContain('09121234567');
    expect(party?.textContent).toContain('Tehran · Tehran · Vali-Asr 12');
    expect(party?.textContent).toContain('1234567890');

    // Items.
    const rows = Array.from(doc.querySelectorAll('.items tbody tr')).map((row) =>
      row.querySelector('.col-title')?.textContent,
    );
    expect(rows).toEqual(['Wool shawl', 'Silk scarf']);
    expect(doc.querySelector('.items thead')?.textContent).toContain('QTY');
    expect(doc.querySelector('.items thead')?.textContent).toContain('LINE');

    // Totals, including the coupon that produced the discount.
    const totals = doc.querySelector('.totals');
    expect(totals?.textContent).toContain('SUBTOTAL');
    expect(totals?.textContent).toContain('DISCOUNT');
    expect(totals?.textContent).toContain('COUPON');
    expect(totals?.textContent).toContain('WELCOME10');
    expect(totals?.textContent).toContain('SHIPPING');
    expect(totals?.textContent).toContain('TOTAL');

    expect(doc.body.textContent).toContain('Leave at the door');
  });

  it('lays out the shipping label: sender, recipient, postal code and tracking code', () => {
    const doc = parseDocument(buildPrintDocument(buildInput({ docType: 'label' }), palette));

    const label = doc.querySelector('section.doc-label');
    expect(label).not.toBeNull();
    expect(label?.getAttribute('aria-label')).toBe('LABEL');

    expect(label?.textContent).toContain('SENDER');
    expect(label?.textContent).toContain('Noor Gallery');
    expect(label?.textContent).toContain('RECIPIENT');
    expect(label?.textContent).toContain('Reza Karimi');
    expect(label?.textContent).toContain('09121234567');
    expect(label?.textContent).toContain('1234567890');
    expect(label?.textContent).toContain('SHIPPING METHOD');
    expect(label?.textContent).toContain('Post');
    expect(label?.textContent).toContain('TRACKING');
    expect(label?.textContent).toContain('TRK-99-88-77');
    expect(label?.textContent).toContain('ITEM COUNT');

    // The label is not an invoice: no item table, no totals.
    expect(doc.querySelector('.items')).toBeNull();
    expect(doc.querySelector('.totals')).toBeNull();
  });

  it('emits both document sets for «Both», one pair per order', () => {
    const single = parseDocument(buildPrintDocument(buildInput({ docType: 'both' }), palette));
    // `.doc` is the shared frame class, so both the invoice and the label carry it.
    expect(single.querySelectorAll('section.doc')).toHaveLength(2);
    expect(single.querySelectorAll('section.doc-label')).toHaveLength(1);

    const batch = parseDocument(
      buildPrintDocument(buildInput({ docType: 'both', orders: [printOrder, secondPrintOrder] }), palette),
    );
    expect(batch.querySelectorAll('section.doc')).toHaveLength(4);
    expect(batch.querySelectorAll('section.doc-label')).toHaveLength(2);
    expect(batch.body.textContent).toContain('#1042');
    expect(batch.body.textContent).toContain('#1043');
  });

  it('declares a thermal roll for 80 mm paper and an A4 sheet otherwise', () => {
    const thermal = buildPrintDocument(buildInput({ docType: 'label', paper: 'thermal' }), palette);
    expect(thermal).toContain('@page{size:80mm auto;margin:3mm}');
    expect(thermal).not.toContain('@page{size:A4');

    const a4 = buildPrintDocument(buildInput({ paper: 'a4' }), palette);
    expect(a4).toContain('@page{size:A4;margin:10mm}');
    expect(a4).not.toContain('size:80mm auto');

    // The palette is injected as custom properties, never as a class name.
    expect(a4).toContain('--paper:#FFFFFF');
    expect(a4).toContain('--ink:#01161E');
  });

  it('isolates every LTR run — order number, phones, postal and tracking — inside bdi[dir=ltr]', () => {
    const doc = parseDocument(
      buildPrintDocument(buildInput({ docType: 'both', orders: [printOrder, secondPrintOrder] }), palette),
    );

    const ltrValues = Array.from(doc.querySelectorAll('bdi[dir="ltr"]')).map(
      (node) => node.textContent ?? '',
    );
    for (const value of ['#1042', '#1043', '09121234567', '1234567890', 'TRK-99-88-77', 'WELCOME10']) {
      expect(ltrValues).toContain(value);
    }

    // Nothing of the sort leaks outside an isolation run.
    const clone = doc.cloneNode(true) as Document;
    for (const node of Array.from(clone.querySelectorAll('bdi[dir="ltr"]'))) {
      node.remove();
    }
    const outside = clone.body.textContent ?? '';
    for (const value of ['#1042', '09121234567', '1234567890', 'TRK-99-88-77', 'WELCOME10']) {
      expect(outside).not.toContain(value);
    }
  });

  it('escapes merchant text instead of letting it become markup', () => {
    const hostile = {
      ...printOrder,
      items: [{ productTitle: '<b>bold</b>', quantity: 1, unitPrice: 1, lineTotal: 1 }],
      customerNote: '<script>alert(1)</script>',
    };
    const html = buildPrintDocument(buildInput({ orders: [hostile] }), palette);
    const doc = parseDocument(html);

    expect(doc.querySelector('b')).toBeNull();
    expect(doc.querySelector('script')).toBeNull();
    expect(doc.body.textContent).toContain('<b>bold</b>');
    expect(escapeHtml('<b>bold</b>')).toBe('&lt;b&gt;bold&lt;/b&gt;');
  });
});

describe('print client', () => {
  it('downloads through a blob object URL and revokes it afterwards', async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:noor-print-1');
    const revokeObjectURL = vi.fn<(url: string) => void>();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    expect(downloadPrintFile('<html>invoice</html>', 'invoice-print-2026-12-10-en.html')).toBe(true);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob | undefined;
    expect(blob?.type).toBe('text/html;charset=utf-8');
    const text = blob ? await readBlobText(blob) : '';
    expect(text).toBe('<html>invoice</html>');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(downloadPrintFileName()).toBe('invoice-print-2026-12-10-en.html');

    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:noor-print-1'), {
      timeout: 3000,
    });

    clickSpy.mockRestore();
  });
});

function downloadPrintFileName(): string {
  return printFileName('invoice', 'en', new Date('2026-12-10T00:00:00Z'));
}

/** jsdom's Blob has no `text()`; FileReader is the portable way to read it here. */
function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/** Opens the print dialog at a fixed selection and waits for its live preview to settle. */
async function openPrintDialog(orderIds: string[]) {
  const user = userEvent.setup();
  render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <OrderPrintDialog
          open
          tenantKey="noor-gallery"
          orderIds={orderIds}
          shopCurrency="IRT"
          onClose={() => {}}
        />
      </MemoryRouter>
    </AppProviders>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Print preview' });
  await within(dialog).findByTitle('Print preview');
  return { user, dialog };
}

describe('print dialog', () => {
  it('asks /print-data for exactly the ids it was opened with and renders the live preview', async () => {
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <OrderPrintDialog
            open
            tenantKey="noor-gallery"
            orderIds={[FIRST_ID, SECOND_ID]}
            shopCurrency="IRT"
            onClose={() => {}}
          />
        </MemoryRouter>
      </AppProviders>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Print preview' });
    await within(dialog).findByTitle('Print preview');

    await waitFor(() => expect(harness.posts).toHaveLength(1));
    expect(harness.posts[0]).toEqual({
      path: '/api/v1/merchant/orders/print-data',
      body: { orderIds: [FIRST_ID, SECOND_ID] },
      query: {},
    });

    const preview = parseDocument(previewHtml(dialog));
    expect(preview.body.textContent).toContain('Noor Gallery');
    // Default document set is the invoice, one per requested order.
    expect(preview.querySelectorAll('section.doc')).toHaveLength(2);
    expect(preview.querySelectorAll('section.doc-label')).toHaveLength(0);
    expect(preview.querySelector('.doc-head')).not.toBeNull();
  });

  it('switches the document set and hands the same HTML to the print frame', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <OrderPrintDialog
            open
            tenantKey="noor-gallery"
            orderIds={[FIRST_ID]}
            shopCurrency="IRT"
            onClose={() => {}}
          />
        </MemoryRouter>
      </AppProviders>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Print preview' });
    await within(dialog).findByTitle('Print preview');

    await user.click(within(dialog).getByRole('radio', { name: 'Both' }));
    await waitFor(() => {
      const preview = parseDocument(previewHtml(dialog));
      expect(preview.querySelectorAll('section.doc-label')).toHaveLength(1);
      expect(preview.querySelector('.doc-head')).not.toBeNull();
    });

    await user.click(within(dialog).getByRole('radio', { name: 'Shipping label' }));
    await waitFor(() => {
      const preview = parseDocument(previewHtml(dialog));
      expect(preview.querySelector('.doc-head')).toBeNull();
      expect(preview.querySelector('.doc-label')).not.toBeNull();
    });

    await user.click(within(dialog).getByRole('radio', { name: 'Sales invoice' }));
    await waitFor(() =>
      expect(parseDocument(previewHtml(dialog)).querySelector('.doc-head')).not.toBeNull(),
    );

    await user.click(within(dialog).getByRole('button', { name: 'Print' }));

    await waitFor(() => expect(harness.printHtml).toHaveBeenCalledTimes(1));
    const call = harness.printHtml.mock.calls[0];
    const html = call ? call[0] : '';
    expect(parseDocument(html).querySelector('.doc-head')).not.toBeNull();
    expect(html).toContain('Noor Gallery');
  });

  it('surfaces orders.print.printFailed when the print frame refuses to open', async () => {
    harness.printHtml = vi.fn<(html: string) => Promise<boolean>>(async () => false);
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <OrderPrintDialog
            open
            tenantKey="noor-gallery"
            orderIds={[FIRST_ID]}
            shopCurrency="IRT"
            onClose={() => {}}
          />
        </MemoryRouter>
      </AppProviders>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Print preview' });
    await within(dialog).findByTitle('Print preview');
    await user.click(within(dialog).getByRole('button', { name: 'Print' }));

    expect(
      await within(dialog).findByText(
        'The print dialog could not open; download the PDF or HTML file instead.',
      ),
    ).toBeInTheDocument();
  });
});

/**
 * F1-6 — the download no longer fabricates a Blob locally: one POST to
 * `/print-document` per tap returns a signed URL, which is then saved through the best
 * surface available (Bot API 8.0 downloader → in-app browser → plain anchor).
 */
describe('print download (F1-6)', () => {
  it('POSTs print-document exactly once with the exact body and saves the signed URL', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user, dialog } = await openPrintDialog([FIRST_ID, SECOND_ID]);

    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(dialog).findByText('Download started');

    const calls = harness.posts.filter(
      (post) => post.path === '/api/v1/merchant/orders/print-document',
    );
    expect(calls).toHaveLength(1);
    // v0.4.1 — `format` rides the query string; the body is the pre-wave body verbatim.
    expect(calls[0]?.query).toEqual({ format: 'pdf' });
    expect(calls[0]?.body).toEqual({
      orderIds: [FIRST_ID, SECOND_ID],
      docType: 'invoice',
      paperSize: 'a4',
      lang: 'en',
    });
    // A browser has no Telegram downloader: the anchor saves the signed URL itself.
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(harness.openTelegramLink).not.toHaveBeenCalled();
    expect(harness.bridge).not.toHaveBeenCalled();

    clickSpy.mockRestore();
  });

  it('honours the chosen document set and paper size in the request body', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user, dialog } = await openPrintDialog([FIRST_ID]);

    await user.click(within(dialog).getByRole('radio', { name: 'Shipping label' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Thermal (80 mm)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await waitFor(() => {
      const call = harness.posts.find(
        (post) => post.path === '/api/v1/merchant/orders/print-document',
      );
      expect(call?.body).toMatchObject({ docType: 'label', paperSize: 'thermal' });
    });

    clickSpy.mockRestore();
  });

  it('lets the Telegram downloader save the file when the client supports it', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    harness.inTelegram = true;
    harness.bridge = vi.fn(
      (_url: string, _fileName: string, onResult?: (ok: boolean) => void) => {
        onResult?.(true);
        return true;
      },
    );

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(dialog).findByText('Download started');
    expect(harness.bridge).toHaveBeenCalledWith(
      'https://files.test/print/invoice-1.pdf',
      'invoice-1.pdf',
      expect.any(Function),
    );
    // The bridge is the whole path: no anchor, no in-app browser.
    expect(clickSpy).not.toHaveBeenCalled();
    expect(harness.openTelegramLink).not.toHaveBeenCalled();

    clickSpy.mockRestore();
  });

  it('falls back to the in-app browser on a client without the downloader', async () => {
    harness.inTelegram = true;
    harness.bridge = vi.fn(() => false);

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(dialog).findByText('Download started');
    expect(harness.openTelegramLink).toHaveBeenCalledWith('https://files.test/print/invoice-1.pdf');
  });

  it('reports a cancelled download and offers the manual link', async () => {
    harness.inTelegram = true;
    harness.bridge = vi.fn(
      (_url: string, _fileName: string, onResult?: (ok: boolean) => void) => {
        onResult?.(false);
        return true;
      },
    );

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(dialog).findByText('Download cancelled');
    const fallback = within(dialog).getByRole('link', {
      name: 'If the download did not start, open the file here',
    });
    expect(fallback).toHaveAttribute('href', 'https://files.test/print/invoice-1.pdf');
    expect(fallback).toHaveAttribute('download', 'invoice-1.pdf');
  });

  it('reports an expired link as expired instead of a generic failure', async () => {
    harness.printDocument = { status: 410, data: null, code: '' };

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(dialog).findByText('This file has expired. Build it again.');
  });

  it('reports a failed request and keeps the inline preview untouched', async () => {
    harness.printDocument = { status: 500, data: null, code: '' };

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await within(
      dialog,
    ).findByText('The print file could not be prepared. Please try again.');
    expect(parseDocument(previewHtml(dialog)).querySelector('.doc-head')).not.toBeNull();
  });

  /**
   * v0.4.1 §3 — the two explicit downloads. Only the query string may differ between
   * them: the body (ids, document set, paper, language) is shared with the print action.
   */
  it('sends format=html for the HTML download and keeps the body identical', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    harness.printDocument = {
      status: 200,
      data: {
        downloadUrl: 'https://files.test/print/invoice-1.html',
        fileName: 'invoice-1.html',
      },
      code: '',
    };

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download HTML' }));

    await within(dialog).findByText('Download started');
    const calls = harness.posts.filter(
      (post) => post.path === '/api/v1/merchant/orders/print-document',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toEqual({ format: 'html' });
    expect(calls[0]?.body).toEqual({
      orderIds: [FIRST_ID],
      docType: 'invoice',
      paperSize: 'a4',
      lang: 'en',
    });

    clickSpy.mockRestore();
  });

  it('offers print, PDF and HTML as three wrapping, ≥44 px touch targets', async () => {
    const { dialog } = await openPrintDialog([FIRST_ID]);
    const print = within(dialog).getByRole('button', { name: 'Print' });
    const pdf = within(dialog).getByRole('button', { name: 'Download PDF' });
    const htmlButton = within(dialog).getByRole('button', { name: 'Download HTML' });

    expect(pdf).toBeEnabled();
    expect(htmlButton).toBeEnabled();
    // jsdom does no layout: `min-h-11 min-w-11` (44 px) + `basis-36` inside a
    // `flex-wrap` row is the static guarantee; the pixel proof is the 375 px audit.
    for (const button of [print, pdf, htmlButton]) {
      expect(button.className).toContain('min-h-11');
      expect(button.className).toContain('min-w-11');
      expect(button.className).toContain('basis-36');
    }
    expect(pdf.parentElement?.className).toContain('flex-wrap');
  });

  it('keeps the two downloads independent: one preparing, the other still usable', async () => {
    let release = (): void => {};
    harness.printGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    const pdf = within(dialog).getByRole('button', { name: 'Download PDF' });
    const htmlButton = within(dialog).getByRole('button', { name: 'Download HTML' });

    await user.click(pdf);

    await waitFor(() => expect(pdf).toHaveAttribute('aria-busy', 'true'));
    expect(pdf).toBeDisabled();
    // The other download is untouched: independent busy state, not a shared flag.
    expect(htmlButton).toBeEnabled();
    expect(htmlButton).not.toHaveAttribute('aria-busy', 'true');
    // The "preparing" sentence belongs to the PDF's own status region only.
    expect(within(dialog).getByRole('status', { name: 'Download PDF' })).toHaveTextContent(
      'Preparing the file…',
    );
    expect(within(dialog).queryByRole('status', { name: 'Download HTML' })).toBeNull();
    // One request, and it is the PDF one.
    expect(harness.posts.filter((post) => post.path.endsWith('print-document'))).toHaveLength(1);

    harness.printGate = null;
    release();

    await within(dialog).findByText('Download started');
    expect(pdf).toBeEnabled();
    expect(pdf).not.toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    [
      'print_pdf_unavailable',
      'The PDF could not be created right now. Download the HTML file instead.',
    ],
    ['print_document_invalid_format', 'Choose a valid file format: PDF or HTML.'],
  ])('renders the %s 422 copy on the button that failed', async (code, copy) => {
    harness.printDocument = { status: 422, data: null, code };

    const { user, dialog } = await openPrintDialog([FIRST_ID]);
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    expect((
      await within(dialog).findByRole('status', { name: 'Download PDF' })
    )).toHaveTextContent(copy);
    // A failed PDF never disables or speaks for the HTML download.
    expect(within(dialog).getByRole('button', { name: 'Download HTML' })).toBeEnabled();
    expect(within(dialog).queryByRole('status', { name: 'Download HTML' })).toBeNull();
  });
});

describe('merchant orders page — print wiring', () => {
  it('prints the bulk selection with exactly the selected ids', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter initialEntries={['/merchant/orders']}>
          <MerchantOrdersPage />
        </MemoryRouter>
      </AppProviders>,
    );

    await screen.findByText('#1042');
    await screen.findByText('#1043');
    await user.click(screen.getByRole('button', { name: 'Select multiple' }));
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));

    await user.click(screen.getByRole('checkbox', { name: 'Select order #1043' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select order #1042' }));
    await user.click(await screen.findByRole('button', { name: 'Print in bulk' }));

    await screen.findByRole('dialog', { name: 'Print preview' });
    await waitFor(() => expect(harness.posts).toHaveLength(1));
    expect(harness.posts[0]?.body).toEqual({ orderIds: [SECOND_ID, FIRST_ID] });
  });
});

/**
 * v0.4.0 QA sweep §5.3 — the totals block speaks the merchant's language, the document
 * declares its own type, phones are shaped for `fa`, and the on-screen sheet no longer
 * clips a 375 px phone (the physical print geometry is untouched).
 */
describe('print document — shipping copy, title and narrow screens (§5.3)', () => {
  const faLabels: PrintLabels = {
    ...labels,
    invoice: 'فاکتور فروش',
    label: 'برچسب پستی',
    subtotal: 'جمع جزء',
    subtotalGoods: 'جمع کالاها',
    shipping: 'هزینهٔ ارسال',
    free: 'رایگان',
  };

  function body(input: PrintDocumentInput): string {
    return parseDocument(buildPrintDocument(input, palette)).body.textContent ?? '';
  }

  it('renames the subtotal row only for a bundle that opts in (default stays «جمع جزء»)', () => {
    // Existing callers/tests keep today's string: no `subtotalGoods` ⇒ no change.
    expect(body(buildInput({ language: 'fa', labels: faLabels }))).toContain('جمع کالاها');
    expect(body(buildInput({ language: 'fa', labels: { ...faLabels, subtotalGoods: undefined } }))).toContain(
      'جمع جزء',
    );
  });

  it('says «رایگان» for a free shipment only when the bundle opts in', () => {
    const freeOrder: PrintOrder = { ...printOrder, shippingAmount: 0, totalAmount: 480_000 };
    const html = buildPrintDocument(
      buildInput({ language: 'fa', labels: faLabels, orders: [freeOrder] }),
      palette,
    );
    expect(parseDocument(html).body.textContent).toContain('رایگان');

    // Without the label the row keeps the numeric money string, i.e. today's output.
    const legacy = buildPrintDocument(
      buildInput({
        language: 'fa',
        labels: { ...faLabels, free: undefined },
        orders: [freeOrder],
      }),
      palette,
    );
    expect(parseDocument(legacy).body.textContent).not.toContain('رایگان');
    // …and a paid shipment never claims to be free, even with the label set.
    expect(body(buildInput({ language: 'fa', labels: faLabels }))).not.toContain('رایگان');
  });

  it('declares its own document type in the title', () => {
    const invoice = parseDocument(buildPrintDocument(buildInput({ labels: faLabels }), palette));
    const labelDoc = parseDocument(
      buildPrintDocument(buildInput({ labels: faLabels, docType: 'label' }), palette),
    );
    expect(invoice.title).toBe('فاکتور فروش');
    expect(labelDoc.title).toBe('برچسب پستی');
  });

  it('shapes the buyer phone with Persian digits on the label, and keeps it LTR', () => {
    const html = buildPrintDocument(
      buildInput({ labels: faLabels, language: 'fa', docType: 'label' }),
      palette,
    );
    const doc = parseDocument(html);
    expect(doc.body.textContent).toContain('۰۹۱۲۱۲۳۴۵۶۷');
    // The digits are shaped, the run still renders LTR (no mirrored numbers).
    const run = Array.from(doc.querySelectorAll('bdi, span, div')).find((el) =>
      (el.textContent ?? '').includes('۰۹۱۲۱۲۳۴۵۶۷'),
    );
    expect(run?.closest('[dir="ltr"]') ?? doc.querySelector('[dir="ltr"]')).not.toBeNull();
  });

  it('keeps a fixed print geometry but lets the on-screen sheet wrap at 375 px', () => {
    const thermal = buildPrintDocument(buildInput({ paper: 'thermal', docType: 'label' }), palette);
    const a4 = buildPrintDocument(buildInput({ paper: 'a4' }), palette);

    // Print geometry is unchanged: the physical page stays 74 mm / A4.
    expect(thermal).toContain('74mm');
    expect(a4).toContain('@page');

    // The screen-only block exists on both surfaces and is what prevents the clipped
    // document a 375 px viewport used to show.
    expect(thermal).toContain('@media screen');
    expect(a4).toContain('@media screen');
    expect(thermal).toMatch(/@media screen\s*\{\s*body\s*\{[^}]*max-width:\s*74mm/);
    expect(thermal).toMatch(/@media screen\s*\{\s*body\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(a4).toMatch(/@media screen\s*\{\s*body\s*\{[^}]*max-width:\s*none/);
  });
});

/**
 * v0.4.1 §3 — the saved file keeps the extension the server rendered (`invoice-1009.pdf`)
 * and falls back to the requested format only when the name carries none, so a stripped
 * or proxied name can never produce an extension-less file.
 */
describe('print file extension (v0.4.1)', () => {
  it('trusts the extension the server wrote into the file name', () => {
    expect(printFileExtension('invoice-1009.pdf', 'html')).toBe('pdf');
    expect(printFileExtension('label-1009.html', 'pdf')).toBe('html');
    expect(printFileExtension('invoice-label-1009-plus3.htm', 'pdf')).toBe('html');
    expect(printFileExtension('INVOICE-1009.PDF', 'html')).toBe('pdf');
  });

  it('falls back to the requested format when the name carries no known extension', () => {
    expect(printFileExtension('invoice-1009', 'pdf')).toBe('pdf');
    expect(printFileExtension('invoice-1009', 'html')).toBe('html');
    expect(printFileExtension('', 'html')).toBe('html');
    // A dot inside the name is not an extension.
    expect(printFileExtension('print.1009', 'html')).toBe('html');
  });

  it('saves a name that is already correct, and repairs the ones that are not', () => {
    expect(savedPrintFileName('invoice-1009.pdf', 'pdf')).toBe('invoice-1009.pdf');
    expect(savedPrintFileName('label-1009.html', 'pdf')).toBe('label-1009.html');
    expect(savedPrintFileName('invoice-1009', 'pdf')).toBe('invoice-1009.pdf');
    expect(savedPrintFileName('label-1009?token=abc', 'html')).toBe('label-1009.html');
    expect(savedPrintFileName('', 'pdf')).toBe('print-file.pdf');
  });
});
