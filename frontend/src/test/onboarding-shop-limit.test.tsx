import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { OnboardingPage } from '@/features/auth/OnboardingPage';
import { problemMessage } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession, type TenantSummary } from '@/shared/api/session';
import '@/shared/lib/i18n';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';

/**
 * docs/requests/fix-shop-creation-and-limit-2026-12.md — `/onboarding` must stop
 * collapsing every rejected `POST /api/v1/merchants` into the network sentence.
 *
 * Four owner-visible contracts are pinned here, all through role/label/text:
 * (i)   the slug is lowercased while typing *and* in the submitted body;
 * (ii)  coded failures render their own sentence (409 `slug_taken`, the new
 *       `shop_limit_reached`, 403 `tenant_isolation_violation`) and a 400 names
 *       the field it rejected — none of them shows «ارتباط برقرار نشد»;
 * (iii) only a `fetch` that actually rejects produces the network sentence;
 * (iv)  ten owned shops show the cap notice and disable the create button
 *       (staff memberships do not consume a slot).
 */
const NETWORK_COPY = 'ارتباط برقرار نشد. یک بار دیگر امتحان کنید.';
const SLUG_TAKEN_COPY = 'این نشانی قبلاً استفاده شده است.';
const LIMIT_COPY = 'هر حساب تلگرام حداکثر می‌تواند ۱۰ فروشگاه بسازد.';
const LIMIT_COPY_EN = 'Each Telegram account can create up to 10 shops.';
const LIMIT_NOTICE_COPY = '۱۰ فروشگاه ساخته‌اید؛ ساخت فروشگاه جدید ممکن نیست.';
const TENANT_ISOLATION_COPY = 'دسترسی به این فروشگاه مجاز نیست.';
const VALIDATION_SLUG_COPY =
  'آدرس باید بین ۳ تا ۴۰ کاراکتر و شامل حروف کوچک انگلیسی، عدد یا خط تیره باشد.';

const SHOP_ID = '33333333-3333-4333-8333-333333333301';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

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

const outsideTelegram = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'light' as const,
  userLanguageCode: 'fa',
};

function tenant(index: number, role = 'MerchantOwner'): TenantSummary {
  const slug = `shop-${index}`;
  return {
    id: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`,
    slug,
    name: `فروشگاه ${index}`,
    role,
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: `https://t.me/audit_bot/${slug}`,
    permissions: [],
    accessExpiresAtUtc: null,
    isExpired: false,
  };
}

function sessionFor(tenants: TenantSummary[]): StoredSession {
  return {
    accessToken: 'header.payload.signature-for-tests',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      telegramUserId: 100000001,
      username: 'audit_bot',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants,
    activeTenant: tenants.at(0) ?? null,
  };
}

