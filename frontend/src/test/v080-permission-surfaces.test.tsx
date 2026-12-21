import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { PERMISSION_CODES } from '@/features/auth/permissions';
import { MerchantSettingsPage } from '@/features/merchant/MerchantSettingsPage';
import { STAFF_PRESETS } from '@/features/merchant/staff-presets';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';
import staffFa from '@/locales/v080-staff.fa.json';

/**
 * v0.8.0 PR-2 (§7.2 + §2.3 rows 3/4/5) — the settings page per role.
 *
 * The rule under test is the `ownerLocked` gate: `profile`, `link`, `checkout` and
 * `details` commit through `PATCH /shop/` and `PUT /settings/`, which are OWNER-ONLY
 * and non-delegable (§2.3 rows 3 and 5). `settings.write` does NOT unlock them, so a
 * `MerchantStaff` holding the `sales_admin` preset sees those four sections read-only
 * with one hint line, while `branding`/`shipping` — which really are `settings.write`
 * (§7.2) — stay live for the same member. The owner loses nothing: every control and
 * every Save button behaves exactly as it did before the wave (§7.3).
 *
 * Everything here is DOM-based (`toBeDisabled()`, never a className) and fail-closed:
 * an absent control is a failure, not a pass.
 */
const { mockRoutes } = vi.hoisted(() => ({ mockRoutes: {} as Record<string, unknown> }));

vi.mock('@/shared/api/uploads', () => ({
  uploadShopLogo: vi.fn(),
  uploadDefaultProductImage: vi.fn(),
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
      PUT: vi.fn(),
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
  showStockCount: false,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
};

/** The owner's own view of the shop — what this wave must not shrink. */
const OWNER_SECTIONS = [
  'profile',
  'link',
  'branding',
  'currency',
  'checkout',
  'shipping',
  'details',
  'session',
  'staff',
] as const;

/** A `settings.write` member: every owner-only section disappears, `branding` and
 *  `shipping` survive because those endpoints really are `settings.write`. */
const SALES_SECTIONS = ['profile', 'link', 'branding', 'checkout', 'shipping', 'details'] as const;
/** No code at all — fail-closed: nothing writable, and the read-only sections still render. */
const READONLY_SECTIONS = ['profile', 'link', 'checkout', 'shipping', 'details'] as const;

/**
 * §2.3 rows 3+5 — the controls that write shop identity, the shop link switch, the
 * payment methods/card number and the settings document. Owner-only by ROLE; no code
 * in the catalogue, `settings.write` included, may unlock them.
 */
const OWNER_ONLY_CONTROLS = [
  'settings-shop-name',
  'settings-shop-lang',
  'chk-public-web-catalog',
  'chk-require-approval',
  'chk-pay-on-delivery',
  'chk-card-to-card',
  'chk-card-number',
  'chk-card-holder',
  'chk-bank-name',
  // §4.3 — the storefront stock badge and its threshold live in the same
  // `PATCH /shop` as the rest of the checkout block, so they follow the same gate.
  'chk-show-stock-count',
  'chk-low-stock-threshold',
  'setting-working-hours',
  'setting-shop-address',
  'setting-store-bio',
  'setting-shipping-note',
] as const;

const OWNER_ONLY_HINT = staffFa.staff.owner.ownerOnlyHint;

/** The `sales_admin` preset's codes, read from the preset itself (never hand-copied). */
function salesAdminCodes(): string[] {
  const preset = STAFF_PRESETS.find((candidate) => candidate.id === 'sales_admin');
  if (!preset) {
    throw new Error('STAFF_PRESETS is missing the sales_admin preset');
  }
  return [...preset.codes];
}

/** Persian copy resolved straight out of the resource bundle: deterministic, and it
 *  throws instead of returning the key when a label is missing. */
function faLabel(key: string): string {
  const value = i18n.getResource('fa', 'translation', key);
  if (typeof value !== 'string') {
    throw new Error(`missing fa copy for ${key}`);
  }
  return value;
}

function seedSession(role: 'MerchantOwner' | 'MerchantStaff', permissions: string[]) {
  const tenant = {
    id: TENANT_ID,
    slug: 'noor-gallery',
    name: 'Noor Gallery',
    role,
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
    permissions,
    accessExpiresAtUtc: null,
    isExpired: false,
  };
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

/** The registered sections, in DOM order — the page's own contract with the user. */
function sectionIds(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="settings-section-"]')).map(
    (node) => node.getAttribute('data-testid')!.replace('settings-section-', ''),
  );
}

function idsMatch(pattern: readonly string[]) {
  const ids = sectionIds();
  // A DB-flag-gated section may legitimately be absent, so the assertion is
  // "exactly this set, in this order, with nothing extra".
  expect(ids).toEqual([...pattern]);
}

/** The `<details>` element of one registered section (the testid sits on its summary). */
function section(id: string): HTMLElement {
  const summary = screen.getByTestId(`settings-section-${id}`);
  const details = summary.closest('details');
  if (!details) {
    throw new Error(`settings-section-${id} is not inside a <details>`);
  }
  return details;
}

/** Waits for a control that is rendered asynchronously (the shop/settings GETs gate
 *  three of the four forms), then hands back the element. */
async function field(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const node = document.getElementById(id);
    if (!node) {
      throw new Error(`#${id} is not in the DOM`);
    }
    return node;
  });
}

