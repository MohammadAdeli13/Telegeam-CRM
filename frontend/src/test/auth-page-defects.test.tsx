import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { AuthPage } from '@/features/auth/AuthPage';
import { OnboardingPage } from '@/features/auth/OnboardingPage';
import { clearSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Chunk 1 — the three owner-reported `/auth` defects, locked with user-facing tests.
 *
 * (a) the tagline must wrap (two lines allowed) instead of truncating at 375 px;
 * (b) the sign-in icon carries `rtl:rotate-180` so it mirrors in Persian;
 * (c) auth failures render localized copy and the raw server detail only ever
 *     reaches `data-error-detail` — no English prose in the Persian UI.
 *
 * Queries go through roles/labels/text, never class names, except for the two
 * presentation contracts (a) and (b) which ARE class contracts.
 */
const { postMock } = vi.hoisted(() => ({
  postMock: vi.fn(async (path: string) => {
    if (path === '/api/v1/auth/telegram') {
      return {
        data: undefined,
        error: { code: 'telegram_auth_required', detail: 'initData hash is invalid' },
        response: new Response(null, { status: 401 }),
      };
    }
    if (path === '/api/v1/merchants') {
      return {
        data: undefined,
        error: { code: 'slug_taken', detail: 'slug already exists' },
        response: new Response(null, { status: 409 }),
      };
    }
    return { data: null, response: new Response() };
  }),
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

const telegramWithInitData = {
  inTelegram: true,
  initDataRaw: 'query_id=AAH&auth_date=1733000000&hash=mock',
  startParam: null,
  colorScheme: 'light' as const,
  userLanguageCode: 'fa',
};

const telegramOutside = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'light' as const,
  userLanguageCode: 'fa',
};

function renderAuth() {
  return render(
    <AppProviders telegram={telegramWithInitData}>
      <MemoryRouter>
        <AuthPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderOnboarding() {
  return render(
    <AppProviders telegram={telegramOutside}>
      <MemoryRouter>
        <OnboardingPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  clearSession();
  setAppLanguage('fa');
  postMock.mockClear();
});

afterEach(() => {
  clearSession();
});

describe('/auth — localized authentication errors (defect c)', () => {
  it('shows Persian copy and keeps the raw server detail in data-error-detail', async () => {
    renderAuth();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('ورود با تلگرام انجام نشد.');
    // The raw English problem string must never be visible copy…
    expect(alert.textContent).not.toContain('invalid');
    expect(alert.textContent).not.toMatch(/[A-Za-z]{4,}/);
    // …it is diagnostics only.
    expect(alert).toHaveAttribute('data-error-detail', 'initData hash is invalid');
  });

  it('re-translates the banner when the user switches language', async () => {
    const user = userEvent.setup();
    renderAuth();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('ورود با تلگرام انجام نشد.');

    await user.click(screen.getByRole('button', { name: 'تغییر زبان' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Sign-in with Telegram failed.');
    });
    expect(screen.getByRole('alert')).toHaveAttribute(
      'data-error-detail',
      'initData hash is invalid',
    );
  });
});

describe('/auth — Persian sign-in icon mirrors (defect b)', () => {
  it('renders the LogIn icon with rtl:rotate-180 inside the CTA', async () => {
    renderAuth();
    // Wait for the failed sign-in to settle, then the CTA is on screen.
    await screen.findByRole('alert');

    const cta = screen.getByRole('button', { name: 'ورود با حساب تلگرام' });
    const icon = cta.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass('rtl:rotate-180');
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
  });
});

describe('/auth — subtitle never truncates (defect a)', () => {
  /**
   * Geometry is proven by the harness, not here: `scripts/ui-visual-audit.mjs`
   * measures the 375 px clause box (clientHeight === scrollHeight, no clamp
   * applied) and its readback precondition now only counts *rendered* nodes.
   * jsdom has no layout, so this test locks the two things a DOM assertion can
   * honestly lock: the exact copy and the absence of the truncating utility.
   */
  it('renders the full locale string with no truncate class, in Persian and English', async () => {
    const user = userEvent.setup();
    renderAuth();

    const fa = screen.getByText('فروشگاه و سفارش‌هایتان، یک‌جا');
    // Full copy, character for character — a 3-line string would still be
    // "line-clamp-2" but the text would no longer match the locale.
    expect(fa.textContent).toBe(i18n.t('app.tagline'));
    expect(fa).toHaveClass('line-clamp-2');
    expect(fa).not.toHaveClass('truncate');
    expect(fa).not.toHaveClass('line-clamp-1');
    expect(fa.className).not.toMatch(/\btruncate\b/);

    await user.click(screen.getByRole('button', { name: 'تغییر زبان' }));

    const en = await screen.findByText('Manage your Telegram shop and orders');
    expect(en.textContent).toBe(i18n.t('app.tagline'));
    expect(en).toHaveClass('line-clamp-2');
    expect(en).not.toHaveClass('truncate');
    expect(en).not.toHaveClass('line-clamp-1');
    expect(en.className).not.toMatch(/\btruncate\b/);
  });
});

describe('/onboarding — server errors are localized, detail is diagnostic', () => {
  it('maps slug_taken to Persian copy and exposes the raw detail only as data', async () => {
    const user = userEvent.setup();
    renderOnboarding();

    await user.type(screen.getByLabelText('نام فروشگاه'), 'گالری نور');
    await user.type(screen.getByLabelText('آدرس فروشگاه'), 'noor-gallery');
    await user.click(screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' }));

    const alert = await screen.findByRole('alert');
    // L-3 — `/onboarding` now renders the single canonical `errors.slug_taken`.
    expect(alert).toHaveTextContent('این نشانی قبلاً استفاده شده است.');
    expect(alert.textContent).not.toContain('already exists');
    expect(alert).toHaveAttribute('data-error-detail', 'slug already exists');
  });
});