function renderOnboarding() {
  return render(
    <AppProviders telegram={outsideTelegram}>
      <MemoryRouter>
        <OnboardingPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

async function fillAndSubmit(name: string, slug: string) {
  const user = userEvent.setup();
  renderOnboarding();

  await user.type(screen.getByLabelText('نام فروشگاه'), name);
  await user.type(screen.getByLabelText('آدرس فروشگاه'), slug);
  await user.click(screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' }));

  return user;
}

beforeEach(() => {
  clearSession();
  setAppLanguage('fa');
  postMock.mockReset();
});

afterEach(() => {
  clearSession();
});

describe('/onboarding — slug is normalised to lowercase', () => {
  it('normalises an uppercase slug on input, in the field and in the submitted body', async () => {
    // Success path: the shop is created, then the session switches to it.
    postMock.mockImplementation(async (path: string) => {
      if (path === '/api/v1/merchants') {
        return { data: { id: SHOP_ID }, response: new Response(null, { status: 201 }) };
      }
      return {
        data: {
          accessToken: 'next.token.value',
          expiresAt: '2099-01-01T00:00:00Z',
          user: sessionFor([]).user,
          tenants: [tenant(1, 'MerchantOwner')],
          activeTenant: null,
        },
        response: new Response(),
      };
    });

    const user = userEvent.setup();
    renderOnboarding();

    const slug = screen.getByLabelText('آدرس فروشگاه');
    expect(slug).toHaveAttribute('dir', 'ltr');
    expect(slug).toHaveAttribute('autocorrect', 'off');
    expect(slug).toHaveAttribute('autocapitalize', 'none');
    expect(slug).toHaveAttribute('spellcheck', 'false');

    await user.type(screen.getByLabelText('نام فروشگاه'), 'گالری نور');
    await user.type(slug, 'Test');

    // The visible field already shows the normalised value…
    expect(slug).toHaveValue('test');

    await user.click(screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' }));

    // …and that is exactly what reaches the API.
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(postMock).toHaveBeenCalledWith(
      '/api/v1/merchants',
      expect.objectContaining({
        body: expect.objectContaining({ slug: 'test', name: 'گالری نور' }),
      }),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('still rejects a slug the schema cannot repair, with the localized message', async () => {
    const user = userEvent.setup();
    renderOnboarding();

    await user.type(screen.getByLabelText('نام فروشگاه'), 'گالری نور');
    await user.type(screen.getByLabelText('آدرس فروشگاه'), 'ab');
    await user.click(screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' }));

    expect(await screen.findByText(VALIDATION_SLUG_COPY)).toBeVisible();
    expect(postMock).not.toHaveBeenCalled();
  });
});

describe('/onboarding — every rejection shows its own sentence', () => {
  const codedFailures: Array<[string, number, string]> = [
    ['slug_taken', 409, SLUG_TAKEN_COPY],
    ['shop_limit_reached', 409, LIMIT_COPY],
    ['tenant_isolation_violation', 403, TENANT_ISOLATION_COPY],
  ];

  it.each(codedFailures)(
    'shows the code-specific message for %s (%i), never the network sentence',
    async (code, status, copy) => {
      postMock.mockResolvedValue({
        data: undefined,
        error: { code, detail: `raw ${code} detail` },
        response: new Response(null, { status }),
      });

      await fillAndSubmit('گالری نور', 'noor-gallery');

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(copy);
      expect(alert).not.toHaveTextContent(NETWORK_COPY);
      // The raw English problem detail stays diagnostic-only.
      expect(alert).toHaveAttribute('data-error-detail', `raw ${code} detail`);
    },
  );

  it('maps a 400 validation problem onto the field it rejected', async () => {
    postMock.mockResolvedValue({
      data: undefined,
      error: {
        title: 'One or more validation errors occurred.',
        status: 400,
        errors: { Slug: ['The slug field must be 3-40 characters.'] },
      },
      response: new Response(null, { status: 400 }),
    });

    await fillAndSubmit('گالری نور', 'noor-gallery');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(VALIDATION_SLUG_COPY);
    expect(alert).not.toHaveTextContent(NETWORK_COPY);
    expect(alert.textContent ?? '').not.toMatch(/[A-Za-z]{4,}/);
  });

  it('shows the network sentence only when the request itself failed', async () => {
    // openapi-fetch rejects only when `fetch` rejects — a transport failure.
    postMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await fillAndSubmit('گالری نور', 'noor-gallery');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(NETWORK_COPY);
    expect(alert).not.toHaveAttribute('data-error-detail');
  });

  it('translates the new code through problemMessage in both locales', async () => {
    const t = (key: string) => i18n.t(key);

    await i18n.changeLanguage('en');
    expect(problemMessage({ code: 'shop_limit_reached' }, t)).toBe(LIMIT_COPY_EN);

    await i18n.changeLanguage('fa');
    expect(problemMessage({ code: 'shop_limit_reached' }, t)).toBe(LIMIT_COPY);
    expect(problemMessage({ code: 'shop_limit_reached' }, t)).not.toBe(NETWORK_COPY);
  });
});

describe('/onboarding — ten owned shops close the form', () => {
  it('disables creation at the ten-shop limit and explains why', async () => {
    setSession(sessionFor(Array.from({ length: 10 }, (_, index) => tenant(index + 1))));
    renderOnboarding();

    const notice = await screen.findByText(LIMIT_NOTICE_COPY);
    expect(notice).toBeVisible();
    expect(notice.textContent).toBe(i18n.t('onboarding.shopLimitReached'));

    const submit = screen.getByRole('button', { name: 'ساخت فروشگاه و ورود به پنل' });
    expect(submit).toBeDisabled();
    // The disabled control points at the reason, so it is announced, not just greyed.
    expect(submit).toHaveAttribute('aria-describedby', notice.id);
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps the form open when the tenth slot is still free and counts owners only', async () => {
    // Nine owned shops plus two staff memberships: the staff rows must not
    // consume a slot, so the button stays enabled.
    setSession(
      sessionFor([
        ...Array.from({ length: 9 }, (_, index) => tenant(index + 1, 'MerchantOwner')),
        tenant(97, 'MerchantStaff'),
        tenant(98, 'MerchantStaff'),
      ]),
    );
    renderOnboarding();

    const submit = await screen.findByRole('button', {
      name: 'ساخت فروشگاه و ورود به پنل',
    });
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(LIMIT_NOTICE_COPY)).toBeNull();
  });
});
