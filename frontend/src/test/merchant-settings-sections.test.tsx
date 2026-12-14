import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantSettingsPage } from '@/features/merchant/MerchantSettingsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * W7-1 / W7-2 / W7-3 — the merchant settings page as a collapsed, sectioned editor.
 *
 * W7-2: every section is a native `<details>`/`<summary>` (no Radix accordion, so the
 * promise of zero new bundle bytes holds), all closed on first paint, each summary
 * carrying `data-testid="settings-section-<id>"`, a leading icon, the title, a live
 * one-line summary (shop name / active shipping count) and an «unsaved changes» chip
 * while that section is dirty. A save that fails must never hide its own error, so the
 * affected section is forced open through the imperative ref map.
 *
 * W7-1: the five contact channels are repeatable groups — first row always visible, `+`
 * up to five with the max hint, a delete button per extra row — and the PUT writes the
 * JSON array under the plural key plus item 1 mirrored into the legacy scalar, omitting
 * both when the list is empty.
 *
 * W7-3: the shop address is a 3-row textarea, not a single-line input.
 */
const { mockRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
}));

// Branding uploads bypass `apiClient` (multipart `fetch`), so they are mocked at their own
// module boundary — that is the layer the page actually calls.
const { uploadLogoMock, uploadDefaultImageMock } = vi.hoisted(() => ({
  uploadLogoMock: vi.fn(),
  uploadDefaultImageMock: vi.fn(),
}));

vi.mock('@/shared/api/uploads', () => ({
  uploadShopLogo: uploadLogoMock,
  uploadDefaultProductImage: uploadDefaultImageMock,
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
      PUT: vi.fn(),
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
};

const SECTION_IDS = [
  'profile',
  'link',
  'branding',
  'currency',
  'checkout',
  'shipping',
  'details',
  'appearance',
  'session',
] as const;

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

/** W7-2 — a section is a collapsed `<details>`; open it the way a user does. */
async function openSection(user: ReturnType<typeof userEvent.setup>, id: string) {
  const summary = await screen.findByTestId(`settings-section-${id}`);
  const details = summary.closest('details') as HTMLDetailsElement;
  if (!details.open) {
    await user.click(summary);
  }
  expect(details.open).toBe(true);
  return details;
}

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/shop'] = shopProfile;
  mockRoutes['/api/v1/merchant/shipping-methods'] = [];
  mockRoutes['/api/v1/merchant/settings'] = [];
  seedMerchantSession();
  putMock.mockReset();
  putMock.mockResolvedValue({ data: [], response: new Response() } as never);
});

afterEach(() => {
  clearSession();
});

