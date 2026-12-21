import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantSettingsPage } from '@/features/merchant/MerchantSettingsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Shop-info section of the merchant settings page.
 *
 * W4-6 — a merchant-entered `Gift_wrap ` used to be stored verbatim and then dropped by
 * the storefront projection, so `/s/:slug/about` never showed it. The key is now
 * validated against the projection's gate before the PUT, with a visible reason instead
 * of a silent loss.
 *
 * W8-7 — the field NAME is buyer-facing copy: any printable characters (Persian, Arabic,
 * upper/lower Latin, digits, spaces, punctuation) are accepted, trimmed once and stored
 * verbatim. Only empty/whitespace-only, >64 characters, control characters, duplicates
 * and the projection's reserved names are refused.
 *
 * W6-8 — the section is now a structured editor: up to 5 Telegram support accounts
 * (account 1 also mirrors into the legacy `support_telegram` key) plus the contact
 * channels block, while `store_bio`, `shipping_note` and the custom-fields accordion
 * keep working and no structured key may be saved twice.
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
      PUT: vi.fn(async () => ({ data: [], response: new Response() })),
      DELETE: vi.fn(),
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

const TENANT_ID = '00000000-0000-0000-0000-000000000002';

const shopProfile = {
  id: TENANT_ID,
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  defaultLanguage: 'fa',
  currency: 'IRT',
  isActive: true,
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  enableCardToCard: false,
  enablePayOnDelivery: true,
  showStockCount: false,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
};

const tenant = {
  id: TENANT_ID,
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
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

function renderSettings() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantSettingsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** A `ShopSettingDto` whose value is the JSON document the API stores. */
function setting(key: string, value: unknown) {
  return { key, value: JSON.stringify(value) };
}

const putMock = vi.mocked(apiClient.PUT);

/** The flat `settings` array the page sent, keyed for direct assertions. */
function savedSettings(callIndex = 0): Record<string, string> {
  const [, init] = putMock.mock.calls[callIndex] ?? [];
  const body = (init as unknown as { body: { settings: Array<{ key: string; value: string }> } })
    .body;
  return Object.fromEntries(body.settings.map((item) => [item.key, item.value]));
}

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/shop'] = shopProfile;
  mockRoutes['/api/v1/merchant/shipping-methods'] = [];
  mockRoutes['/api/v1/merchant/settings'] = [];
  seedMerchantSession();
  putMock.mockClear();
});