/** Every named control must exist AND carry the DOM `disabled` state. */
async function expectAllDisabled(ids: readonly string[]) {
  for (const id of ids) {
    await waitFor(() => {
      const node = document.getElementById(id);
      expect(node, `#${id} should exist`).not.toBeNull();
      expect(node, `#${id} should be disabled`).toBeDisabled();
    });
  }
}

async function expectAllEnabled(ids: readonly string[]) {
  for (const id of ids) {
    await waitFor(() => {
      const node = document.getElementById(id);
      expect(node, `#${id} should exist`).not.toBeNull();
      expect(node, `#${id} should be enabled`).not.toBeDisabled();
    });
  }
}

/** The one hint line per read-only section, counted inside that section only. */
function expectOneHintIn(id: string) {
  const hints = within(section(id)).queryAllByText(OWNER_ONLY_HINT);
  expect({ id, hints: hints.length }).toEqual({ id, hints: 1 });
}

/**
 * Every Save on this page is `disabled={!dirty || busy || disabled}`, so a Save
 * asserted on a pristine form is disabled by `!dirty` alone and proves nothing
 * about the permission gate. Dirtying the three forms through the UI first — the
 * section's «ذخیره‌نشده» badge is the proof — leaves `disabled` as the only
 * reason a Save can still be off for a member.
 */
async function dirtyEveryFormThroughUi() {
  // Rows start from the server draft (`lowStockThreshold` defaults to 5), so a
  // value that actually differs is required — React compares the tracked input
  // value and skips `onChange` when it is unchanged.
  fireEvent.change(await field('settings-shop-name'), { target: { value: 'Noor Gallery 2' } });
  fireEvent.change(await field('chk-low-stock-threshold'), { target: { value: '9' } });
  fireEvent.change(await field('setting-working-hours'), { target: { value: '9-17' } });

  for (const id of ['profile', 'checkout', 'details']) {
    await waitFor(() =>
      expect(
        within(section(id)).getByText(faLabel('merchant.settings.unsaved')),
      ).toBeInTheDocument(),
    );
  }
}

beforeEach(() => {
  clearSession();
  setAppLanguage('fa');
  Object.keys(mockRoutes).forEach((key) => delete mockRoutes[key]);
  mockRoutes['/api/v1/merchant/shop'] = shopProfile;
  mockRoutes['/api/v1/merchant/settings'] = [];
  mockRoutes['/api/v1/merchant/shipping-methods'] = [];
  vi.mocked(apiClient.GET).mockClear();
});

