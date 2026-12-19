import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { AuthPage } from '@/features/auth/AuthPage';
import { clearSession, getSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.8.1 lane F1 — cold-auth stability (§C1) and /auth branding (§C2).
 *
 * The `/api/v1/auth/telegram` call is the one the bootstrap effect fires on a
 * cold start: `telegramWithInitData` puts AuthProvider in `bootstrapping` and the
 * POST decides where it lands. Before §C1 a rejected transport promise escaped
 * the effect and left the screen on `bootstrapping` forever.
 */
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

const telegramWithInitData = {
  inTelegram: true,
  initDataRaw: 'query_id=AAH&auth_date=1733000000&hash=mock',
  startParam: null,
  colorScheme: 'light' as const,
  userLanguageCode: 'fa',
};

const AUTH_RESPONSE = {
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
  tenants: [],
  activeTenant: null,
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

beforeEach(() => {
  clearSession();
  setAppLanguage('fa');
  postMock.mockReset();
});

afterEach(() => {
  clearSession();
});

describe('/auth — cold-start transport failure (v0.8.1 §C1)', () => {
  it('settles to unauthenticated, explains, and retries the same POST', async () => {
    const user = userEvent.setup();
    postMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    postMock.mockResolvedValueOnce({
      data: AUTH_RESPONSE,
      error: undefined,
      response: new Response(null, { status: 200 }),
    });

    renderAuth();

    // The rejected promise must not leave `status === 'bootstrapping'`: the
    // unauthenticated entry surfaces with the localized sign-in error.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('ورود با تلگرام انجام نشد');
    // The raw transport text never reaches visible copy (defect (c)).
    expect(alert).not.toHaveTextContent('Failed to fetch');
    expect(alert).not.toHaveAttribute('data-error-detail');
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/api/v1/auth/telegram', {
      body: { initData: telegramWithInitData.initDataRaw },
    });

    // The retry re-runs the same POST with the raw initData.
    const retry = screen.getByRole('button', { name: 'تلاش مجدد' });
    await user.click(retry);

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect(postMock.mock.calls[1]?.[1]).toEqual({
      body: { initData: telegramWithInitData.initDataRaw },
    });
    await waitFor(() => expect(getSession()).not.toBeNull());
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});

describe('/auth — JARAS branding and Persian slug placeholder (v0.8.1 §C2)', () => {
  it('shows the JARAS wordmark in both languages and the latin slug placeholder in fa only', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({
      data: undefined,
      error: { code: 'telegram_auth_required', detail: 'initData hash is invalid' },
      response: new Response(null, { status: 401 }),
    });

    renderAuth();
    await screen.findByRole('alert');

    expect(screen.getByRole('heading', { level: 1, name: 'JARAS' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'جرس' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'تنظیمات پیشرفته' }));
    const slugInput = document.querySelector('#shop-slug-input');
    expect(slugInput).not.toBeNull();
    expect(slugInput).toHaveAttribute('placeholder', 'rost-coffee');

    await user.click(screen.getByRole('button', { name: 'تغییر زبان' }));
    expect(screen.getByRole('heading', { level: 1, name: 'JARAS' })).toBeInTheDocument();
    expect(document.querySelector('#shop-slug-input')).toHaveAttribute(
      'placeholder',
      'coffee-shop',
    );
  });
});
