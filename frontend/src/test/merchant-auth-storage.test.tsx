import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import type { TelegramEnvironment } from '@/shared/lib/telegram';
import '@/shared/lib/i18n';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const TOKEN = 'header.payload.signature-for-tests';

/** Mirrors `SESSION_STORAGE_KEY` in `shared/api/session.ts`; the key is deliberately not exported. */
const SESSION_STORAGE_KEY = 'telegram-crm:session';

const tenants = [
  {
    id: '00000000-0000-0000-0000-000000000002',
    slug: 'noor-gallery',
    name: 'Noor Gallery',
    role: 'MerchantOwner',
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: 'https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery',
  },
];

const authResponse = {
  accessToken: TOKEN,
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants,
  activeTenant: tenants[0],
};

const telegramEnvironment: TelegramEnvironment = {
  inTelegram: true,
  initDataRaw: 'query_id=AAH&hash=deadbeef',
  startParam: null,
  colorScheme: 'dark',
  userLanguageCode: 'fa',
};

function AuthProbe() {
  const { status, session } = useAuth();
  return (
    <div>
      status:{status}:{session?.accessToken ?? 'none'}
    </div>
  );
}

function renderProvider() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <AuthProvider telegram={telegramEnvironment}>
        <AuthProbe />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function storedValues(storage: Storage): string[] {
  const values: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key) {
      values.push(storage.getItem(key) ?? '');
    }
  }
  return values;
}

describe('merchant auth storage posture (mission §0.4)', () => {
  const postMock = vi.mocked(apiClient.POST);

  beforeEach(() => {
    clearSession();
    postMock.mockReset();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it('keeps the issued token in sessionStorage only — never in localStorage', async () => {
    postMock.mockResolvedValue({ data: authResponse, response: new Response() } as never);

    renderProvider();

    expect(
      await screen.findByText(`status:authenticated:${TOKEN}`),
    ).toBeInTheDocument();

    // The positive half of the assertion: the token is stored, and in session storage.
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toContain(TOKEN);
    expect(storedValues(window.sessionStorage).join('|')).toContain(TOKEN);

    // The negative half: nothing auth-shaped is persisted beyond the tab lifetime.
    expect(window.localStorage.length).toBe(0);
    expect(storedValues(window.localStorage).join('|')).not.toContain(TOKEN);
  });

  it('restores a reloaded session from sessionStorage without writing localStorage', async () => {
    setSession(authResponse as unknown as StoredSession);
    postMock.mockResolvedValue({ data: authResponse, response: new Response() } as never);

    renderProvider();

    expect(screen.getByText(`status:authenticated:${TOKEN}`)).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(postMock).not.toHaveBeenCalled(); // a stored session is not re-bootstrapped
  });
});