describe('v0.8.0 PR-2 — settings surfaces per role (§7.2, ownerLocked)', () => {
  it('MerchantOwner — zero feature loss: every control live, every Save reachable, no hint', async () => {
    // The card block is conditional on `enableCardToCard`; the owner must see it live.
    mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, enableCardToCard: true };
    seedSession('MerchantOwner', [...PERMISSION_CODES]);
    renderSettings();
    await screen.findByTestId('settings-section-profile');
    idsMatch(OWNER_SECTIONS);

    await expectAllEnabled(OWNER_ONLY_CONTROLS);
    // …and nothing on the page tells the owner their editor is read-only.
    expect(screen.queryAllByText(OWNER_ONLY_HINT)).toHaveLength(0);
    // The slug was and stays unconditionally read-only.
    expect(await field('settings-shop-slug')).toBeDisabled();

    // Dirty each of the three forms from the UI, so an enabled Save proves the gate
    // is open rather than the button merely being reachable.
    fireEvent.change(await field('settings-shop-name'), { target: { value: 'Noor Gallery 2' } });
    fireEvent.click(await field('chk-require-approval'));
    fireEvent.change(await field('setting-working-hours'), { target: { value: '9-17' } });

    expect(
      within(section('profile')).getByRole('button', {
        name: faLabel('merchant.settings.saveProfile'),
      }),
    ).toBeEnabled();
    expect(
      within(section('checkout')).getByRole('button', {
        name: faLabel('merchant.checkoutSettings.saveCheckoutSettings'),
      }),
    ).toBeEnabled();
    expect(
      within(section('details')).getByRole('button', { name: faLabel('common.save') }),
    ).toBeEnabled();
  });

  it('MerchantStaff with the sales_admin preset (holds settings.write) — owner-only sections inert + hint, branding/shipping live', async () => {
    mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, enableCardToCard: true };
    seedSession('MerchantStaff', salesAdminCodes());
    renderSettings();
    await screen.findByTestId('settings-section-profile');
    idsMatch(SALES_SECTIONS);

    // §7.2: one hint line per read-only section — and only for those sections.
    for (const id of ['profile', 'link', 'checkout', 'details']) {
      await waitFor(() => expectOneHintIn(id));
    }

    // `settings.write` does not unlock a single owner-only control.
    await expectAllDisabled(OWNER_ONLY_CONTROLS);
    expect(await field('settings-shop-slug')).toBeDisabled();

    // The commit buttons are inert too (they are the `PATCH /shop` + `PUT /settings`
    // writes the server would reject with `permission_denied { required: "owner" }`).
    // Dirty all three forms first so `!dirty` cannot be what disables them.
    await dirtyEveryFormThroughUi();
    expect(
      within(section('profile')).getByRole('button', {
        name: faLabel('merchant.settings.saveProfile'),
      }),
    ).toBeDisabled();
    expect(
      within(section('checkout')).getByRole('button', {
        name: faLabel('merchant.checkoutSettings.saveCheckoutSettings'),
      }),
    ).toBeDisabled();
    expect(
      within(section('details')).getByRole('button', { name: faLabel('common.save') }),
    ).toBeDisabled();

    // §7.2: branding and shipping really are `settings.write` — they stay registered
    // and their controls stay enabled for this member.
    await expectAllEnabled(['settings-shop-logo', 'settings-default-image']);
    expect(
      within(section('shipping')).getByRole('button', { name: faLabel('merchant.shipping.addNew') }),
    ).toBeEnabled();

    // Owner-only sections never enter the tree for a member.
    expect(screen.queryByTestId('settings-section-currency')).toBeNull();
    expect(screen.queryByTestId('settings-section-session')).toBeNull();
    expect(screen.queryByTestId('settings-section-staff')).toBeNull();
  });

  it('MerchantStaff with zero codes — everything writable is inert, branding absent, nothing regressed', async () => {
    mockRoutes['/api/v1/merchant/shop'] = { ...shopProfile, enableCardToCard: true };
    seedSession('MerchantStaff', []);
    renderSettings();
    await screen.findByTestId('settings-section-profile');
    idsMatch(READONLY_SECTIONS);

    for (const id of ['profile', 'link', 'checkout', 'details']) {
      await waitFor(() => expectOneHintIn(id));
    }

    await expectAllDisabled(OWNER_ONLY_CONTROLS);
    await dirtyEveryFormThroughUi();
    expect(
      within(section('profile')).getByRole('button', {
        name: faLabel('merchant.settings.saveProfile'),
      }),
    ).toBeDisabled();
    expect(
      within(section('checkout')).getByRole('button', {
        name: faLabel('merchant.checkoutSettings.saveCheckoutSettings'),
      }),
    ).toBeDisabled();
    expect(
      within(section('details')).getByRole('button', { name: faLabel('common.save') }),
    ).toBeDisabled();

    // The shop-link actions are gated only on having a link, never on the role: a
    // member with zero codes can still copy the link and open it in Telegram. (These
    // two buttons carry no `data-testid`, so they are found by accessible name.)
    for (const name of [
      faLabel('merchant.copyShopLink'),
      faLabel('merchant.settings.openInTelegram'),
    ]) {
      expect(within(section('link')).getByRole('button', { name })).toBeEnabled();
    }

    // No `settings.write`: the branding section is not registered at all, so its
    // pickers cannot be reached by any means.
    expect(screen.queryByTestId('settings-section-branding')).toBeNull();
    expect(document.getElementById('settings-shop-logo')).toBeNull();
  });

  it('never registers `staff` for a member, even one holding every other code', async () => {
    // Every code the catalogue has, minus the one that registers the section — the wave
    // must not let a maximally-privileged member reach owner management by accident.
    seedSession(
      'MerchantStaff',
      [...PERMISSION_CODES].filter((code) => code !== 'settings.write'),
    );
    renderSettings();
    await screen.findByTestId('settings-section-profile');
    expect(screen.queryByTestId('settings-section-staff')).toBeNull();
    expect(screen.queryByTestId('settings-section-currency')).toBeNull();
  });
});
