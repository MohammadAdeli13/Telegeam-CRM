import { render, screen, waitFor } from '@testing-library/react';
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

function capturedBody(call: unknown): Record<string, unknown> {
  const [, options] = call as [string, { body?: Record<string, unknown> }];
  return options?.body ?? {};
}

describe('category dialog without a visible slug (UX-02)', () => {
  beforeEach(() => {
    setAppLanguage('en');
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
    setAppLanguage('fa');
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

    // The list card no longer prints the slug anywhere.
    expect(await screen.findByRole('heading', { name: category.name })).toBeInTheDocument();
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
    setAppLanguage('fa');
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

    // The disclosure is local UI state: nothing is persisted.
    expect(window.localStorage.length).toBe(0);
  });
});