describe('merchant settings sections (W7-2)', () => {
  it('renders every section collapsed, with a testid, an icon and its title', async () => {
    renderSettings();
    await screen.findByTestId('settings-section-profile');

    for (const id of SECTION_IDS) {
      const summary = screen.getByTestId(`settings-section-${id}`);
      const details = summary.closest('details') as HTMLDetailsElement;
      // All closed by default: nothing is expanded on first paint.
      expect(details.open).toBe(false);
      expect(summary.querySelector('svg')).not.toBeNull();
      expect(summary).toHaveClass('min-h-11');
    }

    expect(screen.getByTestId('settings-section-profile')).toHaveTextContent('Shop profile');
    expect(screen.getByTestId('settings-section-details')).toHaveTextContent(
      'Support & storefront details',
    );
    // v0.6.0 §3 — the device-only appearance section sits before the session one.
    expect(screen.getByTestId('settings-section-appearance')).toHaveTextContent(
      'Appearance & accessibility',
    );
    // No section starts dirty, so the chip is nowhere yet.
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('shows the live shop name in the summary and an unsaved-changes chip while dirty', async () => {
    const user = userEvent.setup();
    renderSettings();

    const summary = await screen.findByTestId('settings-section-profile');
    expect(summary).toHaveTextContent('Noor Gallery');

    await openSection(user, 'profile');
    const nameInput = screen.getByLabelText('Shop name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Noor Coffee');

    // The summary tracks the draft, and the chip marks the section as unsaved.
    await waitFor(() => expect(summary).toHaveTextContent('Noor Coffee'));
    expect(within(summary).getByText('Unsaved changes')).toBeInTheDocument();
    // A different section stays clean.
    expect(within(screen.getByTestId('settings-section-details')).queryByText('Unsaved changes')).toBeNull();
  });

  it('shows the localized currency label in the summary and the field, never the wire code', async () => {
    const user = userEvent.setup();
    renderSettings();

    const summary = await screen.findByTestId('settings-section-currency');
    expect(summary).toHaveTextContent('Toman');
    expect(summary).not.toHaveTextContent('IRT');

    await openSection(user, 'currency');
    expect(screen.getByLabelText('Currency')).toHaveValue('Toman');
    expect(screen.getByTestId('settings-section-currency')).not.toHaveTextContent('IRT');
  });

  it('summarises how many shipping methods are active', async () => {
    mockRoutes['/api/v1/merchant/shipping-methods'] = [
      {
        id: '00000000-0000-4000-8000-000000000301',
        name: 'Express post',
        description: null,
        price: 85000,
        freeAboveAmount: null,
        isPayAtDestination: false,
        requiresAddress: true,
        estimatedDaysText: null,
        sortOrder: 0,
        isActive: true,
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000302',
        name: 'Retired courier',
        description: null,
        price: 0,
        freeAboveAmount: null,
        isPayAtDestination: false,
        requiresAddress: true,
        estimatedDaysText: null,
        sortOrder: 1,
        isActive: false,
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ];
    const user = userEvent.setup();
    renderSettings();

    const summary = await screen.findByTestId('settings-section-shipping');
    // Wave 10 B-4 — the trailing live-status pill: «۳ روش فعال و ۲ پشتیبان» / "1 active, 1 backup".
    await waitFor(() => expect(summary).toHaveTextContent('1 active, 1 backup'));
    // The collapsed summary is the count, never the list itself.
    expect(summary).not.toHaveTextContent('Express post');

    await openSection(user, 'shipping');
    expect(screen.getByText('Express post')).toBeVisible();
  });

  /**
   * Wave 10 B-4 — the enable switch on a shipping card writes the same partial
   * PATCH the edit sheet uses, narrowed to `{ isActive }`.
   */
  it('toggles a shipping method with a partial isActive PATCH', async () => {
    const patchMock = vi.mocked(apiClient.PATCH);
    patchMock.mockReset();
    patchMock.mockResolvedValue({ data: null, response: new Response() } as never);
    const method = {
      id: '00000000-0000-4000-8000-000000000301',
      name: 'Express post',
      description: null,
      price: 85000,
      freeAboveAmount: null,
      isPayAtDestination: false,
      requiresAddress: true,
      estimatedDaysText: '2–4 business days',
      sortOrder: 0,
      isActive: true,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    };
    mockRoutes['/api/v1/merchant/shipping-methods'] = [method];

    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'shipping');

    // The delivery-time subtitle is its own line, the cost is one tabular money run.
    expect(screen.getByText('2–4 business days')).toBeVisible();
    expect(screen.getByText(formatMoney(85000, 'IRT', 'en'))).toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: 'Active in storefront — Express post' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveClass('min-h-11', 'min-w-11');

    await user.click(toggle);

    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith('/api/v1/merchant/shipping-methods/{id}', {
        params: { path: { id: method.id } },
        body: { isActive: false },
      }),
    );
  });

  it('keeps the affected section open when client-side validation fails', async () => {
    const user = userEvent.setup();
    renderSettings();

    const details = await openSection(user, 'details');
    await user.type(screen.getByLabelText('Support phone'), 'abc');
    // Collapse right before submitting: only the validation path can open it again, so
    // the assertion below fails if the error is ever left inside a closed section.
    await user.click(screen.getByTestId('settings-section-details'));
    expect(details.open).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findAllByText('Enter a valid phone number.')).not.toHaveLength(0);
    expect(screen.getAllByText('Enter a valid phone number.').at(0)).toBeVisible();
    expect(details.open).toBe(true);
    expect(putMock).not.toHaveBeenCalled();
  });

  it('re-opens the section when the server rejects the save after the merchant collapsed it', async () => {
    const user = userEvent.setup();
    renderSettings();

    const details = await openSection(user, 'details');
    let rejectSave: (error: Error) => void = () => {};
    putMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        }) as never,
    );

    await user.type(screen.getByLabelText('Short shop bio'), 'Specialty coffee');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    // Collapse while the request is in flight: the error banner is now hidden.
    await user.click(screen.getByTestId('settings-section-details'));
    expect(details.open).toBe(false);

    await act(async () => {
      rejectSave(new Error('rejected'));
    });

    // The imperative reopen makes the failure visible instead of silent.
    await waitFor(() => expect(details.open).toBe(true));
    expect(
      await screen.findByText('We could not reach the server. Please try again.'),
    ).toBeVisible();
  });

  it('re-opens the branding section when the upload fails while it is collapsed', async () => {
    uploadLogoMock.mockResolvedValueOnce({ error: { status: 500, code: 'upload_failed' } });
    const user = userEvent.setup();
    renderSettings();

    const summary = await screen.findByTestId('settings-section-branding');
    const details = summary.closest('details') as HTMLDetailsElement;
    // Every section starts collapsed, so the upload is fired from a closed section.
    expect(details.open).toBe(false);

    await user.upload(
      screen.getByLabelText('Upload logo') as HTMLInputElement,
      new File(['logo'], 'logo.png', { type: 'image/png' }),
    );

    // The failure banner only exists inside this section; it must open to show it.
    await waitFor(() => expect(details.open).toBe(true));
    expect(await screen.findByText('Upload failed. Please try again.')).toBeVisible();
    expect(uploadLogoMock).toHaveBeenCalledTimes(1);
  });

  it('resets the logo picker on open, never while the upload reads the File', async () => {
    uploadLogoMock.mockResolvedValue({ data: shopProfile });
    const user = userEvent.setup();
    renderSettings();

    const summary = await screen.findByTestId('settings-section-branding');
    const details = summary.closest('details') as HTMLDetailsElement;
    if (!details.open) {
      await user.click(summary);
    }

    const input = screen.getByLabelText('Upload logo') as HTMLInputElement;
    const writes: string[] = [];
    let value = '';
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => value,
      set: (next: string) => {
        writes.push(next);
        value = next;
      },
    });

    fireEvent.change(input, {
      target: { files: [new File(['logo'], 'logo.png', { type: 'image/png' })] },
    });

    // Android WebView: a reset here invalidated the picker URI the handler reads.
    expect(writes).toEqual([]);
    await waitFor(() => expect(uploadLogoMock).toHaveBeenCalledTimes(1));

    fireEvent.click(input);
    expect(writes).toEqual(['']);
  });
  /**
   * v0.5.0 item 2 — the legacy free-text seller channel is gone from the profile
   * section. The unified `<ChannelConnectionPanel>` (its own section) owns the link,
   * so the profile PATCH must simply not carry the old field: leaving it out keeps
   * the stored value intact instead of overwriting it with a stale draft.
   */
  it('no longer renders the legacy seller-channel field and omits it from the profile PATCH', async () => {
    mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, telegramChannel: '@noor_updates' };
    const patchMock = vi.mocked(apiClient.PATCH);
    patchMock.mockReset().mockResolvedValue({ data: shopProfile, response: new Response() } as never);
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'profile');

    expect(screen.queryByLabelText('Seller Telegram channel link or ID')).not.toBeInTheDocument();
    expect(document.querySelector('#settings-shop-channel')).toBeNull();

    // The profile submit is `disabled={!dirty}`, so make the only editable field
    // dirty first; otherwise the click never reaches the mutation and the
    // assertion below would pass on zero calls.
    const nameInput = screen.getByLabelText('Shop name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Noor Gallery HQ');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    // Deep equality on the request init: the body holds exactly these two keys, so
    // the retired `telegramChannel` field is absent (the stored link survives)
    // rather than being sent as an explicit `null`.
    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith('/api/v1/merchant/shop', {
        body: { name: 'Noor Gallery HQ', defaultLanguage: 'fa' },
      }),
    );
  });


  it('renders a 3-row textarea that keeps the label, id and cap', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [setting('shop_address', 'Tehran, Valiasr St.')];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    const address = screen.getByLabelText('Shop address');
    expect(address.tagName).toBe('TEXTAREA');
    expect(address).toHaveAttribute('rows', '3');
    expect(address).toHaveAttribute('id', 'setting-shop-address');
    expect(address).toHaveAttribute('maxlength', '300');
    expect(address).toHaveValue('Tehran, Valiasr St.');
  });
});

