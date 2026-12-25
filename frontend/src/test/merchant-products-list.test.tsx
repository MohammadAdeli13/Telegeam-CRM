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

/**
 * W6-7 — the products list: standalone cards, BiDi-isolated price/category runs and
 * one compact action row (edit / stock / share + a «⋯» sheet for images, copy link
 * and a separated destructive delete). W6-2 is covered by the same markup: the list
 * is a `space-y-2.5` group of cards with no `divide-y` hairline under the last one,
 * and the pagination footer hides itself for a single page.
 */
const { mockRoutes } = vi.hoisted(() => ({ mockRoutes: {} as Record<string, unknown> }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
      POST: vi.fn(async () => ({ data: null, response: new Response() })),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      PUT: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
    },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const SHOP_SLUG = 'noor-gallery';
const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';

const tenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: SHOP_SLUG,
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
};

const category = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'Mugs',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
};

const THUMB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=';

const mug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: category.id,
  globalCategoryId: '00000000-0000-4000-8000-000000000031',
  globalCategorySlug: 'mugs',
  globalCategoryPathFa: 'خانه و آشپزخانه > ماگ',
  globalCategoryAllowCustomAttributes: false,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  stock: 7,
  isActive: true,
  primaryImageUrl: THUMB,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: `https://t.me/test_bot/app?startapp=shop_${SHOP_SLUG}__p_AbCdEfGhIjKlMnOpQrStUv`,
};

const coaster = {
  id: '00000000-0000-0000-0000-000000000102',
  categoryId: category.id,
  globalCategoryId: '00000000-0000-4000-8000-000000000031',
  globalCategorySlug: 'mugs',
  globalCategoryPathFa: 'خانه و آشپزخانه > ماگ',
  globalCategoryAllowCustomAttributes: false,
  name: 'Wooden coaster',
  nameEn: null,
  description: null,
  price: 1250000,
  stock: 0,
  isActive: false,
  primaryImageUrl: null,
  createdAt: '2026-11-02T00:00:00Z',
  updatedAt: '2026-11-02T00:00:00Z',
  shortId: 'KlMnOpQrStUvWxYzAbCdEf',
  miniAppProductUrl: `https://t.me/test_bot/app?startapp=shop_${SHOP_SLUG}__p_KlMnOpQrStUvWxYzAbCdEf`,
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
      languageCode: 'en',
    },
    tenants: [tenant],
    activeTenant: tenant,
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

const deleteMock = vi.mocked(apiClient.DELETE);

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/products'] = {
    items: [mug, coaster],
    page: 1,
    pageSize: 20,
    total: 2,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  window.Telegram = {
    WebApp: {
      initData: INIT_DATA,
      isVersionAtLeast: () => true,
      shareMessage: vi.fn(),
      openTelegramLink: vi.fn(),
      HapticFeedback: { notificationOccurred: vi.fn() },
    },
  };
  seedMerchantSession();
  deleteMock.mockClear();
});

afterEach(() => {
  delete window.Telegram;
  clearSession();
  vi.restoreAllMocks();
});

