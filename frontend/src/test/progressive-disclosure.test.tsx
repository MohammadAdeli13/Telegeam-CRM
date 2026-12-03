import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { AuthPage } from '@/features/auth/AuthPage';
import { OnboardingPage } from '@/features/auth/OnboardingPage';
import { clearSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storageKeys } from './helpers/storage-keys';

/**
 * Wave 3E — ADR-0004 §3.8 progressive disclosure on the auth/onboarding forms.
 *
 * The secondary fields (default language + currency on onboarding, the storefront
 * lookup and the dev sign-in on /auth) live in a «تنظیمات پیشرفته» region that is
 * collapsed by default, toggles through `aria-expanded`, and whose state is never
 * persisted. The primary submit keeps working without opening it.
 */
const { postMock } = vi.hoisted(() => ({
  // One shape serves both `POST /merchants` (needs `id`) and `POST /auth/switch-tenant`
  // (needs a session with a `tenants` array) so the post-submit refresh never sees a
  // partial session.
  postMock: vi.fn(async (_path: string, _options?: unknown) => ({
    data: {
      id: 'new-shop',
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
      tenants: [],
      activeTenant: null,
    },
    response: new Response(),
  })),
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async () => ({ data: null, response: new Response() })),
      POST: postMock,
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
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

function renderRoute(ui: ReactElement) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>{ui}</MemoryRouter>
    </AppProviders>,
  );
}

function disclosure(name = 'تنظیمات پیشرفته') {
  const toggle = screen.getByRole('button', { name });
  const regionId = toggle.getAttribute('aria-controls');
  expect(regionId).toBeTruthy();
  const region = document.getElementById(regionId ?? '');
  expect(region).not.toBeNull();
  expect(region).toHaveAttribute('role', 'region');
  return { toggle, region: region as HTMLElement };
}

describe('ADR-0004 §3.8 disclosure on the onboarding form', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    postMock.mockClear();
  });

  afterEach(() => {
    clearSession();
  });

  it('starts collapsed, keeps the primary fields visible and the secondary ones hidden', () => {
    renderRoute(<OnboardingPage />);

    const { toggle, region } = disclosure();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(region).not.toBeVisible();

    expect(screen.getByLabelText('نام فروشگاه')).toBeVisible();
    expect(screen.getByLabelText('آدرس فروشگاه')).toBeVisible();
    expect(screen.getByLabelText('زبان پیش‌فرض')).not.toBeVisible();
    expect(screen.getByLabelText('واحد پول')).not.toBeVisible();
  });

  it('applies the ADR §3.8 matrix to the onboarding inputs', () => {
    renderRoute(<OnboardingPage />);

    const name = screen.getByLabelText('نام فروشگاه');
    expect(name).toHaveAttribute('inputmode', 'text');
    expect(name).toHaveAttribute('autocomplete', 'off');

    // The shop address is a machine identifier: Latin, unautocapitalised, unspellchecked.
    const slug = screen.getByLabelText('آدرس فروشگاه');
    expect(slug).toHaveAttribute('dir', 'ltr');
    expect(slug).toHaveAttribute('inputmode', 'text');
    expect(slug).toHaveAttribute('autocomplete', 'off');
    expect(slug).toHaveAttribute('autocapitalize', 'none');
    expect(slug).toHaveAttribute('spellcheck', 'false');
  });

  it('expands on click and submits with the defaults while still collapsed', async () => {
    const user = userEvent.setup();
    renderRoute(<OnboardingPage />);

    const { toggle } = disclosure();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('زبان پیش‌فرض')).toBeVisible();

    await user.type(screen.getByLabelText('نام فروشگاه'), 'گالری نور');
    await user.type(screen.getByLabelText('آدرس فروشگاه'), 'noor-gallery');
    await user.click(screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' }));

    await waitFor(() => expect(postMock.mock.calls.length).toBeGreaterThanOrEqual(1));
    const createCall = postMock.mock.calls.find(([path]) => path === '/api/v1/merchants');
    expect(createCall).toBeDefined();
    expect(createCall?.[1]).toMatchObject({
      body: {
        name: 'گالری نور',
        slug: 'noor-gallery',
        defaultLanguage: 'fa',
        currency: 'IRT',
      },
    });
  });
});

describe('ADR-0004 §3.8 disclosure on the auth page', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
  });

  afterEach(() => {
    clearSession();
  });

  it('keeps the secondary entry points collapsed and reachable through the toggle', async () => {
    const user = userEvent.setup();
    renderRoute(<AuthPage />);

    const { toggle, region } = disclosure();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(region).not.toBeVisible();

    // The primary action (sign in with Telegram) is never behind the disclosure.
    expect(screen.getByText('ورود با تلگرام')).toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const shopSlug = screen.getByLabelText('آدرس فروشگاه');
    expect(shopSlug).toBeVisible();
    expect(shopSlug).toHaveAttribute('dir', 'ltr');
    expect(shopSlug).toHaveAttribute('autocomplete', 'off');
    expect(shopSlug).toHaveAttribute('autocapitalize', 'none');
    expect(shopSlug).toHaveAttribute('spellcheck', 'false');

    // The disclosure state is local UI state only — no storage key of its own.
    // L-4 legitimately persists the theme pair in `localStorage`.
    expect(
      storageKeys(window.localStorage).filter((key) => !key.startsWith('telegram-crm:theme')),
    ).toEqual([]);
  });
});
