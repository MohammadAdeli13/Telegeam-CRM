import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storageKeys } from './helpers/storage-keys';

/**
 * UX-02 page behaviour (ADR-0004 §3.5, rules S-5…S-8).
 *
 * The generator contract itself is covered by `category-slug.test.ts`; this suite
 * covers the merchant dialog: no slug field, no slug display, generated slug on
 * create, stored slug on edit, the S-6 exhaustion copy, and the collapsed
 * «تنظیمات پیشرفته» disclosure (ADR §3.8).
 */
const { mockRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const TENANT_ID = '00000000-0000-0000-0000-000000000002';
const CATEGORY_ID = '00000000-0000-0000-0000-000000000010';
const SLUG_PATTERN = /^cat-[a-z0-9]{6}$/;

const category = {
  id: CATEGORY_ID,
  name: 'لیوان',
  nameEn: 'Mugs',
  slug: 'cat-abc123',
  sortOrder: 0,
  isActive: true,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
};

const product = {
  id: '00000000-0000-0000-0000-000000000020',
  categoryId: CATEGORY_ID,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  stock: 7,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
};

const haptic = {
  notificationOccurred: vi.fn(),
  impactOccurred: vi.fn(),
  selectionChanged: vi.fn(),
};

function seedMerchantSession() {
  setSession({
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: [
      {
        id: TENANT_ID,
        slug: 'noor-gallery',
        name: 'Noor Gallery',
        role: 'MerchantOwner',
        defaultLanguage: 'fa',
        currency: 'IRT',
        logoUrl: null,
        defaultProductImageUrl: null,
        miniAppUrl: null,
        permissions: [],
        accessExpiresAtUtc: null,
        isExpired: false,
      },
    ],
    activeTenant: {
      id: TENANT_ID,
      slug: 'noor-gallery',
      name: 'Noor Gallery',
      role: 'MerchantOwner',
      defaultLanguage: 'fa',
      currency: 'IRT',
      logoUrl: null,
      defaultProductImageUrl: null,
      miniAppUrl: null,
      permissions: [],
        accessExpiresAtUtc: null,
        isExpired: false,
    },
  });
}

function renderProducts() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantProductsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

async function openCategoriesTab(user: ReturnType<typeof userEvent.setup>) {
  // The tab label carries the category count: "Categories (1)".
  await user.click(await screen.findByRole('button', { name: /^Categories/ }));
}

async function openImagesPanel(user: ReturnType<typeof userEvent.setup>) {
  // Images are managed directly from the product row.
  await user.click(await screen.findByRole('button', { name: 'Images' }));
}

function capturedBody(call: unknown): Record<string, unknown> {
  const [, options] = call as [string, { body?: Record<string, unknown> }];
  return options?.body ?? {};
}

describe('category dialog without a visible slug (UX-02)', () => {
  beforeEach(() => {
    setAppLanguage('en', { explicit: false });
    mockRoutes['/api/v1/merchant/categories'] = {
      items: [category],
      page: 1,
      pageSize: 100,
      total: 1,
    };
    mockRoutes['/api/v1/merchant/products'] = {
      items: [product],
      page: 1,
      pageSize: 20,
      total: 1,
    };
    window.Telegram = { WebApp: { initData: 'query_id=AAH&hash=deadbeef', HapticFeedback: haptic } };
    seedMerchantSession();
    postMock.mockReset();
    patchMock.mockReset();
    haptic.notificationOccurred.mockReset();
    postMock.mockResolvedValue({ data: category, response: new Response() } as never);
    patchMock.mockResolvedValue({ data: category, response: new Response() } as never);
  });

  afterEach(() => {
    delete window.Telegram;
    clearSession();
  });

  it('creates with a generated slug and never renders it', async () => {
    const user = userEvent.setup();
    renderProducts();
    await openCategoriesTab(user);

    await user.click(screen.getByRole('button', { name: 'New category' }));
    expect(screen.getByRole('dialog', { name: 'New category' })).toBeInTheDocument();

    // The slug field (and its copy) is gone from the form entirely.
    expect(screen.queryByLabelText(/URL path/i)).toBeNull();
    expect(screen.queryByLabelText(/Category URL path/i)).toBeNull();

    await user.type(screen.getByLabelText('Name (Persian)'), 'نوشیدنی');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    const body = capturedBody(postMock.mock.calls[0]);
    const slug = String(body.slug ?? '');
    expect(slug).toMatch(SLUG_PATTERN);
    expect(body).toMatchObject({ name: 'نوشیدنی', nameEn: null, sortOrder: 0, isActive: true });

    expect(haptic.notificationOccurred).toHaveBeenCalledWith('success');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.textContent ?? '').not.toContain(slug);
  });

  it('keeps the dialog open with the S-6 copy after three slug_taken answers', async () => {
    setAppLanguage('fa', { explicit: false });
    const user = userEvent.setup();
    postMock.mockReset();
    postMock.mockResolvedValue({
      error: { code: 'slug_taken', status: 409 },
      response: new Response(),
    } as never);

    renderProducts();
    await user.click(await screen.findByRole('button', { name: /^دسته‌بندی‌ها/ }));
    await user.click(screen.getByRole('button', { name: 'دسته جدید' }));

    await user.type(screen.getByLabelText('نام فارسی'), 'نوشیدنی');
    await user.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(3));

    expect(
      await screen.findByText(
        'ساخت دسته‌بندی انجام نشد. یک بار دیگر تلاش کنید یا نام دسته را کمی تغییر دهید.',
      ),
    ).toBeInTheDocument();
    expect(haptic.notificationOccurred).toHaveBeenCalledWith('error');
    expect(screen.getByRole('dialog', { name: 'دسته جدید' })).toBeInTheDocument();

    const slugs = postMock.mock.calls.map((call) => String(capturedBody(call).slug ?? ''));
    expect(new Set(slugs).size).toBe(3);
    for (const slug of slugs) {
      expect(slug).toMatch(SLUG_PATTERN);
    }
  });

  it('resends the stored slug unchanged on edit and never displays it', async () => {
    const user = userEvent.setup();
    renderProducts();
    await openCategoriesTab(user);

    const categoryCard = (await screen.findByRole('button', { name: 'Products in لیوان' })).closest('li') as HTMLElement;
    expect(within(categoryCard).getByRole('button', { name: 'Products in لیوان' })).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toContain(category.slug);

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('dialog', { name: 'Edit category' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/URL path/i)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = capturedBody(patchMock.mock.calls[0]);
    expect(body).toMatchObject({
      name: category.name,
      nameEn: category.nameEn,
      slug: category.slug,
      isActive: true,
    });
    expect(body.slug).toBe(category.slug);
    expect(postMock).not.toHaveBeenCalled();
    expect(document.body.textContent ?? '').not.toContain(category.slug);
  });

  it('collapses name (en) and sort order into «تنظیمات پیشرفته» and submits them', async () => {
    setAppLanguage('fa', { explicit: false });
    const user = userEvent.setup();
    renderProducts();
    await user.click(await screen.findByRole('button', { name: /^دسته‌بندی‌ها/ }));
    await user.click(screen.getByRole('button', { name: 'دسته جدید' }));

    const toggle = screen.getByRole('button', { name: 'تنظیمات پیشرفته' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    const regionId = toggle.getAttribute('aria-controls');
    expect(regionId).toBeTruthy();
    const region = document.getElementById(regionId ?? '');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'region');

    // Hidden, not unmounted: the values still belong to the form.
    expect(screen.getByLabelText('نام انگلیسی (اختیاری)')).not.toBeVisible();
    expect(screen.getByLabelText('ترتیب نمایش')).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('نام انگلیسی (اختیاری)')).toBeVisible();

    await user.type(screen.getByLabelText('نام فارسی'), 'نوشیدنی');
    await user.type(screen.getByLabelText('نام انگلیسی (اختیاری)'), 'Drinks');
    const orderInput = screen.getByLabelText('ترتیب نمایش');
    expect(orderInput).toHaveAttribute('inputmode', 'numeric');
    expect(orderInput).toHaveAttribute('autocomplete', 'off');
    await user.clear(orderInput);
    await user.type(orderInput, '4');
    await user.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(capturedBody(postMock.mock.calls[0])).toMatchObject({
      name: 'نوشیدنی',
      nameEn: 'Drinks',
      sortOrder: 4,
      isActive: true,
    });

    // The disclosure is local UI state: nothing about it is persisted. L-4 now
    // legitimately keeps the theme choice in `localStorage`, so the only keys
    // allowed here are that theme pair — never the panel or the form values.
    expect(
      storageKeys(window.localStorage).filter((key) => !key.startsWith('telegram-crm:theme')),
    ).toEqual([]);
  });
});

