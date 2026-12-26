import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { discountGuardError } from '@/features/merchant/discount-rules';
import { MerchantDiscountsPage } from '@/features/merchant/MerchantDiscountsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

const pushBackMock = vi.hoisted(() => vi.fn((_handler: () => void) => () => undefined));
vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return { ...actual, pushTelegramBackButton: pushBackMock };
});

/**
 * W4 — the merchant bulk-discount page.
 *
 * The page is a thin client over `POST /merchant/products/discount`: a target
 * switch (category subtree vs explicit product ids), a strict mode switch, the
 * same guards the server enforces, and a per-row report whose reasons are
 * localised. The tests pin the exact request body per mode, so a future refactor
 * cannot start sending both target fields (the API answers
 * `discount_target_required`) or a stale `value` in clear mode.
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

const CATEGORY_ID = '66666666-6666-4666-8666-666666666601';
const MUG_ID = '55555555-5555-4555-8555-555555555501';
const PLATE_ID = '55555555-5555-4555-8555-555555555502';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'en',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};


function product(id: string, name: string, price: number) {
  return {
    id,
    globalCategoryId: CATEGORY_ID,
    name,
    nameEn: name,
    description: null,
    price,
    compareAtPrice: null,
    stock: 10,
    isActive: true,
    primaryImageUrl: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    shortId: `short-${id.slice(-2)}`,
    miniAppProductUrl: null,
    sku: null,
    costPrice: null,
    specifications: [],
  };
}

const products = [product(MUG_ID, 'Mug', 200_000), product(PLATE_ID, 'Plate', 320_000)];

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function mockApi(categories: unknown[] = [{
  globalCategoryId: CATEGORY_ID,
  slug: 'mugs',
  titleFa: 'ماگ',
  pathFa: 'خانه و آشپزخانه > ماگ',
  rootTitleFa: 'خانه و آشپزخانه',
  totalProductCount: 2,
  activeProductCount: 2,
  inactiveProductCount: 0,
}]) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/taxonomy/used-categories') {
      return { data: { categories }, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/products') {
      return {
        data: { items: products, total: products.length, page: 1, pageSize: 50 },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/discounts']}>
        <MerchantDiscountsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** A4 — the discount target is restricted to the shop's populated categories. */
async function chooseLeaf(user: ReturnType<typeof userEvent.setup>, lang: 'en' | 'fa' = 'en') {
  const label = lang === 'fa' ? 'دسته‌بندی جهانی' : 'Global category';
  const select = (await screen.findByLabelText(label)) as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.value)).toEqual(['', CATEGORY_ID]);
  await user.selectOptions(select, CATEGORY_ID);
}

function postedBody(): Record<string, unknown> {
  const call = postMock.mock.calls[0];
  return (call?.[1] as { body?: Record<string, unknown> } | undefined)?.body ?? {};
}

