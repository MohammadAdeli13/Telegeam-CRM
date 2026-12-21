import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContextValue } from '@/features/auth/auth-context';
import InviteAcceptPage from '@/features/staff/InviteAcceptPage';
import { apiClient } from '@/shared/api/client';
import type { StoredSession, TenantSummary } from '@/shared/api/session';
import type { TelegramEnvironment } from '@/shared/lib/telegram';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import staffFa from '@/locales/v080-staff.fa.json';

/**
 * v0.8.0 §5.2/§5.4 — the invitee plane.
 *
 * The page is mounted the way the app mounts it: `QueryClientProvider` +
 * `MemoryRouter` with the `/invite/:token` route (§5.3), the typed client stubbed
 * at the module boundary (so `extractProblemCode` / `extractProblemMessage` stay
 * the real implementations) and `useAuth` replaced by a literal context value, the
 * same harness `require-permission.test.tsx` and `entry-redirect.test.tsx` use.
 *
 * Two invariants are easy to lose in a refactor and are pinned here:
 *  1. the branch comes from the problem `code`, never from the status alone — a 403
 *     and a 429 must not collapse into one message (§5.4);
 *  2. no failed preview renders the shop name, the label, a code list or an expiry,
 *     and the raw token never reaches the DOM or `console` (§5.1/§5.4).
 */

const { auth } = vi.hoisted(() => ({ auth: { current: null as unknown } }));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => auth.current,
}));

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

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

/** §3.2/D7 — 32 random bytes, base64url, unpadded: 43 characters. */
const TOKEN_43 = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abCDE';
const INIT_DATA = 'query_id=AAH&user=%7B%22id%22%3A100000001%7D&hash=deadbeef';

const STATES_AUTH_FAILED = 'ورود شما تأیید نشد؛ یک بار دیگر تلاش کنید.';
const ACTIONS_SIGN_IN_AGAIN = 'ورود دوباره';
const SHOP_NAME = 'گالری نور';
const INVITE_LABEL = 'دعوت به تیم پشتیبانی';
const LABEL_FALLBACK = 'دعوت به همکاری';
const EXPIRY_TERM = 'مدت اعتبار';
/**
 * Read the two labels straight out of the overlay catalogue instead of re-typing them:
 * the assertion then proves the card renders the CATALOGUE label (and that the raw code
 * never appears), while staying immune to a ZWNJ or a copy edit. A hand-typed literal here
 * is what let «سفارشها» and «سفارش‌ها» diverge in the first draft.
 */
const PERMISSION_LABELS = [
  staffFa.staff.permissions.codes.products.read.label,
  staffFa.staff.permissions.codes.orders.read.label,
];
const RAW_CODES = ['products.read', 'orders.read'];

const DAY_MS = 24 * 60 * 60 * 1000;
/** A fixed clock: the expiry arithmetic must not depend on when the suite runs. */
const NOW = Date.parse('2026-12-17T09:00:00.000Z');

const TELEGRAM: TelegramEnvironment = {
  inTelegram: true,
  initDataRaw: INIT_DATA,
  startParam: `inv_${TOKEN_43}`,
  colorScheme: 'dark',
  userLanguageCode: 'fa',
};

function tenant(overrides: Partial<TenantSummary> = {}): TenantSummary {
  return {
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'noor-gallery',
    name: SHOP_NAME,
    role: 'MerchantStaff',
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
    permissions: ['orders.read'],
    accessExpiresAtUtc: null,
    isExpired: false,
    ...overrides,
  };
}

function session(tenants: TenantSummary[] = [], activeTenant: TenantSummary | null = null): StoredSession {
  return {
    accessToken: 'header.payload.signature-for-tests',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      telegramUserId: 100000001,
      username: 'noor_staff',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants,
    activeTenant,
  };
}

function setAuth(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  const value = {
    status: 'authenticated',
    // A brand-new invitee carries `tenants: []` (§5.2 step 3) but a session object
    // still exists: the preview query is gated on `session !== null`, not on a shop.
    session: session(),
    telegram: TELEGRAM,
    authError: null,
    signInWithInitData: vi.fn(async () => null),
    switchTenant: vi.fn(async () => null),
    refreshSessionAfterShopCreated: vi.fn(async () => null),
    updateActiveTenant: vi.fn(),
    signOut: vi.fn(),
    ...overrides,
  } satisfies AuthContextValue;

  auth.current = value;
  return value;
}

