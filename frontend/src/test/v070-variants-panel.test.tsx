import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MerchantProductVariantsPanel } from '@/features/merchant/MerchantProductVariantsPanel';
import { apiClient } from '@/shared/api/client';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.7.0 §3.3 — the merchant variant editor.
 *
 * The panel is one lazy chunk hosted by the products page. These tests pin the three
 * behaviours that are easy to break silently: the list renders server order, a stock
 * adjustment is posted as `{delta, reason}` to the *variant* endpoint (never the
 * product-level one, which answers `variant_stock_managed`), and the 100-variant
 * ceiling stops the UI before the round trip.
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
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);

interface PanelImage {
  id: string;
  productId: string;
  storagePath: string;
  url: string;
  altText: string | null;
  sortOrder: number;
  isPrimary: boolean;
}

const sampleImage: PanelImage = {
  id: 'img-1',
  productId: 'p-1',
  storagePath: 'v1.jpg',
  url: 'https://cdn.example/v1.jpg',
  altText: 'نمای جلو',
  sortOrder: 0,
  isPrimary: true,
};

function makeVariant(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `v-${index}`,
    productId: 'p-1',
    label: `قرمز / S ${index}`,
    sku: null,
    price: 100000 * index,
    compareAtPrice: null,
    discountBasePrice: null,
    costPrice: null,
    stock: 3 * index,
    isActive: true,
    sortOrder: index,
    imageId: null,
    imageUrl: null,
    options: [
      {
        id: `o-${index}`,
        name: 'رنگ',
        value: 'قرمز',
        attributeCode: null,
        optionValueCode: null,
        unitCode: null,
        sortOrder: null,
      },
    ],
    backInStockWaiterCount: 0,
    lowStockAlertState: null,
    ...overrides,
  };
}

