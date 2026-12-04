import { render, screen, waitFor } from '@testing-library/react';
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
 * W4-6 — a merchant-entered `Instagram ` used to be stored verbatim and then dropped by
 * the storefront projection, so `/s/:slug/about` never showed it. The key is now
 * normalized (`trim + lower-case`) and a key the projection could never publish is
 * refused *before* the PUT, with a visible reason instead of a silent loss.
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
  paymentExpiryMinutes: 60,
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

const putMock = vi.mocked(apiClient.PUT);

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/shop'] = shopProfile;
  mockRoutes['/api/v1/merchant/shipping-methods'] = [];
  mockRoutes['/api/v1/merchant/settings'] = [];
  seedMerchantSession();
  putMock.mockClear();
});

afterEach(() => {
  clearSession();
});

/** Opens the advanced rows and adds one empty key/value row. */
async function addCustomRow(
  user: ReturnType<typeof userEvent.setup>,
  key: string,
  value: string,
) {
  await user.click(await screen.findByRole('button', { name: 'Advanced custom settings' }));
  await user.click(screen.getByRole('button', { name: 'Add custom field' }));
  await user.type(screen.getByLabelText('Field name'), key);
  await user.type(screen.getByLabelText('Value'), value);
}

describe('merchant settings — custom field keys (W4-6)', () => {
  it('normalizes the key before saving so the storefront can publish it', async () => {
    const user = userEvent.setup();
    renderSettings();

    await addCustomRow(user, 'Instagram ', 'https://instagram.com/noor');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const [path, init] = putMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/settings');
    const body = (init as unknown as { body: { settings: Array<{ key: string; value: string }> } })
      .body;
    expect(body.settings).toEqual([
      { key: 'instagram', value: JSON.stringify('https://instagram.com/noor') },
    ]);
    expect(await screen.findByText('Changes saved.')).toBeInTheDocument();
  });

  it('refuses a reserved key instead of storing a field the storefront drops', async () => {
    const user = userEvent.setup();
    renderSettings();

    await addCustomRow(user, 'Internal_Notes', 'private');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'The storefront can never publish this field name. Use lower-case letters, digits, dot, dash or underscore (max 64 chars), and avoid reserved internal names.',
      ),
    ).toBeVisible();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('flags a method that ships without an address with the instant badge', async () => {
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

    expect(await screen.findByText('Digital delivery')).toBeVisible();
    expect(screen.getByText('Instant')).toBeVisible();
  });
});