/** `noUncheckedIndexedAccess` is on: fail loudly instead of passing `undefined` on. */
function pick<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Missing element at index ${index} (found ${items.length}).`);
  }
  return item;
}

/**
 * W7-2 — every settings section is a collapsed native `<details>`, so a test that types
 * into a field must open its section first (a closed section also hides its content from
 * `toBeVisible`). Clicking the summary is what a user does, so jsdom's own toggle runs.
 */
async function openSection(user: ReturnType<typeof userEvent.setup>, id: string) {
  const summary = await screen.findByTestId(`settings-section-${id}`);
  const details = summary.closest('details') as HTMLDetailsElement;
  if (!details.open) {
    await user.click(summary);
  }
  expect(details.open).toBe(true);
  return details;
}

afterEach(() => {
  clearSession();
});

/** Opens the advanced rows and adds one empty key/value row. */
async function addCustomRow(
  user: ReturnType<typeof userEvent.setup>,
  key: string,
  value: string,
) {
  await openSection(user, 'details');
  await user.click(await screen.findByRole('button', { name: 'Advanced custom settings' }));
  await user.click(screen.getByRole('button', { name: 'Add custom field' }));
  await user.type(screen.getByLabelText('Field name'), key);
  await user.type(screen.getByLabelText('Value'), value);
}

describe('merchant settings — custom field keys (W4-6 / W8-7)', () => {
  it('clears the settings success timer when the page unmounts', async () => {
    const user = userEvent.setup();
    const { unmount } = renderSettings();
    await openSection(user, 'details');
    await addCustomRow(user, 'Gift_wrap', 'yes');

    const timeoutSpy = vi.spyOn(window, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Changes saved.');

    const saveTimer = timeoutSpy.mock.results.find(
      (_result, index) => timeoutSpy.mock.calls[index]?.[1] === 2500,
    )?.value;
    expect(saveTimer).toBeDefined();

    unmount();
    try {
      expect(clearTimeoutSpy).toHaveBeenCalledWith(saveTimer);
    } finally {
      window.clearTimeout(saveTimer);
      timeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
    }
  });

  it('trims the key but stores the merchant spelling verbatim (no lower-casing)', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, 'Gift_wrap ', 'https://instagram.com/noor');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const [path] = putMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/settings');
    expect(savedSettings()).toEqual({
      Gift_wrap: JSON.stringify('https://instagram.com/noor'),
    });
    expect(await screen.findByText('Changes saved.')).toBeInTheDocument();
  });

  it('accepts a Persian name with a space and submits it verbatim', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, 'راهنمای سایز', '۳۸ تا ۴۲');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(savedSettings()['راهنمای سایز']).toBe(JSON.stringify('۳۸ تا ۴۲'));
    expect(await screen.findByText('Changes saved.')).toBeInTheDocument();
  });

  it('accepts an upper-case Latin name with punctuation and spaces', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, 'Size Guide (cm)', 'S / M / L');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(savedSettings()['Size Guide (cm)']).toBe(JSON.stringify('S / M / L'));
  });

  it('refuses a reserved key instead of storing a field the storefront drops', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, 'Internal_Notes', 'private');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Field name must be 1–64 printable characters and must not use a reserved internal name.',
      ),
    ).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('refuses a name carrying a control character', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');
    await user.click(screen.getByRole('button', { name: 'Advanced custom settings' }));
    await user.click(screen.getByRole('button', { name: 'Add custom field' }));
    const fieldName = screen.getByLabelText('Field name');
    // `userEvent.type` drops control characters, so set the raw value the way the
    // WebView would hand it over (paste / IME).
    fireEvent.change(fieldName, { target: { value: 'نام\u0001سایز' } });
    await user.type(screen.getByLabelText('Value'), 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Field name must be 1–64 printable characters and must not use a reserved internal name.',
      ),
    ).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('refuses a name longer than 64 characters after trimming', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, `  ${'a'.repeat(65)}  `, 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Field name must be 1–64 printable characters and must not use a reserved internal name.',
      ),
    ).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('refuses two custom rows with the same name', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await user.click(screen.getByRole('button', { name: 'Advanced custom settings' }));
    await user.click(screen.getByRole('button', { name: 'Add custom field' }));
    await user.click(screen.getByRole('button', { name: 'Add custom field' }));

    const names = screen.getAllByLabelText('Field name');
    await user.type(pick(names, 0), 'راهنمای سایز');
    await user.type(pick(names, 1), 'راهنمای سایز');
    const values = screen.getAllByLabelText('Value');
    await user.type(pick(values, 0), '۳۸');
    await user.type(pick(values, 1), '۴۲');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Field names must be unique.')).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('flags a method that ships without an address with the instant badge', async () => {
    const user = userEvent.setup();
    mockRoutes['/api/v1/merchant/shipping-methods'] = [
      {
        id: '00000000-0000-4000-8000-000000000301',
        name: 'Digital delivery',
        description: null,
        price: 0,
        freeAboveAmount: null,
        isPayAtDestination: false,
        requiresAddress: false,
        estimatedDaysText: null,
        sortOrder: 0,
        isActive: true,
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ];
    renderSettings();
    await openSection(user, 'shipping');

    expect(await screen.findByText('Digital delivery')).toBeVisible();
    expect(screen.getByText('Instant')).toBeVisible();
  });
});

describe('merchant settings — support accounts & contact channels (W6-8)', () => {
  it('saves the account list and mirrors account 1 into the legacy support_telegram key', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_telegram_accounts', [
        { label: 'Sales', username: 'sales_support' },
        { label: null, username: 'delivery_help' },
      ]),
      setting('support_phone', '+989121234567'),
      setting('support_email', 'support@noor.example'),
      setting('telegram_channel', 'noor_channel'),
      setting('instagram', 'noor.gallery'),
      setting('website', 'https://noor.example'),
      setting('working_hours', 'Sat-Thu, 9:00-18:00'),
      setting('shop_address', 'Tehran, Valiasr St.'),
      setting('store_bio', 'Specialty coffee'),
      setting('shipping_note', 'Same-day courier'),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    const handles = await screen.findAllByLabelText('Telegram handle');
    expect(handles).toHaveLength(2);
    expect(pick(handles, 0)).toHaveValue('sales_support');
    expect(pick(handles, 1)).toHaveValue('delivery_help');
    const labels = screen.getAllByLabelText('Label (optional)');
    expect(pick(labels, 0)).toHaveValue('Sales');
    expect(screen.getByLabelText('Support phone')).toHaveValue('+989121234567');
    expect(screen.getByLabelText('Shop Telegram channel')).toHaveValue('noor_channel');
    expect(screen.getByLabelText('Instagram')).toHaveValue('noor.gallery');
    expect(screen.getByLabelText('Website')).toHaveValue('https://noor.example');
    expect(screen.getByLabelText('Working hours')).toHaveValue('Sat-Thu, 9:00-18:00');
    expect(screen.getByPlaceholderText('e.g. 10 Valiasr St., Tehran')).toHaveValue(
      'Tehran, Valiasr St.',
    );

    // Any edit enables Save; renaming account 1 also proves the label round-trip.
    const firstLabel = pick(labels, 0);
    await user.clear(firstLabel);
    await user.type(firstLabel, 'Sales team');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const saved = savedSettings();
    expect(JSON.parse(saved['support_telegram_accounts'] ?? '')).toEqual([
      { label: 'Sales team', username: 'sales_support' },
      { label: null, username: 'delivery_help' },
    ]);
    expect(JSON.parse(saved['support_telegram'] ?? '')).toBe('sales_support');
    expect(JSON.parse(saved['support_phone'] ?? '')).toBe('+989121234567');
    expect(JSON.parse(saved['support_email'] ?? '')).toBe('support@noor.example');
    expect(JSON.parse(saved['telegram_channel'] ?? '')).toBe('noor_channel');
    expect(JSON.parse(saved['instagram'] ?? '')).toBe('noor.gallery');
    expect(JSON.parse(saved['website'] ?? '')).toBe('https://noor.example');
    expect(JSON.parse(saved['working_hours'] ?? '')).toBe('Sat-Thu, 9:00-18:00');
    expect(JSON.parse(saved['shop_address'] ?? '')).toBe('Tehran, Valiasr St.');
    // The two pre-existing free-text keys are still written the same way.
    expect(JSON.parse(saved['store_bio'] ?? '')).toBe('Specialty coffee');
    expect(JSON.parse(saved['shipping_note'] ?? '')).toBe('Same-day courier');
    // No structured key may leak into the custom-field rows.
    expect(Object.keys(saved)).not.toContain('gift_wrap');
  });

  it('falls back to the legacy handle when no account array is stored', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [setting('support_telegram', '@legacy_shop')];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    const handles = await screen.findAllByLabelText('Telegram handle');
    expect(handles).toHaveLength(1);
    expect(pick(handles, 0)).toHaveValue('@legacy_shop');

    // Any edit enables Save; the handle itself stays as loaded.
    await user.type(screen.getByLabelText('Working hours'), '9:00-18:00');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const saved = savedSettings();
    expect(JSON.parse(saved['support_telegram_accounts'] ?? '')).toEqual([
      { label: null, username: 'legacy_shop' },
    ]);
    expect(JSON.parse(saved['support_telegram'] ?? '')).toBe('legacy_shop');
  });

  it('adds rows up to five, then disables the button and shows the cap hint', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    expect(await screen.findAllByLabelText('Telegram handle')).toHaveLength(1);
    const add = screen.getByRole('button', { name: 'Add support account' });
    for (let index = 0; index < 4; index += 1) {
      await user.click(add);
    }

    expect(screen.getAllByLabelText('Telegram handle')).toHaveLength(5);
    expect(add).toBeDisabled();
    expect(screen.getByText('You can add up to 5 support accounts.')).toBeVisible();
  });

  it('removes a support account row', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_telegram_accounts', [
        { label: 'Sales', username: 'sales_support' },
        { label: 'Delivery', username: 'delivery_help' },
      ]),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    expect(await screen.findAllByLabelText('Telegram handle')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Remove support account 1' }));
    expect(screen.getAllByLabelText('Telegram handle')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const saved = savedSettings();
    expect(JSON.parse(saved['support_telegram_accounts'] ?? '')).toEqual([
      { label: 'Delivery', username: 'delivery_help' },
    ]);
    expect(JSON.parse(saved['support_telegram'] ?? '')).toBe('delivery_help');
  });

  it('refuses an invalid handle, phone, email and non-https website before the PUT', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    const handle = pick(await screen.findAllByLabelText('Telegram handle'), 0);
    await user.type(handle, 'ab');
    await user.type(screen.getByLabelText('Support phone'), 'abc');
    await user.type(screen.getByLabelText('Support email'), 'nope');
    await user.type(screen.getByLabelText('Website'), 'http://example.com');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      (await screen.findAllByText('Enter a valid Telegram handle (e.g. @my_support).'))[0],
    ).toBeVisible();
    expect(screen.getByLabelText('Telegram handle')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter a valid phone number.')).toBeVisible();
    expect(screen.getByText('Enter a valid email address.')).toBeVisible();
    expect(screen.getByText('Website must start with https://.')).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('keeps the structured keys out of the custom-fields accordion', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_phone', '+989121234567'),
      setting('website', 'https://noor.example'),
      setting('store_bio', 'Specialty coffee'),
      setting('gift_wrap', 'yes'),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    expect(await screen.findByLabelText('Support phone')).toHaveValue('+989121234567');
    await user.click(screen.getByRole('button', { name: 'Advanced custom settings' }));

    const keyInputs = screen.getAllByLabelText('Field name');
    expect(keyInputs).toHaveLength(1);
    expect(keyInputs[0]).toHaveValue('gift_wrap');
  });

  it('refuses a structured key typed into the custom-fields accordion', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await addCustomRow(user, 'Website ', 'https://noor.example');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Field names must be unique.')).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });
});