function renderPanel(
  variants: ReturnType<typeof makeVariant>[],
  imagesByProduct: Record<string, PanelImage[]> = {},
) {
  getMock.mockImplementation(async (path: string, init?: unknown) => {
    if (path === '/api/v1/merchant/products/{id}/variants') {
      return { data: variants, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/products/{productId}/images') {
      const params = (init as { params?: { path?: { productId?: string } } } | undefined)?.params;
      const productId = params?.path?.productId ?? '';
      // An empty list is the honest default for a product with no uploaded images.
      return { data: imagesByProduct[productId] ?? [], response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MerchantProductVariantsPanel
        tenantKey="tenant-1"
        currency="IRT"
        productId="p-1"
        open
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  patchMock.mockReset();
  postMock.mockImplementation(async () => ({ data: { stock: 8 }, response: new Response() }) as never);
  patchMock.mockImplementation(async () => ({ data: makeVariant(1), response: new Response() }) as never);
});

describe('MerchantProductVariantsPanel (v0.7.0 §3.3)', () => {
  it('renders one row per variant', async () => {
    renderPanel([makeVariant(1), makeVariant(2)]);

    expect(
      await screen.findAllByRole('button', { name: 'تنظیم موجودی تنوع' }),
    ).toHaveLength(2);
  });

  it('renders the effective price only when a variant price is null', async () => {
    setAppLanguage('en', { explicit: true });
    renderPanel([
      makeVariant(1, { price: null, effectivePrice: 765432 }),
      makeVariant(2, { price: 123456, effectivePrice: 987654 }),
    ]);

    expect(await screen.findByText(/765,432 Toman/)).toBeInTheDocument();
    expect(screen.getByText(/123,456 Toman/)).toBeInTheDocument();
  });

  it('posts a stock adjustment as {delta, reason} to the variant endpoint', async () => {
    renderPanel([makeVariant(1)]);

    const adjustButtons = await screen.findAllByRole('button', { name: 'تنظیم موجودی تنوع' });
    const row = adjustButtons[0]!.closest('li');
    expect(row).not.toBeNull();
    const scope = within(row as HTMLElement);

    await userEvent.click(scope.getByRole('button', { name: 'تنظیم موجودی تنوع' }));

    const delta = scope.getByLabelText('مقدار تغییر');
    await userEvent.type(delta, '5');
    await userEvent.type(scope.getByLabelText('دلیل تغییر'), 'شمارش انبار');
    await userEvent.click(scope.getByRole('button', { name: 'اعمال' }));

    expect(postMock).toHaveBeenCalledWith(
      '/api/v1/merchant/products/{id}/variants/{variantId}/stock-adjust',
      {
        params: { path: { id: 'p-1', variantId: 'v-1' } },
        body: { delta: 5, reason: 'شمارش انبار' },
      },
    );
  });

  it('reveals the create form on a product that has no variants yet', async () => {
    renderPanel([]);

    expect(await screen.findByText('هنوز تنوعی برای این محصول ساخته نشده است.')).toBeInTheDocument();
    const addButtons = await screen.findAllByRole('button', { name: 'افزودن تنوع' });
    await userEvent.click(addButtons[0]!);

    // The label field only exists once the create editor is open — with zero variants there
    // is no row to edit, so the "Add variant" action is the only way in.
    expect(await screen.findByLabelText('برچسب تنوع')).toBeInTheDocument();
  });

  it('stops at the 100-variant ceiling instead of offering another row', async () => {
    renderPanel(Array.from({ length: 100 }, (_, index) => makeVariant(index + 1)));

    expect(await screen.findByText(/سقف ۱۰۰ تنوع/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'افزودن تنوع' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ذخیرهٔ تنوع' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('برچسب تنوع')).not.toBeInTheDocument();
  });

  it('picks one of the product images for the variant', async () => {
    renderPanel([makeVariant(1)], { 'p-1': [sampleImage] });

    await userEvent.click(await screen.findByRole('button', { name: 'ویرایش تنوع' }));
    await userEvent.click(await screen.findByRole('radio', { name: /نمای جلو/ }));
    await userEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ تنوع' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(patchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        params: { path: { id: 'p-1', variantId: 'v-1' } },
        body: expect.objectContaining({ imageId: 'img-1', clearImage: false }),
      }),
    );
  });

  it('clears the variant image with the explicit no-image choice', async () => {
    renderPanel(
      [makeVariant(1, { imageId: 'img-1', imageUrl: sampleImage.url })],
      { 'p-1': [sampleImage] },
    );

    await userEvent.click(await screen.findByRole('button', { name: 'ویرایش تنوع' }));
    await userEvent.click(await screen.findByRole('radio', { name: /بدون تصویر/ }));
    await userEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ تنوع' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(patchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({ imageId: null, clearImage: true }),
      }),
    );
  });

  it('names the currency unit and renders Persian digits in the fa form (v0.8.1 §D7)', async () => {
    const unlabelledImage = { ...sampleImage, id: 'img-2', altText: null, url: 'https://cdn.example/v2.jpg' };
    renderPanel([makeVariant(1), makeVariant(2)], { 'p-1': [unlabelledImage] });

    // The counter is «۲ از ۱۰۰», not the raw JS numbers `2` / `100`.
    expect(await screen.findByText('۲ از ۱۰۰')).toBeInTheDocument();
    // Row metadata localizes the stock figure as well (variant 1 has stock 3).
    expect(screen.getByText(/موجودی: ۳/)).toBeInTheDocument();

    const editButtons = await screen.findAllByRole('button', { name: 'ویرایش تنوع' });
    await userEvent.click(editButtons[0]!);

    // The price label names the unit («تومان»), never the wire code `IRT`.
    expect(await screen.findByLabelText('قیمت (تومان)')).toBeInTheDocument();
    expect(screen.queryByText(/IRT/)).toBeNull();
    expect(screen.queryByLabelText(/IRT/)).toBeNull();
    // An image without alt text is numbered with Persian digits.
    expect(screen.getByRole('radio', { name: 'تصویر تنوع ۱' })).toBeInTheDocument();
    // The option ceiling keeps its digit localized too.
    expect(screen.getByText('حداکثر ۵ گزینه برای هر تنوع')).toBeInTheDocument();
  });

  it('renders the unit and digits in Latin form for an English shop', async () => {
    setAppLanguage('en', { explicit: true });
    renderPanel([makeVariant(1)], {
      'p-1': [{ ...sampleImage, id: 'img-2', altText: null, url: 'https://cdn.example/v2.jpg' }],
    });

    expect(await screen.findByText('1 of 100')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit variant' }));
    expect(await screen.findByLabelText('Price (Toman)')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Variant image 1' })).toBeInTheDocument();
  });
});