/**
 * C5-6/C5-7 — the product surfaces rebuilt on one form sheet.
 *
 * `#product-name` is a contract id (the create/edit audit fixtures depend on it),
 * the create body carries `stock` while the edit body must not (`UpdateProductRequest`
 * has no stock field), and the stock/images sheets keep their original payloads.
 */
describe('product dialogs (C5-6/C5-7)', () => {
  beforeEach(() => {
    setAppLanguage('en', { explicit: false });
    mockRoutes['/api/v1/merchant/categories'] = {
      items: [category],
      page: 1,
      pageSize: 100,
      total: 1,
    };
    mockRoutes['/api/v1/merchant/products'] = {
      items: [product],
      page: 1,
      pageSize: 20,
      total: 1,
    };
    mockRoutes['/api/v1/merchant/products/{productId}/images'] = [
      {
        id: '00000000-0000-4000-8000-000000000031',
        productId: product.id,
        storagePath: 'products/mug/front.png',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
        altText: 'Mug front',
        sortOrder: 0,
        isPrimary: true,
      },
      {
        id: '00000000-0000-4000-8000-000000000032',
        productId: product.id,
        storagePath: 'products/mug/side.png',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
        altText: null,
        sortOrder: 1,
        isPrimary: false,
      },
    ];
    window.Telegram = { WebApp: { initData: 'query_id=AAH&hash=deadbeef', HapticFeedback: haptic } };
    seedMerchantSession();
    postMock.mockReset();
    patchMock.mockReset();
    haptic.notificationOccurred.mockReset();
    postMock.mockResolvedValue({ data: product, response: new Response() } as never);
    patchMock.mockResolvedValue({ data: product, response: new Response() } as never);
  });

  afterEach(() => {
    delete window.Telegram;
    clearSession();
  });

  it('creates a product through #product-name and sends stock', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'New product' }));

    // Contract id: the audit fixtures click the row action and wait for this node.
    const nameInput = document.getElementById('product-name');
    expect(nameInput).not.toBeNull();
    expect(screen.getByLabelText('Name (Persian)')).toBe(nameInput);
    expect(document.querySelector('label[for="product-name"]')).not.toBeNull();

    await user.type(screen.getByLabelText('Name (Persian)'), 'Copper pot');
    await user.type(screen.getByLabelText(/^Sale price/), '120000');
    const stockInput = screen.getByLabelText('Stock', { selector: 'input' });
    await user.clear(stockInput);
    await user.type(stockInput, '9');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(capturedBody(postMock.mock.calls[0])).toMatchObject({
      categoryId: CATEGORY_ID,
      name: 'Copper pot',
      nameEn: null,
      description: null,
      price: 120000,
      stock: 9,
      isActive: true,
    });
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('prefills #product-name on edit and never sends stock on PATCH', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'Edit product' }));

    const nameInput = screen.getByLabelText('Name (Persian)');
    expect(nameInput.id).toBe('product-name');
    expect(nameInput).toHaveValue(product.name);
    // `UpdateProductRequest` has no stock field: the edit sheet never offers one.
    expect(screen.queryByLabelText('Stock', { selector: 'input' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = capturedBody(patchMock.mock.calls[0]);
    expect(body).not.toHaveProperty('stock');
    expect(body).toMatchObject({
      categoryId: CATEGORY_ID,
      name: product.name,
      price: 250000,
      isActive: true,
    });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps name (en) and description behind the collapsed disclosure but submits them', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'New product' }));

    const toggle = screen.getByRole('button', { name: 'Advanced settings' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Name (English - optional)')).not.toBeVisible();
    expect(screen.getByLabelText('Description')).not.toBeVisible();

    await user.type(screen.getByLabelText('Name (Persian)'), 'Copper pot');
    await user.type(screen.getByLabelText(/^Sale price/), '120000');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.type(screen.getByLabelText('Name (English - optional)'), 'Copper pot');
    await user.type(screen.getByLabelText('Description'), 'Hand hammered');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(capturedBody(postMock.mock.calls[0])).toMatchObject({
      nameEn: 'Copper pot',
      description: 'Hand hammered',
    });
  });

  it('posts the stock adjustment body unchanged and localizes insufficient_stock', async () => {
    const user = userEvent.setup();
    postMock.mockReset();
    postMock.mockResolvedValue({
      error: { code: 'insufficient_stock', status: 409 },
      response: new Response(),
    } as never);
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'Stock' }));

    // Quantity is always positive; the explicit direction toggle determines the sign.
    await user.click(screen.getByRole('button', { name: 'Decrease (−)' }));
    const delta = screen.getByLabelText('Quantity (direction set above)');
    await user.clear(delta);
    await user.type(delta, '3');
    await user.type(screen.getByLabelText('Reason (optional)'), 'damaged');
    await user.click(screen.getByRole('button', { name: 'Apply adjustment' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/products/{id}/stock-adjust');
    expect(capturedBody(postMock.mock.calls[0])).toEqual({ delta: -3, reason: 'damaged' });

    // The mapped copy, never the raw server sentence; the sheet stays open to retry.
    expect(await screen.findByText('Stock cannot go below zero.')).toBeInTheDocument();
  });

  it('keeps the native file input sr-only behind a clickable zone and queues the selection', async () => {
    const user = userEvent.setup();
    renderProducts();

    await openImagesPanel(user);
    await screen.findByAltText('Mug front');

    // The native control is still the real picker: same id, label-linked, keyboard
    // reachable, and it accepts a multi-file selection.
    const input = document.getElementById('image-file') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input?.type).toBe('file');
    expect(input?.multiple).toBe(true);
    expect(input?.className).toContain('sr-only');
    expect(document.querySelector('label[for="image-file"]')).not.toBeNull();

    // Its visible surface is the dashed zone with the CTA + the accepted-type hint.
    const uploadButton = screen.getByRole('button', { name: 'Upload images' });
    expect(uploadButton).toBeDisabled();
    // Explicit disabled colours: readable on the dark surface, never a dimmed primary.
    expect(uploadButton.className).toContain('disabled:bg-muted');
    expect(uploadButton.className).toContain('disabled:text-muted-foreground');
    expect(uploadButton.className).toContain('disabled:opacity-100');
    expect(screen.getByText('Choose image from device')).toBeInTheDocument();
    expect(screen.getByText('JPEG, PNG, WebP or GIF — up to 5 MB')).toBeInTheDocument();

    await user.upload(
      input as HTMLInputElement,
      new File(['pixels'], 'mug-side.png', { type: 'image/png' }),
    );

    // The selection lands in the queue grid: name in an LTR isolate, hint unchanged,
    // and the CTA becomes actionable — nothing is uploaded yet.
    const queuedName = await screen.findByText('mug-side.png');
    expect(queuedName.tagName).toBe('BDI');
    expect(queuedName).toHaveAttribute('dir', 'ltr');
    expect(screen.getByTestId('image-queue')).toContainElement(queuedName);
    expect(screen.getByText('JPEG, PNG, WebP or GIF — up to 5 MB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload images' })).toBeEnabled();
  });

  it('manages images 3-up, sets a primary and PATCHes alt text', async () => {
    const user = userEvent.setup();
    renderProducts();

    await openImagesPanel(user);

    expect(await screen.findByAltText('Mug front')).toBeInTheDocument();
    // 3-up tile grid (`grid-cols-3`, DESIGN_SPEC §6.7 / C5-A7).
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelectorAll('.grid-cols-3 img')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Set primary' }));
    await waitFor(() =>
      expect(postMock.mock.calls.map((call) => call[0])).toContain(
        '/api/v1/merchant/products/{productId}/images/{imageId}/primary',
      ),
    );

    const altButtons = screen.getAllByRole('button', { name: /^Short image description/ });
    await user.click(altButtons[1] as HTMLElement);

    const altInput = document.getElementById('image-alt-edit');
    expect(altInput).not.toBeNull();
    await user.type(altInput as HTMLElement, 'Mug side');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(patchMock.mock.calls.map((call) => call[0])).toContain(
      '/api/v1/merchant/products/{productId}/images/{imageId}',
    );
    expect(patchMock.mock.calls.map((call) => capturedBody(call))).toContainEqual({
      altText: 'Mug side',
      sortOrder: 1,
    });
  });
});

