import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantSettingsPage } from '@/features/merchant/MerchantSettingsPage';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * UX-01 (ADR-0004 §3.3.1/§3.4): the currency change flow is a real `BottomSheet`,
 * not an inline card. This suite asserts the page-level wiring — the trigger, the
 * dialog semantics, the overlay mechanics the sheet inherits from the shared arbiter,
 * and that the retired inline block and its floating «بستن» button are gone.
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
  enableCardToCard: false,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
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
        miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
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
      miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
      permissions: [],
        accessExpiresAtUtc: null,
        isExpired: false,
    },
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

/** W7-2 — the settings sections are collapsed `<details>`; open the currency one first. */
async function openCurrencySection(user: ReturnType<typeof userEvent.setup>) {
  const summary = await screen.findByTestId('settings-section-currency');
  const details = summary.closest('details') as HTMLDetailsElement;
  if (!details.open) {
    await user.click(summary);
  }
  expect(details.open).toBe(true);
  return details;
}

async function openCurrencySheet(user: ReturnType<typeof userEvent.setup>) {
  await openCurrencySection(user);
  const trigger = await screen.findByRole('button', { name: 'Change currency' });
  await user.click(trigger);
  return screen.getByRole('dialog', { name: 'Change shop currency' });
}

function pageText(): string {
  return document.body.textContent ?? '';
}

describe('currency change as a BottomSheet (UX-01)', () => {
  beforeEach(() => {
    setAppLanguage('en');
    mockRoutes['/api/v1/merchant/shop'] = shopProfile;
    mockRoutes['/api/v1/merchant/shipping-methods'] = [];
    mockRoutes['/api/v1/merchant/settings'] = [];
    seedMerchantSession();
  });

  afterEach(() => {
    clearSession();
    document.documentElement.style.overflow = '';
    document.body.style.overscrollBehavior = '';
  });

  it('opens from the settings CTA as a labelled modal dialog', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openCurrencySection(user);

    const trigger = await screen.findByRole('button', { name: 'Change currency' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');

    await user.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Change shop currency' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription(
      /Changing the currency converts every product and shipping price/,
    );

    // Sheet geometry: tall variant + safe-area padding come from the shared primitive.
    expect(dialog.className).toContain('max-h-[85dvh]');
    expect(dialog.className).toMatch(/pb-\[max\((0\.5rem|0\.75rem),var\(--app-safe-bottom\)\)\]/);

    // The wizard is inside the sheet and nowhere else.
    expect(dialog).toContainElement(screen.getByLabelText('New currency'));
  });

  it('locks the background scroll while open and releases it on close', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openCurrencySheet(user);

    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(document.body.style.overscrollBehavior).toBe('contain');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.documentElement.style.overflow).toBe('');
    expect(document.body.style.overscrollBehavior).toBe('');
  });

  it('excludes the active currency from the target list', async () => {
    const user = userEvent.setup();
    renderSettings();
    await openCurrencySheet(user);

    const targetSelect = screen.getByLabelText('New currency');
    const optionValues = within(targetSelect)
      .getAllByRole('option')
      .map((option) => option.getAttribute('value'));

    expect(optionValues).toEqual(['', 'IRR', 'USD', 'EUR']);
    expect(optionValues).not.toContain('IRT');
    expect(screen.queryByRole('option', { name: 'Toman' })).toBeNull();
  });

  it('hides mode and rate until a different target is chosen, and never says Toman = Toman', async () => {
    const user = userEvent.setup();
    renderSettings();
    const dialog = await openCurrencySheet(user);

    expect(screen.getByLabelText('New currency')).toBeInTheDocument();
    expect(screen.queryByLabelText('Conversion mode')).toBeNull();
    expect(screen.queryByLabelText(/how many/)).toBeNull();
    expect(screen.queryByLabelText(/Rounding step/)).toBeNull();
    expect(pageText()).not.toMatch(/Toman = how many Toman/);
    expect(pageText()).not.toMatch(/چند تومان/);

    // A fixed-ratio pair gets a mode but still no exchange-rate field.
    await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    expect(screen.getByLabelText('Conversion mode')).toHaveValue('AutoFixedRatio');
    expect(screen.queryByLabelText(/how many/)).toBeNull();
    expect(pageText()).not.toMatch(/چند تومان/);

    // The custom-rate branch only exists with a valid, different target.
    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    expect(screen.getByLabelText('Conversion mode')).toHaveValue('CustomExchangeRate');
    expect(screen.getByLabelText('1 Toman = how many Dollar?')).toBeInTheDocument();

    expect(pageText()).toContain('1 Toman = how many Dollar?');
    expect(pageText()).not.toMatch(/Toman = how many Toman/);
    expect(pageText()).not.toMatch(/چند تومان/);
    // §3.1 — the option list and pair sentence never show a raw wire code.
    expect(dialog.textContent ?? '').not.toMatch(/\bIRT\b|\bUSD\b|\bIRR\b|\bEUR\b/);
  });

  it('closes on Escape and on a backdrop click', async () => {
    const user = userEvent.setup();
    renderSettings();

    await openCurrencySheet(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const dialog = await openCurrencySheet(user);
    const backdrop = dialog.parentElement;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLElement);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('removes the inline wizard block and its floating close button', async () => {
    const user = userEvent.setup();
    renderSettings();

    // Closed: the wizard is not mounted anywhere on the page.
    await openCurrencySection(user);
    await screen.findByRole('button', { name: 'Change currency' });
    expect(screen.queryByLabelText('New currency')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();

    const dialog = await openCurrencySheet(user);

    // Open: every close affordance belongs to the sheet (drag handle + X), and the
    // sheet title exists exactly once — no duplicated inline card header.
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    expect(closeButtons).toHaveLength(2);
    for (const button of closeButtons) {
      expect(dialog).toContainElement(button);
    }

    const titles = screen.getAllByRole('heading', { name: 'Change shop currency' });
    expect(titles).toHaveLength(1);
    expect(dialog).toContainElement(titles[0] as HTMLElement);
  });
});
