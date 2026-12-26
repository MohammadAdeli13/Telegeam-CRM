import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { favoriteIdsKey, favoriteShopsKey } from '@/features/storefront/wishlist';
import { apiClient, registerAuthHandlers } from '@/shared/api/client';
import { mintDigitalDownloadToken } from '@/shared/api/digital';
import { updateNotificationPreferences } from '@/shared/api/notification-preferences';
import { fetchWithAuth } from '@/shared/api/request';
import { clearSession, getSession, setSession, type StoredSession } from '@/shared/api/session';
import { uploadOrderReceipt } from '@/shared/api/uploads';

const session = (id: string, token: string): StoredSession => ({
  accessToken: token,
  expiresAt: '2099-01-01T00:00:00Z',
  user: { id, telegramUserId: 1, username: null, firstName: 'A', lastName: null, languageCode: 'en' },
  tenants: [],
  activeTenant: null,
});

const fetchMock = vi.fn<typeof fetch>();
let bodies: string[] = [];
let authorizations: (string | null)[] = [];

function fileText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

async function capture(input: RequestInfo | URL, init?: RequestInit) {
  // Never hand jsdom FormData to Node's undici Request: on Node 20 undici
  // duck-types it as multipart and then hangs serializing the jsdom Blob
  // (which has no stream/text/arrayBuffer). Read the entries directly.
  if (init?.body instanceof FormData) {
    authorizations.push(new Headers(init.headers).get('Authorization'));
    bodies.push(JSON.stringify(await Promise.all(
      [...init.body.entries()].map(async ([k, v]) => [k, v instanceof Blob ? [v.name, v.type, v.size, await fileText(v)] : v]),
    )));
    return;
  }
  const request = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
  authorizations.push(request.headers.get('Authorization'));
  bodies.push(await request.clone().text());
}

beforeEach(() => {
  bodies = [];
  authorizations = [];
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  clearSession();
  window.sessionStorage.clear();
  setSession(session('user-a', 'old-token'));
  registerAuthHandlers({
    reauthenticate: async () => session('user-a', 'new-token'),
    onSessionExpired: vi.fn(),
  });
});

afterEach(() => {
  registerAuthHandlers({ reauthenticate: null, onSessionExpired: null });
  vi.unstubAllGlobals();
  clearSession();
});

describe('audit fix package 2 — 401 retry', () => {
  it('resends the exact JSON body of a typed POST after re-auth', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      await capture(input, init);
      return bodies.length === 1
        ? new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ id: 'order-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const result = await apiClient.POST('/api/v1/storefront/{shopSlug}/orders', {
      params: { path: { shopSlug: 'demo' }, header: { 'Idempotency-Key': 'key-1' } },
      body: { items: [{ productId: 'p1', quantity: 2 }], paymentMethod: 'PayOnDelivery' },
      baseUrl: window.location.origin,
      fetch: fetchMock,
    } as never);

    expect(result.data).toEqual({ id: 'order-1' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[1] ?? '{}')).toMatchObject({ items: [{ productId: 'p1', quantity: 2 }] });
    expect(authorizations).toEqual(['Bearer old-token', 'Bearer new-token']);
  });

  it('resends FormData through the shared manual-fetch wrapper', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      await capture(input, init);
      return new Response('{}', { status: bodies.length === 1 ? 401 : 200, headers: { 'Content-Type': 'application/json' } });
    });
    const form = new FormData();
    form.append('file', new File(['receipt'], 'receipt.png', { type: 'image/png' }));

    const response = await fetchWithAuth('/api/v1/example', { method: 'POST', body: form });

    expect(response.status).toBe(200);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(authorizations).toEqual(['Bearer old-token', 'Bearer new-token']);
  });

  it('routes receipt upload, digital mint and preferences through 401 re-auth', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      await capture(input, init);
      const firstForPath = authorizations.filter((value) => value === 'Bearer old-token').length;
      return new Response(JSON.stringify({ id: 'ok', token: 't', marketingOptOut: true }), {
        status: bodies.length % 2 === 1 ? 401 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
      void firstForPath;
    });

    await uploadOrderReceipt('demo', 'order-1', new File(['x'], 'r.png', { type: 'image/png' }));
    setSession(session('user-a', 'old-token'));
    await mintDigitalDownloadToken('demo', 'order-1', 'delivery-1');
    setSession(session('user-a', 'old-token'));
    await updateNotificationPreferences('demo', { marketingOptOut: true });

    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(authorizations).toEqual([
      'Bearer old-token', 'Bearer new-token',
      'Bearer old-token', 'Bearer new-token',
      'Bearer old-token', 'Bearer new-token',
    ]);
    expect(bodies[5]).toBe(bodies[4]);
  });
});

describe('audit fix package 2 — session and user-scoped keys', () => {
  it('rejects and clears an expired stored session', () => {
    setSession({ ...session('user-a', 'token'), expiresAt: '2000-01-01T00:00:00Z' });
    expect(getSession()).toBeNull();
    expect(window.sessionStorage.getItem('telegram-crm:session')).toBeNull();
  });

  it('rejects and clears malformed user/tenant rows', () => {
    clearSession();
    window.sessionStorage.setItem('telegram-crm:session', JSON.stringify({
      ...session('user-a', 'token'),
      user: { id: 42 },
      tenants: [{ id: 'tenant-1' }],
      activeTenant: { slug: 'demo' },
    }));
    expect(getSession()).toBeNull();
    expect(window.sessionStorage.getItem('telegram-crm:session')).toBeNull();
  });

  it('scopes wishlist cache keys to the current user', () => {
    setSession(session('user-a', 'a'));
    const aIds = favoriteIdsKey('demo');
    const aShops = favoriteShopsKey();
    setSession(session('user-b', 'b'));
    expect(favoriteIdsKey('demo')).not.toEqual(aIds);
    expect(favoriteShopsKey()).not.toEqual(aShops);
    expect(favoriteIdsKey('demo')).toContain('user-b');
  });
});
