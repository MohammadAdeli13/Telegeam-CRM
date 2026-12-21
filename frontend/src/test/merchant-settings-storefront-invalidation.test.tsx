import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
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
 * W3-5 — the settings save also refreshes the buyer's cached storefront shop.
 *
 * `store_bio`, `support_telegram`, `shipping_note` and the custom rows are the
 * data the About page renders, so a successful `PUT /merchant/settings` must
 * invalidate `['storefront-shop', slug]` — otherwise the buyer keeps seeing the
 * old About page until the 5-minute stale time expires.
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
const SHOP_SLUG = 'noor-gallery';

const shopProfile = {
  id: TENANT_ID,
  slug: SHOP_SLUG,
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
  miniAppUrl: null,
};

const tenant = {
  id: TENANT_ID,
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

const putMock = vi.mocked(apiClient.PUT);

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
  vi.restoreAllMocks();
  clearSession();
});

/** W7-2 — the settings sections are collapsed `<details>`; open the one under test. */
async function openSection(user: ReturnType<typeof userEvent.setup>, id: string) {
  const summary = await screen.findByTestId(`settings-section-${id}`);
  const details = summary.closest('details') as HTMLDetailsElement;
  if (!details.open) {
    await user.click(summary);
  }
  expect(details.open).toBe(true);
  return details;
}

describe('MerchantSettingsPage — storefront cache invalidation (W3-5)', () => {
  it('invalidates [storefront-shop, slug] after a successful settings save', async () => {
    const user = userEvent.setup();
    const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');

    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <MerchantSettingsPage />
        </MemoryRouter>
      </AppProviders>,
    );

    await openSection(user, 'details');
    const bio = await screen.findByLabelText('Short shop bio');
    await user.type(bio, 'قهوه تازه از سال ۱۳۹۸.');
    await user.click(within(bio.closest('form') as HTMLFormElement).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['storefront-shop', SHOP_SLUG],
      }),
    );
    // The merchant's own settings cache is still invalidated as before.
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ['merchant', TENANT_ID, 'settings'],
    });
  });
});