function renderInvite(token: string = TOKEN_43) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/invite/${token}`]}>
        <Routes>
          <Route path="/invite/:token" element={<InviteAcceptPage />} />
          <Route path="/" element={<div>home-page</div>} />
          <Route path="/merchant" element={<div>dashboard-page</div>} />
          <Route path="/merchant/products" element={<div>products-page</div>} />
          <Route path="/merchant/orders" element={<div>orders-page</div>} />
          <Route path="/merchant/customers" element={<div>customers-page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

interface PreviewStub {
  shopName?: string;
  label?: string | null;
  permissions?: string[];
  expiresAt?: string;
  alreadyMember?: boolean;
}

function previewBody(overrides: PreviewStub = {}) {
  return {
    shopName: SHOP_NAME,
    label: INVITE_LABEL,
    permissions: ['products.read', 'orders.read'],
    expiresAt: new Date(NOW + 6 * DAY_MS).toISOString(),
    alreadyMember: false,
    ...overrides,
  };
}

function mockPreview(overrides: PreviewStub = {}) {
  getMock.mockResolvedValue({ data: previewBody(overrides), response: new Response() } as never);
}

/** A problem+json answer, exactly as `apiClient` hands it back. */
function mockPreviewProblem(status: number, code: string | null, detail = 'server detail text') {
  getMock.mockResolvedValue({
    data: undefined,
    error: { code, detail, title: 'Request failed' },
    response: new Response(null, { status }),
  } as never);
}

/** The same shape for the ACCEPT call — §6.6 gives it three 409s the preview never returns. */
function mockAcceptProblem(status: number, code: string | null, detail = 'server detail text') {
  postMock.mockResolvedValue({
    data: undefined,
    error: { code, detail, title: 'Request failed' },
    response: new Response(null, { status }),
  } as never);
}

/** The `dl`/`dt`/`dd` value cell for one fact — the card's structure, not a test id. */
function factValue(term: string): string {
  const cell = screen.getByText(term).closest('div')?.querySelector('dd');
  expect(cell, `no <dd> for the fact «${term}»`).not.toBeNull();
  return cell?.textContent?.trim() ?? '';
}

let dateNow: ReturnType<typeof vi.spyOn>;

describe('InviteAcceptPage (v0.8.0 §5.2 / §5.4)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    postMock.mockReset();
    auth.current = null;
    dateNow = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    // A signed-in invitee is the default fixture; individual tests override it.
    setAuth();
  });

  afterEach(() => {
    // `vi.mocked(...)` keeps its own queue; only the clock spy is restored here.
    dateNow.mockRestore();
  });

  it('a cold invitee whose single sign-in failed sees the failure, never a skeleton (§5.2 step 3)', async () => {
    // The scenario this page exists for: the route is opened from a restore where no session
    // survived, the page makes its one sign-in attempt, and it fails. With `session === null`
    // the preview query is disabled — TanStack keeps a disabled query in `pending` — so a page
    // that only reads `isPending` renders a skeleton forever: no shop, no reason, no action.
    const value = setAuth({
      status: 'unauthenticated',
      session: null,
      authError: null,
      signInWithInitData: vi.fn(async () => null),
    });

    renderInvite();

    // The failure is named on screen (a readable line, not a spinner).
    expect(await screen.findByRole('alert')).toHaveTextContent(STATES_AUTH_FAILED);
    // …and it offers the action that can actually fix it.
    expect(screen.getByRole('button', { name: ACTIONS_SIGN_IN_AGAIN })).toBeInTheDocument();
    // The loading state is `role="status"`: it must not still be there.
    expect(screen.queryByRole('status')).toBeNull();
    // Exactly the one cold-start attempt the page owns — never a loop (§5.4).
    expect(value.signInWithInitData).toHaveBeenCalledTimes(1);
    // The preview was never called: there was no session to call it with.
    expect(getMock).not.toHaveBeenCalled();
  });

  it('fails closed on reopen_required too — a dead session never leaves a skeleton (§5.4)', async () => {
    // `reopen_required` means the shell asked for a re-open and got no session back. It is the
    // second status where nothing more will arrive on its own, so the predicate must treat it
    // exactly like `unauthenticated`: a named failure with an action, never a permanent spinner.
    setAuth({
      status: 'reopen_required',
      session: null,
      authError: null,
      signInWithInitData: vi.fn(async () => null),
    });

    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(STATES_AUTH_FAILED);
    expect(screen.getByRole('button', { name: ACTIONS_SIGN_IN_AGAIN })).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('renders the four facts as human Persian copy and never leaks a raw code', async () => {
    mockPreview();
    renderInvite();

    expect(await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' })).toBeInTheDocument();
    expect(factValue('نام فروشگاه')).toBe(SHOP_NAME);
    expect(factValue('عنوان دعوت')).toBe(INVITE_LABEL);

    // §5.2 step 5 — the code list is labels, not codes: a seller reads
    // «مشاهده سفارشها», never `orders.read`.
    for (const label of PERMISSION_LABELS) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    const text = document.body.textContent ?? '';
    for (const code of RAW_CODES) {
      expect(text, `the raw permission code ${code} reached the screen`).not.toContain(code);
    }

    // The two actions of §5.2 step 7 are the only buttons on a healthy preview.
    expect(screen.getByRole('button', { name: 'قبول دعوت' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'انصراف' })).toBeInTheDocument();
  });

  it('falls back to the catalogue label when the invitation carries no label', async () => {
    mockPreview({ label: null });
    const first = renderInvite();

    await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });
    // Scoped to the fact cell: the fallback string is also the page title.
    expect(factValue('عنوان دعوت')).toBe(LABEL_FALLBACK);

    // A whitespace-only label is not a label either.
    first.unmount();
    mockPreview({ label: '   ' });
    renderInvite();

    await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });
    expect(factValue('عنوان دعوت')).toBe(LABEL_FALLBACK);
  });

  it('states whole days left with the contract’s ceil, and drops the line under a day', async () => {
    // §5.2 step 6: N = ceil((expiresAt - now) / 24h). A 3.2-day window is 4 days.
    const expiresAt = new Date(NOW + 3.2 * DAY_MS).toISOString();
    const n = Math.ceil((Date.parse(expiresAt) - NOW) / DAY_MS);
    expect(n, 'the ceil of a 3.2-day window').toBe(4);

    mockPreview({ expiresAt });
    renderInvite();

    await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });
    expect(factValue('مدت اعتبار')).toBe('اعتبار: ۴ روز دیگر');
  });

  it('renders the whole-day count with locale digits, never a raw JS number', async () => {
    mockPreview({ expiresAt: new Date(NOW + 6 * DAY_MS).toISOString() });
    renderInvite();

    await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });
    const expiry = factValue('مدت اعتبار');
    expect(expiry).toBe('اعتبار: ۶ روز دیگر');
    expect(expiry ?? '').not.toMatch(/[0-9]/);
  });

  it('omits the expiry line entirely for a 20-hour expiry', async () => {
    mockPreview({ expiresAt: new Date(NOW + 20 * 60 * 60 * 1000).toISOString() });
    renderInvite();

    await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });

    // §5.2 step 6 — under 24 hours left the line is omitted, not shown as 1 or 0.
    expect(screen.queryByText(EXPIRY_TERM)).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('روز دیگر');
  });

  it('renders one shop-agnostic sentence and «بازگشت» only for a dead invitation (403)', async () => {
    mockPreviewProblem(403, 'invitation_invalid_or_expired');
    const user = userEvent.setup();
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'این دعوت‌نامه معتبر نیست یا منقضی شده است.',
    );

    // The failure screen is shop-agnostic (§5.4 rules) and permanent: back, no retry.
    expect(document.body.textContent ?? '').not.toContain(SHOP_NAME);
    expect(screen.queryByText('نام فروشگاه')).toBeNull();
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ورود دوباره' })).toBeNull();

    // The raw problem detail is diagnostics only, never visible copy.
    expect(document.body.textContent ?? '').not.toContain('server detail text');

    await user.click(screen.getByRole('button', { name: 'بازگشت' }));
    expect(screen.getByText('home-page')).toBeInTheDocument();
  });

  it('sends an existing member to that shop from the already-member state (409)', async () => {
    const membership = tenant();
    const switchTenant = vi.fn(async () => session([membership], membership));
    setAuth({ session: session([membership], membership), switchTenant });
    // §6.6: the PREVIEW never returns 409 — `already_shop_member` is an ACCEPT answer,
    // and only because the preview succeeded do we know the shop name to switch to.
    mockPreview();
    mockAcceptProblem(409, 'already_shop_member');
    const user = userEvent.setup();

    renderInvite();

    // The invitee reads the four facts, presses the primary button, and only then
    // learns he is already in.
    await user.click(await screen.findByRole('button', { name: 'قبول دعوت' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('شما از قبل عضو این فروشگاه هستید.');
    expect(screen.queryByRole('button', { name: 'بازگشت' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'رفتن به فروشگاه' }));

    // §5.4 — the switch uses the tenant the preview resolved by name.
    expect(switchTenant).toHaveBeenCalledWith(membership.id);
    expect(await screen.findByText('dashboard-page')).toBeInTheDocument();
  });

  it('offers «بازگشت» only when the caller owns the shop (409 cannot_accept_own_invitation)', async () => {
    mockPreviewProblem(409, 'cannot_accept_own_invitation');
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'شما مالک این فروشگاه هستید و نمی‌توانید دعوت خودتان را بپذیرید.',
    );
    expect(screen.getByRole('button', { name: 'بازگشت' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ورود دوباره' })).toBeNull();
    expect(screen.queryByText(SHOP_NAME)).toBeNull();
  });

  it('refuses a retry when the staff cap is reached (409 staff_limit_reached)', async () => {
    mockPreviewProblem(409, 'staff_limit_reached');
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(/ظرفیت کارکنان این فروشگاه پر شده است/);
    expect(screen.getByRole('button', { name: 'بازگشت' })).toBeInTheDocument();
    // §5.4 — retrying cannot succeed until the owner removes a member.
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'رفتن به فروشگاه' })).toBeNull();
  });

  it('treats a 429 as the generic retry message, never as a dead link', async () => {
    // The limiter writes a 429 with no domain code (§4.4).
    mockPreviewProblem(429, null, 'Too many requests');
    const user = userEvent.setup();
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'تلاش‌های زیاد؛ کمی بعد دوباره امتحان کنید.',
    );
    expect(screen.queryByRole('button', { name: 'بازگشت' })).toBeNull();

    getMock.mockClear();
    mockPreview();

    await user.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    // Preview is side-effect free, so the retry is the same request (§5.4).
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(SHOP_NAME)).toBeInTheDocument();
  });

  it('retries a 5xx and recovers to the preview', async () => {
    mockPreviewProblem(500, null, 'Internal Server Error');
    const user = userEvent.setup();
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent('خطا در ارتباط؛ دوباره تلاش کنید.');

    getMock.mockClear();
    mockPreview();

    await user.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(SHOP_NAME)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries a transport failure', async () => {
    getMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent('خطا در ارتباط؛ دوباره تلاش کنید.');
    expect(screen.getByRole('button', { name: 'تلاش دوباره' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'بازگشت' })).toBeNull();
  });

  it('offers a single sign-in retry on a 401', async () => {
    mockPreviewProblem(401, null, 'Unauthorized');
    const signInWithInitData = vi.fn(async () => null);
    setAuth({ signInWithInitData });
    const user = userEvent.setup();
    renderInvite();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ورود شما تأیید نشد؛ یک بار دیگر تلاش کنید.',
    );
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بازگشت' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'ورود دوباره' }));

    expect(signInWithInitData).toHaveBeenCalledTimes(1);
    expect(signInWithInitData).toHaveBeenCalledWith(INIT_DATA);
  });

  it('accepts, switches to the resolved tenant and navigates into the permitted route', async () => {
    const accepted = tenant({ permissions: ['orders.read'] });
    postMock.mockResolvedValue({
      data: { tenantId: accepted.id, role: 'MerchantStaff', permissions: ['orders.read'] },
      response: new Response(null, { status: 201 }),
    } as never);
    mockPreview();
    const switchTenant = vi.fn(async () => session([accepted], accepted));
    setAuth({ switchTenant });
    const user = userEvent.setup();

    renderInvite();

    await user.click(await screen.findByRole('button', { name: 'قبول دعوت' }));

    expect(postMock).toHaveBeenCalledWith('/api/v1/invitations/{token}/accept', {
      params: { path: { token: TOKEN_43 } },
    });
    expect(switchTenant).toHaveBeenCalledWith(accepted.id);
    // §7.2 — the first route the new membership may open is where accept lands.
    expect(await screen.findByText('orders-page')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'قبول دعوت' })).toBeNull();
  });

  it('never renders, attributes or logs the raw token', async () => {
    mockPreview();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      renderInvite();

      await screen.findByRole('heading', { level: 1, name: 'دعوت به همکاری' });

      expect(document.body.textContent ?? '').not.toContain(TOKEN_43);
      // Attributes and inline handlers too, not only visible text.
      expect(document.body.innerHTML).not.toContain(TOKEN_43);

      const logged = logSpy.mock.calls.flat().map((entry) => String(entry));
      expect(logged.filter((entry) => entry.includes(TOKEN_43)), 'the token was logged').toEqual([]);
    } finally {
      logSpy.mockRestore();
    }
  });
});