describe('multi-value contact channels (W7-1)', () => {
  it('loads every stored value of a channel list and renders one row each', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_phones', ['+989121110001', '+989121110002']),
      setting('support_phone', '+989121110001'),
      setting('support_emails', ['sales@noor.example', 'support@noor.example']),
      setting('telegram_channels', ['noor_channel', 'noor_offers']),
      setting('instagram_profiles', ['noor.gallery', 'noor.cafe']),
      setting('websites', ['https://noor.example', 'https://shop.noor.example']),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    expect(screen.getAllByLabelText(/^Support phone/)).toHaveLength(2);
    expect(screen.getByLabelText('Support phone')).toHaveValue('+989121110001');
    expect(screen.getByLabelText('Support phone 2')).toHaveValue('+989121110002');
    // Machine values stay LTR whatever the page direction is.
    expect(screen.getByLabelText('Support phone 2')).toHaveAttribute('dir', 'ltr');
    expect(screen.getAllByLabelText(/^Support email/)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^Shop Telegram channel/)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^Instagram/)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^Website/)).toHaveLength(2);

    // Row 1 can never be deleted; every extra row has its own destructive button.
    // All five channel groups carry a second row here, so five «Delete 2» controls
    // exist and the first (support phone, first in the descriptor list) is usable.
    expect(screen.queryByRole('button', { name: 'Delete 1' })).toBeNull();
    const secondRowDeletes = screen.getAllByRole('button', { name: 'Delete 2' });
    expect(secondRowDeletes).toHaveLength(5);
    expect(secondRowDeletes[0]).toBeEnabled();
  });

  it('adds rows up to five, then disables the button and shows the max hint', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    expect(screen.getAllByLabelText(/^Support phone/)).toHaveLength(1);
    const add = screen.getByRole('button', { name: 'Add Support phone' });
    for (let index = 0; index < 4; index += 1) {
      await user.click(add);
    }

    expect(screen.getAllByLabelText(/^Support phone/)).toHaveLength(5);
    expect(add).toBeDisabled();
    expect(screen.getByText('You can add up to 5 values.')).toBeVisible();
  });

  it('deletes an extra row and saves the JSON array plus the mirrored legacy scalar', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_phones', ['+989121110001', '+989121110002']),
      setting('support_phone', '+989121110001'),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await user.click(screen.getByRole('button', { name: 'Delete 2' }));
    expect(screen.getAllByLabelText(/^Support phone/)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    const saved = savedSettings();
    expect(JSON.parse(saved['support_phones'] ?? '')).toEqual(['+989121110001']);
    expect(JSON.parse(saved['support_phone'] ?? '')).toBe('+989121110001');
    // An untouched channel writes nothing at all (no empty array, no empty scalar).
    expect(saved).not.toHaveProperty('support_emails');
    expect(saved).not.toHaveProperty('support_email');
  });

  it('drops blank rows before assembling the array and mirrors item 1', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await user.type(screen.getByLabelText('Support email'), 'sales@noor.example');
    await user.click(screen.getByRole('button', { name: 'Add Support email' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    const saved = savedSettings();
    // The blank second row never becomes the first entry of the stored list.
    expect(JSON.parse(saved['support_emails'] ?? '')).toEqual(['sales@noor.example']);
    expect(JSON.parse(saved['support_email'] ?? '')).toBe('sales@noor.example');
  });

  it('omits both keys when every row of a channel is empty', async () => {
    mockRoutes['/api/v1/merchant/settings'] = [
      setting('support_phones', ['+989121110001']),
      setting('support_phone', '+989121110001'),
    ];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    // Clearing row 1 is the only "delete" a single-row channel has; it must not write [].
    await user.clear(screen.getByLabelText('Support phone'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    const saved = savedSettings();
    expect(saved).not.toHaveProperty('support_phones');
    expect(saved).not.toHaveProperty('support_phone');
  });

  it('normalises channels, Instagram handles and websites before writing them', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await user.type(screen.getByLabelText('Shop Telegram channel'), '@noor_channel');
    await user.type(screen.getByLabelText('Instagram'), '@noor.gallery/');
    await user.type(screen.getByLabelText('Website'), 'https://noor.example');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    const saved = savedSettings();
    expect(JSON.parse(saved['telegram_channels'] ?? '')).toEqual(['noor_channel']);
    expect(JSON.parse(saved['telegram_channel'] ?? '')).toBe('noor_channel');
    expect(JSON.parse(saved['instagram_profiles'] ?? '')).toEqual(['noor.gallery']);
    expect(JSON.parse(saved['websites'] ?? '')).toEqual(['https://noor.example']);
  });

  it('drops an over-cap stored website instead of re-submitting it', async () => {
    // 320 characters: over the 300-char cap the backend applies per contact entry.
    const overCap = `https://noor.example/${'a'.repeat(300)}`;
    mockRoutes['/api/v1/merchant/settings'] = [setting('websites', [overCap])];
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    // The hand-edited value never reaches the field, so it cannot be re-submitted.
    expect(screen.getAllByLabelText(/^Website/)).toHaveLength(1);
    expect(screen.getByLabelText('Website')).toHaveValue('');

    // Dirty another field so Save is enabled, then confirm the section still saves.
    await user.type(screen.getByLabelText('Shop Telegram channel'), '@noor_channel');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));

    const saved = savedSettings();
    expect(saved).not.toHaveProperty('websites');
    expect(saved).not.toHaveProperty('website');
    expect(JSON.parse(saved['telegram_channels'] ?? '')).toEqual(['noor_channel']);
  });

  it('reserves the five plural keys so a custom field cannot shadow them', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'details');

    await user.click(screen.getByRole('button', { name: 'Advanced custom settings' }));
    await user.click(screen.getByRole('button', { name: 'Add custom field' }));
    await user.type(screen.getByLabelText('Field name'), 'support_phones');
    await user.type(screen.getByLabelText('Value'), 'plus989121110001');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Field names must be unique.')).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('v0.6.0 — the appearance section toggles the palette without saving anything', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'appearance');

    expect(
      screen.getByText('Applies to this device only — nothing is saved to your shop or shown to customers.'),
    ).toBeVisible();

    const toggle = screen.getByRole('switch', { name: 'Colorblind-safe palette' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.dataset.a11yPalette).toBe('colorblind');
    expect(window.localStorage.getItem('a11y_palette')).toBe('colorblind');
    // A device preference, not a shop draft: nothing becomes dirty, Save stays
    // disabled and no request is sent.
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(putMock).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(document.documentElement.hasAttribute('data-a11y-palette')).toBe(false);
    expect(putMock).not.toHaveBeenCalled();
  });
});
