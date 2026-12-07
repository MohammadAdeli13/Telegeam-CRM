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
 * W2-1c / R7 — `showStockCount` is a draft field, not an immediate-save switch.
 *
 * It joins the existing checkout draft and leaves in the section's single
 * `PATCH /api/v1/merchant/shop` when Save is pressed, next to the other
 * booleans. Toggling alone must never hit the network.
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

const patchMock = vi.mocked(apiClient.PATCH);
const SWITCH_LABEL = 'Show exact stock count to customers';
const SAVE_LABEL = 'Save checkout settings';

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

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/shop'] = shopProfile;
  mockRoutes['/api/v1/merchant/shipping-methods'] = [];
  mockRoutes['/api/v1/merchant/settings'] = [];
  seedMerchantSession();
  patchMock.mockReset();
  patchMock.mockResolvedValue({
    data: { ...shopProfile, showStockCount: true },
    response: new Response(),
  } as never);
});

afterEach(() => {
  clearSession();
});

describe('showStockCount switch (R7 draft + single PATCH)', () => {
  it('hydrates from the server, exposes a >=44px switch and keeps its draft until Save', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'checkout');

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveClass('min-h-11');
    expect(toggle).toHaveClass('min-w-11');

    // The hint is the default/off vs on explanation, fully rendered.
    expect(
      screen.getByText(/When off \(the default\) the storefront only shows/),
    ).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    // Draft semantics: toggling alone must not save.
    expect(patchMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: SAVE_LABEL }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const [path, init] = patchMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/shop');
    const body = (init as unknown as { body: Record<string, unknown> }).body;
    expect(body.showStockCount).toBe(true);
    // Neighbouring booleans keep their current values in the same single PATCH.
    expect(body.requireOrderApproval).toBe(false);
    expect(body.enablePayOnDelivery).toBe(true);
    expect(body.enableCardToCard).toBe(false);
    expect(body.paymentExpiryMinutes).toBe(60);

    // Saved confirmation replaces the draft state, no second request.
    expect(
      await screen.findByText('Checkout and payment settings saved.'),
    ).toBeInTheDocument();
    expect(patchMock).toHaveBeenCalledTimes(1);
  });

  it('is keyboard operable: Space flips aria-checked', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openSection(user, 'checkout');

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    toggle.focus();
    expect(toggle).toHaveFocus();

    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('sends showStockCount:false when an opted-in shop turns it off', async () => {
    const user = userEvent.setup();
    mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, showStockCount: true };
    patchMock.mockResolvedValue({
      data: { ...shopProfile, showStockCount: false },
      response: new Response(),
    } as never);

    renderSettings();
    await openSection(user, 'checkout');

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: SAVE_LABEL }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> }).body;
    expect(body.showStockCount).toBe(false);
  });

  /**
   * v0.3.0-a1 §4.3 — `lowStockThreshold` is a draft number in the same checkout section and
   * the same single PATCH: 0…999 inclusive, `0` is a real value (it disables the badge) and
   * 1000 is refused client-side, before any request.
   */
  describe('low-stock threshold', () => {
    const THRESHOLD_LABEL = 'Low-stock warning threshold';

    it('hydrates from the shop and travels in the same PATCH', async () => {
      const user = userEvent.setup();
      mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, lowStockThreshold: 3 };
      renderSettings();
      await openSection(user, 'checkout');

      const field = await screen.findByLabelText(THRESHOLD_LABEL);
      expect(field).toHaveValue('3');
      expect(field).toHaveAttribute('inputmode', 'numeric');

      await user.clear(field);
      await user.type(field, '7');
      // Draft semantics: typing alone must not save.
      expect(patchMock).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: SAVE_LABEL }));

      await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
      const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
        .body;
      expect(body.lowStockThreshold).toBe(7);
      // The neighbouring fields keep their values in the same single request.
      expect(body.showStockCount).toBe(false);
      expect(body.paymentExpiryMinutes).toBe(60);
    });

    it('accepts 0, which disables the badge', async () => {
      const user = userEvent.setup();
      renderSettings();
      await openSection(user, 'checkout');

      const field = await screen.findByLabelText(THRESHOLD_LABEL);
      await user.clear(field);
      await user.type(field, '0');
      await user.click(screen.getByRole('button', { name: SAVE_LABEL }));

      await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
      const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
        .body;
      expect(body.lowStockThreshold).toBe(0);
    });

    it('rejects 1000 client-side without sending a request', async () => {
      const user = userEvent.setup();
      renderSettings();
      await openSection(user, 'checkout');

      const field = await screen.findByLabelText(THRESHOLD_LABEL);
      await user.clear(field);
      await user.type(field, '1000');
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Enter a number between 0 and 999.')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: SAVE_LABEL }));

      expect(
        await screen.findByText('Enter a number between 0 and 999.'),
      ).toBeInTheDocument();
      expect(patchMock).not.toHaveBeenCalled();
    });
  });
});