describe('MerchantProductsPage — W6-7 products list', () => {
  it('renders standalone cards whose money and category runs are separately isolated', async () => {
    renderProducts();

    const card = (await screen.findByText('Handmade mug')).closest('li');
    expect(card).not.toBeNull();

    // Standalone card in a spaced list — no divider under the last row (W6-2).
    expect(card?.className).toContain('rounded-control');
    expect(card?.className).toContain('border-border');
    expect(card?.className).toContain('bg-card');
    expect(card?.className).toContain('p-3');

    const list = card?.parentElement;
    expect(list?.tagName).toBe('UL');
    expect(list?.className).toContain('space-y-2.5');
    expect(list?.className).not.toContain('divide-y');
    expect(document.querySelector('.divide-y')).toBeNull();
    expect(within(list as HTMLElement).getAllByRole('listitem')).toHaveLength(2);

    // 56×56 neutral thumbnail (`size-14`), never a white box on the dark theme.
    const thumb = card?.querySelector('.size-14');
    expect(thumb).not.toBeNull();
    expect(thumb?.className).toContain('rounded-control');
    expect(thumb?.className).toContain('bg-muted');
    expect(thumb?.querySelector('img')).not.toBeNull();

    const imageLess = (await screen.findByText('Wooden coaster')).closest('li');
    expect(imageLess?.querySelector('img')).toBeNull();
    expect(imageLess?.querySelector('.size-14')).not.toBeNull();

    // BiDi: the price is one isolated tabular run and the category its own <bdi>,
    // and both are siblings of the same wrapping row. The money run must NOT carry
    // `dir="ltr"`: `formatMoney` appends the currency unit after the digits, and an
    // LTR base paints the unit to the *right* of the number, which a reader of the
    // RTL page then meets first — «تومان ۲۵۰,۰۰۰» instead of «۲۵۰,۰۰۰ تومان».
    const price = within(card as HTMLElement).getByText('250,000 Toman');
    expect(price.tagName).toBe('BDI');
    expect(price).not.toHaveAttribute('dir');
    expect(price.className).toContain('tabular-nums');
    expect(price.className).toContain('whitespace-nowrap');
    expect(price.className).toContain('text-base');
    expect(price.className).toContain('font-bold');

    const categoryText = within(card as HTMLElement).getByText('خانه و آشپزخانه > ماگ');
    expect(categoryText.tagName).toBe('BDI');

    const metaRow = price.parentElement;
    expect(categoryText.parentElement?.parentElement).toBe(metaRow);
    expect(metaRow?.className).toContain('flex');
    expect(metaRow?.className).toContain('flex-wrap');
    expect(metaRow?.className).toContain('gap-x-2');

    // A single page needs no footer.
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('replaces the six icon buttons with one non-wrapping row of labelled actions plus ⋯', async () => {
    renderProducts();

    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;

    const edit = within(card).getByRole('button', { name: 'Edit product' });
    const stock = within(card).getByRole('button', { name: 'Stock' });
    // F4 — the third action manages images; the share button is gone from the row.
    const images = within(card).getByRole('button', { name: 'Images' });
    const more = within(card).getByRole('button', { name: 'More: Handmade mug' });

    // Visible short labels, 44 px tall, flexing inside the row.
    expect(within(edit).getByText('Edit')).toBeInTheDocument();
    expect(within(stock).getByText('Stock')).toBeInTheDocument();
    expect(within(images).getByText('Images')).toBeInTheDocument();
    for (const button of [edit, stock, images]) {
      expect(button.className).toContain('min-h-11');
      expect(button.className).toContain('flex-1');
      expect(button.className).toContain('min-w-0');
    }
    expect(more.className).toContain('shrink-0');
    expect(more).toHaveAttribute('aria-haspopup', 'dialog');

    const row = edit.parentElement as HTMLElement;
    expect(stock.parentElement).toBe(row);
    expect(images.parentElement).toBe(row);
    expect(more.parentElement).toBe(row);
    expect(row.className).toContain('flex');
    expect(row.className).not.toContain('flex-wrap');
    expect(within(row).getAllByRole('button')).toHaveLength(4);
    expect(within(card).queryByRole('button', { name: 'Share product' })).toBeNull();
  });

  it('keeps images, copy link and a separated destructive delete in the ⋯ sheet', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'More: Handmade mug' }));
    const sheet = await screen.findByRole('dialog', { name: 'Handmade mug' });
    const card = screen.getByRole('list').querySelector('li') as HTMLElement;
    // §2.3 — the duplicate «مدیریت تصاویر» entry is gone: the sheet carries no images
    // entry at all, and the page (the row) has exactly one «تصاویر» button.
    expect(within(sheet).queryByRole('button', { name: 'Images' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Manage images' })).toBeNull();
    // The row keeps its single «تصاویر» button.
    expect(within(card).getAllByRole('button', { name: 'Images' })).toHaveLength(1);
    const copy = within(sheet).getByRole('button', { name: 'Copy product link' });
    const remove = within(sheet).getByRole('button', { name: 'Delete product' });

    expect(remove.className).toContain('text-destructive-soft-foreground');
    const separator = remove.closest('.border-t');
    expect(separator).not.toBe(sheet);
    expect(separator?.className).toContain('pt-2');

    await user.click(copy);
    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe(mug.miniAppProductUrl);
    });
    expect(within(sheet).getByRole('button', { name: 'Copied' })).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Images' }));
    expect(await screen.findByRole('dialog', { name: 'Product images' })).toBeInTheDocument();
  });

  it('confirms before deleting the product from the ⋯ sheet', async () => {
    const user = userEvent.setup();
    renderProducts();

    await user.click(await screen.findByRole('button', { name: 'More: Handmade mug' }));
    await user.click(await screen.findByRole('button', { name: 'Delete product' }));

    const confirm = await screen.findByRole('dialog', { name: 'Delete product' });
    expect(
      within(confirm).getByText('Delete product "Handmade mug"? This action cannot be undone.'),
    ).toBeInTheDocument();

    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/products/{id}');
  });

  it('renders the short Persian action labels from the locale', async () => {
    setAppLanguage('fa');
    renderProducts();

    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;

    const edit = within(card).getByRole('button', { name: 'ویرایش محصول' });
    expect(within(edit).getByText('ویرایش')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'موجودی' })).toBeInTheDocument();
    // F4 — the row's third action is «مدیریت تصاویر», not a share button.
    const images = within(card).getByRole('button', { name: 'تصاویر' });
    expect(within(images).getByText('تصاویر')).toBeInTheDocument();
    expect(
      within(card).getByRole('button', { name: 'بیشتر: Handmade mug' }),
    ).toBeInTheDocument();
  });
});