beforeEach(() => {
  clearSession();
  setSession(session);
  setAppLanguage('en', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  pushBackMock.mockClear();
  mockApi();
  postMock.mockResolvedValue({
    data: { currency: 'IRT', updatedCount: 1, skippedCount: 0, items: [] },
    response: new Response(),
  } as never);
});

describe('guard helper (D-W4 client mirror)', () => {
  it('requires exactly one target and a strict mode', () => {
    const base = { target: 'category', globalCategoryId: '', productIds: [], mode: 'percent', value: '10' };
    expect(discountGuardError(base)).toBe('discount_target_required');
    expect(discountGuardError({ ...base, globalCategoryId: CATEGORY_ID })).toBeNull();
    expect(discountGuardError({ ...base, globalCategoryId: CATEGORY_ID, mode: 'bogus' })).toBe(
      'discount_mode_invalid',
    );
    expect(discountGuardError({ ...base, globalCategoryId: CATEGORY_ID, value: '0' })).toBe(
      'discount_value_invalid',
    );
    expect(discountGuardError({ ...base, globalCategoryId: CATEGORY_ID, value: '100' })).toBeNull();
    expect(discountGuardError({ ...base, globalCategoryId: CATEGORY_ID, value: '101' })).toBe(
      'discount_value_invalid',
    );
    expect(
      discountGuardError({
        ...base,
        globalCategoryId: CATEGORY_ID,
        mode: 'fixed',
        value: '۰',
      }),
    ).toBe('discount_value_invalid');
  });
});

describe('MerchantDiscountsPage (W4)', () => {
  it('switches target and mode, and the clear mode hides the value field', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('radiogroup', { name: 'Discount target' })).toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: 'Global category' })).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Selected products' }));
    expect(await screen.findByText('Mug')).toBeInTheDocument();
    expect(screen.getByText('0 product(s) selected')).toBeInTheDocument();
    await user.click(screen.getByText('Mug'));
    expect(screen.getByText('1 product(s) selected')).toBeInTheDocument();

    expect(screen.getByLabelText('Value')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Remove discount' }));
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Remove discount/ })).toBeInTheDocument();
  });

  it('blocks a missing target and an out-of-range value inline', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('combobox', { name: 'Global category' });
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Choose a category or at least one product/,
    );
    expect(postMock).not.toHaveBeenCalled();

    await chooseLeaf(user);
    await user.type(screen.getByLabelText('Value'), '120');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/out of range/);
    expect(postMock).not.toHaveBeenCalled();
  });

  it('rejects a fixed amount above the server cap and accepts the cap itself', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseLeaf(user);
    await user.click(screen.getByRole('radio', { name: 'Fixed amount' }));

    // 2,000,000,000 — above the client mirror of the server's fixed-mode cap.
    await user.type(screen.getByLabelText('Value'), '2000000000');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The discount value is out of range.',
    );
    expect(postMock).not.toHaveBeenCalled();

    // Persian digits for 1,000,000,001: `toLatinDigits` runs before the bound
    // check, so the guard must bite on the normalised numeric value.
    await user.clear(screen.getByLabelText('Value'));
    await user.type(screen.getByLabelText('Value'), '۱۰۰۰۰۰۰۰۰۱');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The discount value is out of range.',
    );
    expect(postMock).not.toHaveBeenCalled();

    // Exactly 1,000,000,000 is still inside the range and submits.
    await user.clear(screen.getByLabelText('Value'));
    await user.type(screen.getByLabelText('Value'), '1000000000');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postedBody()).toEqual({
      globalCategoryId: CATEGORY_ID,
      productIds: null,
      mode: 'fixed',
      value: 1_000_000_000,
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sends exactly one target field and the numeric value per mode', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseLeaf(user);
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/products/discount');
    expect(postedBody()).toEqual({
      globalCategoryId: CATEGORY_ID,
      productIds: null,
      mode: 'percent',
      value: 10,
    });

    postMock.mockClear();
    await user.click(screen.getByRole('radio', { name: 'Selected products' }));
    await user.click(await screen.findByText('Mug'));
    await user.click(screen.getByText('Plate'));
    await user.click(screen.getByRole('radio', { name: 'Fixed amount' }));
    await user.clear(screen.getByLabelText('Value'));
    await user.type(screen.getByLabelText('Value'), '5000');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postedBody()).toEqual({
      globalCategoryId: null,
      productIds: [MUG_ID, PLATE_ID],
      mode: 'fixed',
      value: 5000,
    });

    postMock.mockClear();
    await user.click(screen.getByRole('radio', { name: 'Remove discount' }));
    await user.click(screen.getByRole('button', { name: /Remove discount/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postedBody()).toEqual({
      globalCategoryId: null,
      productIds: [MUG_ID, PLATE_ID],
      mode: 'clear',
      value: null,
    });
  });

  it('renders the report with each skip reason and the updated old → new price', async () => {
    postMock.mockResolvedValue({
      data: {
        currency: 'IRT',
        updatedCount: 1,
        skippedCount: 4,
        items: [
          {
            productId: MUG_ID,
            name: 'Mug',
            oldPrice: 200_000,
            newPrice: 180_000,
            status: 'updated',
            reason: null,
          },
          {
            productId: '00000000-0000-4000-8000-000000000001',
            name: 'Ghost',
            oldPrice: 0,
            newPrice: null,
            status: 'skipped',
            reason: 'not_found',
          },
          {
            productId: '00000000-0000-4000-8000-000000000002',
            name: 'Free',
            oldPrice: 1000,
            newPrice: null,
            status: 'skipped',
            reason: 'price_not_below_base',
          },
          {
            productId: '00000000-0000-4000-8000-000000000003',
            name: 'Plain',
            oldPrice: 1000,
            newPrice: null,
            status: 'skipped',
            reason: 'no_discount',
          },
          {
            productId: '00000000-0000-4000-8000-000000000004',
            name: 'Same',
            oldPrice: 1000,
            newPrice: null,
            status: 'skipped',
            reason: 'unchanged',
          },
          {
            productId: '00000000-0000-4000-8000-000000000005',
            name: 'Sale',
            oldPrice: 1000,
            newPrice: null,
            status: 'skipped',
            reason: 'compare_at_conflict',
          },
        ],
      },
      response: new Response(),
    } as never);

    const user = userEvent.setup();
    renderPage();
    await chooseLeaf(user);
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    expect(await screen.findByRole('heading', { name: 'Result' })).toBeInTheDocument();
    expect(screen.getByText('1 product(s) updated')).toBeInTheDocument();
    expect(screen.getByText('4 product(s) skipped')).toBeInTheDocument();

    const updatedRow = screen.getByText('Mug').closest('li') as HTMLElement;
    // FR-7: old and new price are separate <bdi> runs with a directional arrow between them.
    const priceRuns = Array.from(updatedRow.querySelectorAll('bdi')).map(
      (node) => node.textContent,
    );
    expect(priceRuns).toEqual([
      formatMoney(200_000, 'IRT', 'en'),
      formatMoney(180_000, 'IRT', 'en'),
    ]);
    const arrow = updatedRow.querySelector('svg[aria-hidden="true"]');
    expect(arrow).not.toBeNull();
    expect(arrow?.parentElement?.children[0]?.textContent).toBe(priceRuns[0]);
    expect(arrow?.parentElement?.children[2]?.textContent).toBe(priceRuns[1]);
    expect(arrow).toHaveClass('rtl:rotate-180');
    expect(updatedRow.textContent).not.toContain('→');

    for (const [reason, copy] of [
      ['not_found', 'Product not found'],
      ['price_not_below_base', 'The price would not fall below the original'],
      ['no_discount', 'No bulk discount is recorded on this product'],
      ['unchanged', 'The price would not change'],
      ['compare_at_conflict', 'Restoring the base would break the current sale price'],
    ] as const) {
      const row = document.querySelector(`[data-reason="${reason}"]`);
      expect(row).not.toBeNull();
      expect(row?.textContent).toBe(copy);
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('refetches the product family after a successful apply', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('combobox', { name: 'Global category' });

    // The picker query is the page's own live member of the invalidated family.
    await user.click(screen.getByRole('radio', { name: 'Selected products' }));
    await screen.findByText('Mug');
    const callsBefore = getMock.mock.calls.filter(
      (call) => call[0] === '/api/v1/merchant/products',
    ).length;

    await user.click(screen.getByText('Mug'));
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    await waitFor(() =>
      expect(
        getMock.mock.calls.filter((call) => call[0] === '/api/v1/merchant/products').length,
      ).toBeGreaterThan(callsBefore),
    );
  });

  it.each(['en', 'fa'] as const)('places old, arrow, new in reading order in %s (FR-7)', async (language) => {
    setAppLanguage(language, { explicit: false });
    postMock.mockResolvedValue({ data: { currency: 'IRT', updatedCount: 1, skippedCount: 0, items: [{ productId: MUG_ID, name: 'Mug', oldPrice: 200000, newPrice: 180000, status: 'updated', reason: null }] }, response: new Response() } as never);
    const user = userEvent.setup();
    renderPage();
    await chooseLeaf(user, language);
    await user.type(screen.getByLabelText(language === 'fa' ? 'مقدار تخفیف' : 'Value'), '10');
    await user.click(screen.getByRole('button', { name: language === 'fa' ? /اعمال تخفیف/ : /Apply discount/ }));
    const row = (await screen.findByText('Mug')).closest('li');
    const runs = row?.querySelectorAll('bdi');
    expect(runs).toHaveLength(2);
    const oldPrice = runs?.[0];
    const arrow = oldPrice?.nextElementSibling;
    expect(oldPrice).toHaveTextContent(formatMoney(200000, 'IRT', language));
    expect(arrow?.tagName.toLowerCase()).toBe('svg');
    expect(arrow).toHaveClass('rtl:rotate-180');
    expect(arrow?.nextElementSibling).toBe(runs?.[1]);
    expect(runs?.[1]).toHaveTextContent(formatMoney(180000, 'IRT', language));
    expect(oldPrice?.parentElement).toHaveClass('inline-flex');
    expect(oldPrice?.parentElement?.className).not.toContain('flex-row-reverse');
  });

  it('renders excessive fixed discounts in exact Persian destructive copy (FR-9)', async () => {
    setAppLanguage('fa', { explicit: false });
    postMock.mockResolvedValue({ data: { currency: 'IRT', updatedCount: 0, skippedCount: 1, items: [{ productId: MUG_ID, name: 'Mug', oldPrice: 200000, newPrice: null, status: 'skipped', reason: 'fixed_discount_exceeds_price' }] }, response: new Response() } as never);
    const user = userEvent.setup();
    renderPage();
    await chooseLeaf(user, 'fa');
    await user.click(screen.getByRole('radio', { name: 'مبلغ ثابت' }));
    await user.type(screen.getByLabelText('مقدار تخفیف'), '200000');
    await user.click(screen.getByRole('button', { name: /اعمال تخفیف/ }));
    expect(await screen.findByText('مبلغ تخفیف بیش از قیمت محصول است')).toHaveClass('text-destructive-soft-foreground');
  });

  it('refetches original prices after clearing a discount (FR-6)', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: 'Selected products' }));
    await user.click(await screen.findByText('Mug'));
    const callsBefore = getMock.mock.calls.length;
    await user.click(screen.getByRole('radio', { name: 'Remove discount' }));
    await user.click(screen.getByRole('button', { name: /Remove discount/ }));
    await waitFor(() => expect(getMock.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(postedBody()).toEqual({ globalCategoryId: null, productIds: [MUG_ID], mode: 'clear', value: null });
    expect(screen.getByText(formatMoney(200000, 'IRT', 'en'))).toBeInTheDocument();
  });

  it('maps a problem code to localised copy and shows no report', async () => {
    postMock.mockResolvedValue({
      error: { code: 'discount_value_invalid', detail: 'Value out of range.' },
      response: new Response(),
    } as never);

    const user = userEvent.setup();
    renderPage();
    await chooseLeaf(user);
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/out of range/i);
    expect(screen.queryByRole('heading', { name: 'Result' })).not.toBeInTheDocument();
  });

  it('shows a clean empty state when the shop has no populated categories (A4)', async () => {
    mockApi([]);
    const user = userEvent.setup();
    renderPage();

    expect(
      await screen.findByText('Your shop has no categories with products yet. Add a product first.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Global category' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a category or at least one product.');
    expect(postMock).not.toHaveBeenCalled();
  });

  it('maps the 422 discount_category_empty code to localized copy (A2/A4)', async () => {
    postMock.mockResolvedValue({
      error: { code: 'discount_category_empty', detail: 'No products in category.', field: 'globalCategoryId' },
      response: new Response(),
    } as never);
    const user = userEvent.setup();
    renderPage();
    await chooseLeaf(user);
    await user.type(screen.getByLabelText('Value'), '10');
    await user.click(screen.getByRole('button', { name: /Apply discount/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This category has no products, so discounts cannot be applied to it.',
    );
    expect(screen.queryByRole('heading', { name: 'Result' })).not.toBeInTheDocument();
  });
});

describe('MerchantDiscountsPage — §2.1 surface', () => {
  it('keeps the page subtitle in step with the active tab (§2.1)', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('combobox', { name: 'Global category' });
    expect(screen.getByTestId('discounts-subtitle')).toHaveTextContent(
      'Apply a percent or fixed discount to a category or selected products.',
    );

    await user.click(screen.getByRole('tab', { name: 'Coupon codes' }));
    expect(screen.getByTestId('discounts-subtitle')).toHaveTextContent(
      'Create and manage discount codes for the shopping cart.',
    );

    await user.click(screen.getByRole('tab', { name: 'Product discounts' }));
    expect(screen.getByTestId('discounts-subtitle')).toHaveTextContent(
      'Apply a percent or fixed discount to a category or selected products.',
    );
  });

  it('registers the native Telegram back button on mount and releases it on unmount (§2.1)', async () => {
    const unsubscribe = vi.fn();
    pushBackMock.mockReturnValueOnce(unsubscribe);

    const { unmount } = renderPage();
    await screen.findByRole('combobox', { name: 'Global category' });

    expect(pushBackMock).toHaveBeenCalledTimes(1);
    const handler = pushBackMock.mock.calls[0]?.[0];
    expect(typeof handler).toBe('function');

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('keeps the fixed-amount field LTR and start-aligned (§2.1)', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseLeaf(user);
    await user.click(screen.getByRole('radio', { name: 'Fixed amount' }));

    const value = screen.getByLabelText('Value');
    expect(value).toHaveAttribute('dir', 'ltr');
    expect(value.className).toContain('text-start');
    expect(value.className).not.toContain('text-end');
    expect(value.className).not.toContain('text-right');
    expect(value.className).not.toContain('uppercase');
  });
});