/**
 * W8-5/W8-6 — the four editors are `ModalDialog` surfaces, not inline panels.
 *
 * Each opening must leave focus on the dialog container (the overlay arbiter's
 * `tabIndex={-1}` target) — never on an `<input>`/`<textarea>`, because a focused
 * field raises the on-screen keyboard the moment the popup appears. The list stays
 * mounted behind the scrim, so the editor can never be mistaken for a list region.
 */
function expectFocusOnDialog(dialog: HTMLElement): void {
  const active = document.activeElement;
  expect(active).not.toBeNull();
  expect(['INPUT', 'TEXTAREA', 'SELECT']).not.toContain(active?.tagName ?? '');
  expect(dialog.contains(active as Node)).toBe(true);
}

describe('product/category editors open as modals without raising the keyboard (W8-5/W8-6)', () => {
  beforeEach(() => {
    setAppLanguage('en', { explicit: false });
    mockRoutes['/api/v1/merchant/categories'] = {
      items: [category],
      page: 1,
      pageSize: 100,
      total: 1,
    };
    mockRoutes['/api/v1/merchant/products'] = {
      items: [product],
      page: 1,
      pageSize: 20,
      total: 1,
    };
    mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
    window.Telegram = { WebApp: { initData: 'query_id=AAH&hash=deadbeef', HapticFeedback: haptic } };
    seedMerchantSession();
  });

  afterEach(() => {
    delete window.Telegram;
    clearSession();
  });

  it('edit product: dialog owns focus, #product-name lives in the modal', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });

    expectFocusOnDialog(dialog);
    const nameInput = document.getElementById('product-name');
    expect(nameInput).not.toBeNull();
    expect(dialog.contains(nameInput)).toBe(true);
    // Not inline: the list is still rendered and does not own the editor.
    expect(document.querySelector('li #product-name')).toBeNull();
    expect(document.querySelector('ul')?.contains(dialog)).toBe(false);
    expect(screen.getByRole('heading', { name: product.name })).toBeInTheDocument();
    expect(document.activeElement).not.toBe(nameInput);
  });

  it('stock: dialog owns focus and the delta field stays untouched', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'Stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });

    expectFocusOnDialog(dialog);
    const delta = document.getElementById('stock-delta');
    expect(delta).not.toBeNull();
    expect(dialog.contains(delta)).toBe(true);
    expect(document.activeElement).not.toBe(delta);
  });

  it('images: dialog owns focus and the file picker is not auto-focused', async () => {
    const user = userEvent.setup();
    renderProducts();

    await openImagesPanel(user);
    const dialog = await screen.findByRole('dialog', { name: 'Product images' });

    expectFocusOnDialog(dialog);
    const fileInput = document.getElementById('image-file');
    expect(fileInput).not.toBeNull();
    expect(dialog.contains(fileInput)).toBe(true);
    expect(document.activeElement).not.toBe(fileInput);
  });

  it('edit category: dialog owns focus, the name field lives in the modal', async () => {
    const user = userEvent.setup();
    renderProducts();
    await openCategoriesTab(user);

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });

    expectFocusOnDialog(dialog);
    const nameInput = document.getElementById('cat-name-fa');
    expect(nameInput).not.toBeNull();
    expect(dialog.contains(nameInput)).toBe(true);
    expect(document.querySelector('li #cat-name-fa')).toBeNull();
    expect(document.activeElement).not.toBe(nameInput);
        expect(await screen.findByRole('button', { name: 'Products in لیوان' })).toBeInTheDocument();
  });
});
