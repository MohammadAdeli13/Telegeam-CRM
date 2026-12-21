import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { AuthPage } from '@/features/auth/AuthPage';
import { OnboardingPage } from '@/features/auth/OnboardingPage';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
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

/**
 * Wave 1 item 7 — the shop picker card. The rows and the create button used to sit
 * flush against the card edges, the slug was a centred `dir="ltr"` block, and the
 * dashboard link was bare text. These are DOM-level facts, not pixel geometry
 * (the 4-mode `ui:audit` on the `shell-auth-select-shop` fixture owns the box).
 */
const pickerTenant = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
};

const pickerSession: StoredSession = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants: [pickerTenant],
  activeTenant: pickerTenant,
};

describe('/auth — shop picker (Wave 1 item 7)', () => {
  it('aligns the slug at the card start and gives the dashboard link a button affordance', async () => {
    setSession(pickerSession);

    render(
      <AppProviders telegram={telegramOutside}>
        <MemoryRouter>
          <AuthPage />
        </MemoryRouter>
      </AppProviders>,
    );

    // The slug keeps LTR characters but is aligned at the card's start edge.
    const slug = await screen.findByText('noor-gallery');
    expect(slug.tagName).toBe('BDI');
    expect(slug).toHaveAttribute('dir', 'ltr');
    const slugBlock = slug.parentElement;
    expect(slugBlock).not.toBeNull();
    expect(slugBlock).toHaveClass('block');
    expect(slugBlock).toHaveClass('text-start');

    // The list and the create button live in a horizontally padded container.
    const list = slug.closest('ul');
    expect(list).not.toBeNull();
    expect(list?.parentElement?.className).toContain('px-4');

    // `بازگشت به داشبورد` is a bordered control with a direction-aware arrow.
    const backLink = screen.getByRole('link', { name: 'بازگشت به داشبورد' });
    expect(backLink.className).toContain('border');
    const backIcon = backLink.querySelector('svg');
    expect(backIcon).not.toBeNull();
    // RTL: "back" points toward the start line, so the arrow faces right.
    expect(backIcon?.querySelector('path')).toHaveAttribute('d', 'M14 17L19 12L14 7M19 12H5');
  });

  it('renders localized staff-expired feedback after a tenant switch fails', async () => {
    const otherTenant = { ...pickerTenant, id: '33333333-3333-4333-8333-333333333333', name: 'فروشگاه دوم' };
    setSession({ ...pickerSession, tenants: [pickerTenant, otherTenant] });
    postMock.mockImplementationOnce(async () => ({
      data: undefined,
      error: { code: 'staff_access_expired', detail: 'access expired in backend' },
      response: new Response(null, { status: 403 }),
    }));
    const user = userEvent.setup();

    render(
      <AppProviders telegram={telegramOutside}>
        <MemoryRouter>
          <AuthPage />
        </MemoryRouter>
      </AppProviders>,
    );

    await user.click(await screen.findByRole('button', { name: /فروشگاه دوم/ }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'دسترسی شما به این فروشگاه منقضی شده است. از مالک فروشگاه بخواهید دسترسی را تمدید کند یا فروشگاه دیگری انتخاب کنید.',
    );
    expect(alert.textContent).not.toContain('access expired in backend');
  });

  it('keeps the shop name alone on the start line and stacks the status badges at the end', async () => {
    setSession(pickerSession);

    render(
      <AppProviders telegram={telegramOutside}>
        <MemoryRouter>
          <AuthPage />
        </MemoryRouter>
      </AppProviders>,
    );

    // Wave 2 item 5: the row is still the ≥44 px target the e2e locator clicks.
    const row = await screen.findByRole('button', { name: /نور گالری/ });
    expect(row.className).toContain('min-h-14');

    // No badge sits inline with the name any more: the name's own line is just the name.
    const name = screen.getByText('نور گالری');
    expect(within(name.parentElement as HTMLElement).queryByText('فعال')).toBeNull();

    // The «فعال» badge and the role badge stack in an end-aligned column.
    const activeBadge = screen.getByText('فعال');
    const statusColumn = activeBadge.parentElement as HTMLElement;
    expect(statusColumn.className).toContain('flex-col');
    expect(statusColumn.className).toContain('items-end');
    expect(within(statusColumn).getByText('مالک فروشگاه')).toBeInTheDocument();

    // The column is the row's end-side cell, followed by the direction-aware arrow.
    const endSide = statusColumn.parentElement as HTMLElement;
    expect(endSide.className).toContain('shrink-0');
    const arrow = endSide.querySelector('svg');
    expect(arrow).not.toBeNull();
    expect(arrow?.querySelector('path')).toHaveAttribute('d', 'M10 7L5 12L10 17M5 12H19');
  });
});
