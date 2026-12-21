import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { PERMISSION_CODES } from '@/features/auth/permissions';
import StaffSectionBody from '@/features/merchant/StaffSectionBody';
import { STAFF_PRESETS } from '@/features/merchant/staff-presets';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import faStaff from '@/locales/v080-staff.fa.json';
import type { components } from '@/types/api';

/**
 * v0.8.0 PR-2 — the owner's staff surface: `StaffSectionBody` (+ the two-mode
 * `StaffSheet` it opens, and the `StaffPermissionToggles` inside it).
 *
 * Harness copied from `merchant-orders.test.tsx`: the module-level
 * `vi.mock('@/shared/api/client')` factory, the real `setSession`/`clearSession`
 * pair, `AppProviders` for the query client + auth context, and `getMock` as the
 * typed handle on the mocked `apiClient.GET`. Nothing below reaches the network,
 * `localStorage` or Telegram.
 *
 * Every label assertion reads the real overlay copy from
 * `src/locales/v080-staff.fa.json` (imported, never retyped) or from the base
 * `fa.json` read off disk for the `errors.*` namespace; every structural
 * assertion goes through `data-testid`.
 *
 * Two places where this file deliberately follows the CONTRACT rather than the
 * PR brief, because the component already matches the contract and the generated
 * types (`src/types/api.d.ts`) — asserting the brief's shape would demand source
 * edits that the OpenAPI document forbids:
 *
 *  1. Revoking an invitation is `DELETE /api/v1/merchant/staff/invitations/{id}`
 *     (`Merchant_Staff_Invitations_Revoke`, contract §6.2, backend
 *     `StaffEndpoints.cs` → `MapDelete`). There is no `POST …/revoke` route in
 *     `contracts/openapi.json`, so no `POST` exists to assert.
 *  2. `InvitationDto` carries no `token` and no `link` (§5.1: the raw token is
 *     disclosed exactly once, in the create response). An open invitation row
 *     therefore renders `invite-revoke` and must NOT render `invite-link` /
 *     `invite-copy` / `invite-share` — a list refresh re-disclosing the token is
 *     the leak the contract exists to prevent. That is asserted directly.
 */

const { clipboardMock, shareMock } = vi.hoisted(() => ({
  clipboardMock: vi.fn(),
  shareMock: vi.fn(),
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      PUT: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    copyTextToClipboard: clipboardMock,
    openTelegramLink: shareMock,
  };
});

type StaffMemberDto = components['schemas']['StaffMemberDto'];
type InvitationDto = components['schemas']['InvitationDto'];

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);
const deleteMock = vi.mocked(apiClient.DELETE);

const TENANT_ID = '00000000-0000-0000-0000-000000000002';
const OWNER_ID = '00000000-0000-4000-8000-0000000000a1';

/** Contract §3.4 — the two caps the API never returns; the client states both (fa => ۲۰). */

/** uuid-shaped ids so a wrong `path.userId` / `path.invitationId` is visible. */
function userId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function invitationId(index: number): string {
  return `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
}

const OWNER_MEMBER: StaffMemberDto = {
  userId: OWNER_ID,
  telegramUserId: 1001,
  username: 'noor',
  displayName: 'نور محمدی',
  role: 'MerchantOwner',
  // §2.4 — the owner's effective set is the whole catalogue.
  permissions: [...PERMISSION_CODES],
  joinedAt: '2026-01-04T08:15:00Z',
  isOwner: true,
  accessExpiresAtUtc: null,
  isAccessExpired: false,
};

function staffMember(index: number, permissions: string[] = ['orders.read']): StaffMemberDto {
  return {
    userId: userId(index),
    telegramUserId: 2000 + index,
    username: `staff${index}`,
    displayName: `همکار ${index}`,
    role: 'MerchantStaff',
    permissions,
    joinedAt: '2026-11-02T10:00:00Z',
    isOwner: false,
    accessExpiresAtUtc: null,
    isAccessExpired: false,
  };
}

function invitation(index: number, overrides: Partial<InvitationDto> = {}): InvitationDto {
  return {
    id: invitationId(index),
    label: 'دستیار فروش',
    permissions: ['orders.read', 'orders.manage'],
    createdAt: '2026-12-10T08:00:00Z',
    expiresAt: '2026-12-24T08:00:00Z',
    // Contract §3.4: derived server-side, `"expired"` once `expiresAt <= now`.
    status: 'open',
    ...overrides,
  };
}

const activeTenant = {
  id: TENANT_ID,
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
  permissions: [...PERMISSION_CODES],
  accessExpiresAtUtc: null,
  isExpired: false,
};

const session = {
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
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

/** The two server lists are closure state so a refetch can change the answer. */
let staffMembers: StaffMemberDto[] = [];
let invitationRows: InvitationDto[] = [];

function ok(data: unknown) {
  return { data, response: new Response() } as never;
}

function serveStaff(members: StaffMemberDto[], invitations: InvitationDto[] = []) {
  staffMembers = members;
  invitationRows = invitations;
  getMock.mockImplementation(async (input) => {
    if (input === '/api/v1/merchant/staff') {
      return ok(staffMembers);
    }
    if (input === '/api/v1/merchant/staff/invitations') {
      return ok(invitationRows);
    }
    return ok(null);
  });
}

/** Every `GET /merchant/staff` the surface has sent — the list plus any refetch. */
function staffListCalls(): number {
  const calls = getMock.mock.calls as unknown as Array<[string]>;
  return calls.filter(([input]) => input === '/api/v1/merchant/staff').length;
}

function renderStaffSection() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/settings']}>
        <StaffSectionBody />
      </MemoryRouter>
    </AppProviders>,
  );
}

function rowFor(rows: HTMLElement[], id: string): HTMLElement {
  const row = rows.find((node) => node.getAttribute('data-user-id') === id);
  if (!row) {
    throw new Error(`staff row ${id} not found`);
  }
  return row;
}

function permissionRow(scope: HTMLElement, code: string): HTMLElement {
  const row = within(scope)
    .getAllByTestId('staff-permission-row')
    .find((node) => node.getAttribute('data-code') === code);
  if (!row) {
    throw new Error(`permission row ${code} not found`);
  }
  return row;
}

function presetChip(scope: HTMLElement, id: string): HTMLElement {
  const chip = within(scope)
    .getAllByTestId('staff-preset-chip')
    .find((node) => node.getAttribute('data-preset') === id);
  if (!chip) {
    throw new Error(`preset chip ${id} not found`);
  }
  return chip;
}

function permissionSwitch(scope: HTMLElement, code: string): HTMLElement {
  return within(permissionRow(scope, code)).getByRole('switch');
}

function checkedCodes(scope: HTMLElement): string[] {
  return within(scope)
    .getAllByTestId('staff-permission-row')
    .filter((row) => within(row).getByRole('switch').getAttribute('aria-checked') === 'true')
    .map((row) => row.getAttribute('data-code') ?? '');
}

const SALES_ADMIN = STAFF_PRESETS.find((preset) => preset.id === 'sales_admin');
if (!SALES_ADMIN) {
  throw new Error('the sales_admin preset is part of contract §2.2');
}

const INVITE_TOKEN = 'rawtok7c4e19ab2f5d';
const INVITE_LINK = `https://t.me/noor_gallery_bot/app?startapp=invite_${INVITE_TOKEN}`;
const INVITE_LABEL = 'دستیار فروش و پشتیبانی';

describe('StaffSectionBody (v0.8.0 PR-2)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    postMock.mockReset();
    patchMock.mockReset();
    deleteMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
    shareMock.mockReset();
  });

  it('reads both caps from the two server lists', async () => {
    serveStaff([OWNER_MEMBER, staffMember(10), staffMember(11)], [invitation(1), invitation(2)]);
    renderStaffSection();
    const rows = await screen.findAllByTestId('staff-row');

    // Three members: the owner plus two seats — the owner is never a seat (§3.4).
    expect(rows).toHaveLength(3);
    expect(screen.getByTestId('staff-count').textContent).toBe('۲ از ۲۰');
    expect(screen.getByTestId('invite-count').textContent).toBe('۲ از ۲۰');
  });

  it('enables the create action at 19 seats and blocks it at the 20th', async () => {
    serveStaff(
      [OWNER_MEMBER, ...Array.from({ length: 19 }, (_unused, index) => staffMember(index + 10))],
      [],
    );
    const first = renderStaffSection();
    await screen.findAllByTestId('staff-row');

    expect(screen.getByTestId('staff-count').textContent).toBe('۱۹ از ۲۰');
    expect(screen.getByTestId('staff-create-invite')).toBeEnabled();
    expect(screen.queryByTestId('staff-create-blocked')).toBeNull();
    first.unmount();

    serveStaff(
      [OWNER_MEMBER, ...Array.from({ length: 20 }, (_unused, index) => staffMember(index + 10))],
      [],
    );
    renderStaffSection();
    await screen.findAllByTestId('staff-row');

    expect(screen.getByTestId('staff-count').textContent).toBe('۲۰ از ۲۰');
    expect(screen.getByTestId('staff-create-invite')).toBeDisabled();
    // The blocking reason is real copy from the overlay, not a raw key.
    expect(screen.getByTestId('staff-create-blocked').textContent).toBe(
      faStaff.staff.owner.createBlockedStaff,
    );
  });

  it('renders the owner row without a remove action', async () => {
    serveStaff([OWNER_MEMBER, staffMember(10), staffMember(11)]);
    renderStaffSection();
    const rows = await screen.findAllByTestId('staff-row');

    const ownerRow = rowFor(rows, OWNER_ID);
    expect(within(ownerRow).queryByTestId('staff-remove')).toBeNull();
    expect(within(ownerRow).queryByTestId('staff-edit')).toBeNull();
    // The owner is never summarised as eleven glued permission labels: one sentence.
    const ownerSummary = within(ownerRow).getByTestId('staff-row-permissions');
    expect(ownerSummary.textContent).toBe(faStaff.staff.owner.fullAccess);
    expect(ownerSummary.textContent).not.toContain(
      faStaff.staff.permissions.codes.orders.read.label,
    );
    expect(ownerSummary.textContent).not.toContain(
      faStaff.staff.permissions.codes.products.read.label,
    );
    expect(ownerSummary.textContent).not.toContain('،');
    // One fewer destructive control than there are member rows: the owner is fixed.
    expect(screen.getAllByTestId('staff-remove')).toHaveLength(rows.length - 1);
  });

  it('renders the invitation expiry as a Jalali date with no trailing comma', async () => {
    serveStaff([OWNER_MEMBER], [invitation(3, { expiresAt: '2026-12-25T08:00:00Z' })]);
    renderStaffSection();
    const rows = await screen.findAllByTestId('invite-row');

    const expiryCell = Array.from(rows[0]?.querySelectorAll('p') ?? []).find((node) =>
      (node.textContent ?? '').startsWith(faStaff.staff.expiry.field),
    );
    expect(expiryCell).toBeDefined();
    expect(expiryCell?.textContent).toMatch(/۴ دی ۱۴۰۵/);
    expect(expiryCell?.textContent).not.toContain('،');
    expect(expiryCell?.textContent).not.toContain(',');
    expect(expiryCell?.textContent).not.toContain('2026-12-25');
  });

  it('summarises a member row and opens the edit sheet with one toggle per code', async () => {
    const user = userEvent.setup();
    serveStaff([
      OWNER_MEMBER,
      staffMember(10, ['orders.read', 'orders.manage']),
      staffMember(11, ['products.read']),
    ]);
    renderStaffSection();
    const rows = await screen.findAllByTestId('staff-row');

    const summaries = screen.getAllByTestId('staff-row-permissions');
    expect(summaries).toHaveLength(rows.length);

    const staffRow = rowFor(rows, userId(10));
    const summary = within(staffRow).getByTestId('staff-row-permissions');
    // Real labels resolved through the overlay, in the member's own code set.
    expect(summary.textContent).toContain(faStaff.staff.permissions.codes.orders.read.label);
    expect(summary.textContent).toContain(faStaff.staff.permissions.codes.orders.manage.label);
    expect(summary.textContent).not.toContain(faStaff.staff.permissions.codes.products.read.label);

    await user.click(within(staffRow).getByTestId('staff-edit'));
    const sheet = await screen.findByTestId('staff-sheet');

    expect(PERMISSION_CODES).toHaveLength(11);
    expect(within(sheet).getAllByTestId('staff-permission-row')).toHaveLength(
      PERMISSION_CODES.length,
    );
    // The sheet starts from this member's own set, not an empty one.
    expect(permissionSwitch(sheet, 'orders.read')).toHaveAttribute('aria-checked', 'true');
    expect(permissionSwitch(sheet, 'orders.manage')).toHaveAttribute('aria-checked', 'true');
    expect(permissionSwitch(sheet, 'products.read')).toHaveAttribute('aria-checked', 'false');
  });

  it('confirms a removal and issues exactly one DELETE for that member', async () => {
    const user = userEvent.setup();
    serveStaff([OWNER_MEMBER, staffMember(10), staffMember(11)]);
    renderStaffSection();
    const rows = await screen.findAllByTestId('staff-row');

    const victim = rowFor(rows, userId(10));
    deleteMock.mockResolvedValue(ok(null));
    await user.click(within(victim).getByTestId('staff-remove'));

    const dialog = await screen.findByRole('dialog', {
      name: faStaff.staff.sheet.removeConfirmTitle,
    });
    // Cancelling keeps the member and sends nothing.
    await user.click(
      within(dialog).getByRole('button', { name: faStaff.staff.sheet.cancel }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getAllByTestId('staff-row')).toHaveLength(3);
    expect(deleteMock).not.toHaveBeenCalled();

    await user.click(within(victim).getByTestId('staff-remove'));
    const confirmDialog = await screen.findByRole('dialog', {
      name: faStaff.staff.sheet.removeConfirmTitle,
    });
    await user.click(
      within(confirmDialog).getByRole('button', { name: faStaff.staff.sheet.removeConfirmCta }),
    );

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledTimes(1);
    });
    expect(deleteMock).toHaveBeenCalledWith('/api/v1/merchant/staff/{userId}', {
      params: { path: { userId: userId(10) } },
    });
    // The list itself is refreshed from the server, never mutated in place.
    await waitFor(() => {
      expect(staffListCalls()).toBeGreaterThan(1);
    });
  });

  it('builds an invitation from a preset and discloses the returned link once', async () => {
    const user = userEvent.setup();
    serveStaff([OWNER_MEMBER]);
    postMock.mockResolvedValue(
      ok({ link: INVITE_LINK, invitation: invitation(1, { label: INVITE_LABEL }) }),
    );
    renderStaffSection();
    await screen.findAllByTestId('staff-row');

    await user.click(screen.getByTestId('staff-create-invite'));
    const sheet = await screen.findByTestId('staff-sheet');

    const submit = within(sheet).getByTestId('invite-submit');
    // Min-1-permission rule: nothing selected yet, so nothing can be sent.
    expect(submit).toBeDisabled();

    await user.click(presetChip(sheet, SALES_ADMIN.id));
    expect([...checkedCodes(sheet)].sort()).toEqual([...SALES_ADMIN.codes].sort());
    expect(submit).toBeEnabled();

    // Clearing every code puts the form back under the rule.
    for (const code of SALES_ADMIN.codes) {
      await user.click(permissionSwitch(sheet, code));
    }
    expect(checkedCodes(sheet)).toEqual([]);
    expect(
      within(sheet).getByText(faStaff.staff.validation.minOnePermission),
    ).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.click(presetChip(sheet, SALES_ADMIN.id));
    await user.type(within(sheet).getByLabelText(faStaff.staff.label.field), INVITE_LABEL);
    const durationSelect = within(sheet).getByLabelText(faStaff.staff.accessDuration.field);
    await user.selectOptions(durationSelect, 'custom');
    await user.type(within(sheet).getByLabelText(faStaff.staff.accessDuration.daysField), '14');
    expect(within(sheet).getByText(faStaff.staff.invite.linkValidity24Hours)).toBeInTheDocument();
    await user.click(submit);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
    // Full array, trimmed label, the chosen lifetime — one request, no delta.
    expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/staff/invitations', {
      body: {
        permissions: [...SALES_ADMIN.codes],
        label: INVITE_LABEL,
        accessDurationDays: 14,
      },
    });

    const link = await within(sheet).findByTestId('invite-link');
    expect(link.textContent).toBe(INVITE_LINK);
    expect(within(sheet).getByTestId('invite-copy')).toBeInTheDocument();
    expect(within(sheet).getByTestId('invite-share')).toBeInTheDocument();

    // The «link ready» panel states the expiry as a Jalali date, never the raw ISO string.
    const createdExpiry = Array.from(sheet.querySelectorAll('p')).find((node) =>
      (node.textContent ?? '').startsWith(faStaff.staff.expiry.field),
    );
    expect(createdExpiry).toBeDefined();
    expect(createdExpiry?.textContent).toMatch(/دی ۱۴۰۵/);
    expect(createdExpiry?.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(sheet.textContent ?? '').not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

    await user.click(within(sheet).getByTestId('invite-copy'));
    expect(clipboardMock).toHaveBeenCalledWith(INVITE_LINK);

    await user.click(within(sheet).getByTestId('invite-share'));
    expect(shareMock).toHaveBeenCalledWith(
      expect.stringContaining(encodeURIComponent(INVITE_LINK)),
    );
  });

  it('never writes the link to console and discloses the token in one node only', async () => {
    const user = userEvent.setup();
    const consoleSpies = (['log', 'info', 'debug', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    serveStaff([OWNER_MEMBER]);
    postMock.mockResolvedValue(ok({ link: INVITE_LINK, invitation: invitation(1) }));

    try {
      renderStaffSection();
      await screen.findAllByTestId('staff-row');
      await user.click(screen.getByTestId('staff-create-invite'));
      const sheet = await screen.findByTestId('staff-sheet');
      await user.click(presetChip(sheet, SALES_ADMIN.id));
      // Empty label is sent as `null`; the default access duration is one month.
      await user.click(within(sheet).getByTestId('invite-submit'));

      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(1);
      });
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/staff/invitations', {
        body: { permissions: [...SALES_ADMIN.codes], label: null, accessDurationDays: 30 },
      });

      const link = await within(sheet).findByTestId('invite-link');
      const linkText = link.textContent ?? '';
      expect(linkText).toBe(INVITE_LINK);

      // The copy button reads the very node the owner is looking at.
      await user.click(within(sheet).getByTestId('invite-copy'));
      expect(clipboardMock).toHaveBeenCalledTimes(1);
      expect(clipboardMock.mock.calls[0]?.[0]).toBe(linkText);

      // The token surfaces exactly once in the rendered document (§5.1).
      expect((document.body.textContent ?? '').split(INVITE_TOKEN)).toHaveLength(2);
      const bodyWithoutLink = (document.body.textContent ?? '').replace(linkText, '');
      expect(bodyWithoutLink).not.toContain(INVITE_TOKEN);
      expect(bodyWithoutLink).not.toContain(INVITE_LINK);

      // …and is never logged: no console line carries the link or the token.
      const logged = consoleSpies.flatMap((spy) =>
        spy.mock.calls.map((args) =>
          args
            .map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg)))
            .join(' '),
        ),
      );
      expect(logged.some((line) => line.includes(INVITE_TOKEN))).toBe(false);
      expect(logged.some((line) => line.includes(INVITE_LINK))).toBe(false);
    } finally {
      for (const spy of consoleSpies) {
        spy.mockRestore();
      }
    }
  });

  it('revokes an open invitation and drops the row after the refetch', async () => {
    const user = userEvent.setup();
    const openInvitation = invitation(1, { label: 'دستیار فروش' });
    const expiredInvitation = invitation(2, {
      label: 'قدیمی',
      status: 'expired',
      expiresAt: '2026-12-01T08:00:00Z',
    });
    serveStaff([OWNER_MEMBER], [openInvitation, expiredInvitation]);

    deleteMock.mockImplementation(async (input) => {
      if (input === '/api/v1/merchant/staff/invitations/{invitationId}') {
        invitationRows = invitationRows.filter((row) => row.id !== openInvitation.id);
      }
      return { data: null, response: new Response() } as never;
    });

    renderStaffSection();
    const rows = await screen.findAllByTestId('invite-row');
    expect(rows).toHaveLength(2);

    const openRow = rows.find((row) => row.getAttribute('data-status') === 'open');
    if (!openRow) {
      throw new Error('the open invitation row is missing');
    }
    expect(within(openRow).getByTestId('invite-revoke')).toBeInTheDocument();
    // §5.1 — the list endpoint carries no token, so a refresh can never re-derive
    // a shareable link. There is nothing to copy or share on an existing row.
    expect(screen.queryByTestId('invite-link')).toBeNull();
    expect(screen.queryByTestId('invite-copy')).toBeNull();
    expect(screen.queryByTestId('invite-share')).toBeNull();
    // Expired rows are muted history: no action at all.
    const expiredRow = rows.find((row) => row.getAttribute('data-status') === 'expired');
    if (!expiredRow) {
      throw new Error('the expired invitation row is missing');
    }
    expect(within(expiredRow).queryByTestId('invite-revoke')).toBeNull();

    await user.click(within(openRow).getByTestId('invite-revoke'));
    const dialog = await screen.findByRole('dialog', {
      name: faStaff.staff.owner.revokeInvitation,
    });
    await user.click(
      within(dialog).getByRole('button', { name: faStaff.staff.sheet.removeConfirmCta }),
    );

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledTimes(1);
    });
    expect(deleteMock).toHaveBeenCalledWith(
      '/api/v1/merchant/staff/invitations/{invitationId}',
      { params: { path: { invitationId: openInvitation.id } } },
    );

    await waitFor(() => {
      expect(
        document.querySelector(`[data-invitation-id="${openInvitation.id}"]`),
      ).toBeNull();
    });
    expect(screen.getAllByTestId('invite-row')).toHaveLength(1);
  });

  it('renders one terminal error on 403 permission_denied and never retries', async () => {
    let staffCalls = 0;
    getMock.mockImplementation(async (input) => {
      if (input === '/api/v1/merchant/staff') {
        staffCalls += 1;
        return {
          error: { code: 'permission_denied', detail: 'Forbidden' },
          response: new Response(null, { status: 403 }),
        } as never;
      }
      return ok([]);
    });

    renderStaffSection();

    const error = await screen.findByTestId('staff-error');
    expect(screen.getAllByTestId('staff-error')).toHaveLength(1);
    expect(error).toHaveAttribute('role', 'alert');
    // Localized through `errors.<code>`, never the server's English detail.
    expect(error.textContent).toBe(baseCopy('errors.permission_denied'));

    // §4.1 — one message, no retry loop: neither the app default (`retry: 1`)
    // nor a second paint may ask again.
    expect(staffCalls).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(staffCalls).toBe(1);
    expect(screen.getAllByTestId('staff-error')).toHaveLength(1);
    // And the surface never half-renders around the failure.
    expect(screen.queryAllByTestId('staff-row')).toHaveLength(0);
  });
});

type Tree = Record<string, unknown>;

/** Flattens a locale file to `path -> copy`; keys are the same call minus values. */
function flatCopy(value: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (typeof value === 'string') {
    out.set(prefix, value);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => flatCopy(child, `${prefix}[${index}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Tree)) {
      flatCopy(child, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

function diskCopy(name: string): Map<string, string> {
  const raw = readFileSync(path.join(process.cwd(), 'src', 'locales', `${name}.json`), 'utf8');
  return flatCopy(JSON.parse(raw) as Tree);
}

const BASE_FA = diskCopy('fa');

function baseCopy(key: string): string {
  const value = BASE_FA.get(key);
  if (value === undefined) {
    throw new Error(`missing base copy for ${key}`);
  }
  return value;
}

/** The three modules this file owns the copy contract for. */
const COMPONENT_SOURCES = [
  path.join('src', 'features', 'merchant', 'StaffSectionBody.tsx'),
  path.join('src', 'features', 'merchant', 'StaffSheet.tsx'),
  path.join('src', 'features', 'merchant', 'StaffPermissionToggles.tsx'),
  path.join('src', 'features', 'merchant', 'staff-presets.ts'),
];

/** A `t()` template is a family of keys once the catalogue is substituted in. */
function expandTemplate(template: string): string[] {
  if (template.includes('${code}')) {
    return PERMISSION_CODES.map((code) => template.replace('${code}', code));
  }
  if (template.includes('${preset.id}')) {
    return STAFF_PRESETS.map((preset) => template.replace('${preset.id}', preset.id));
  }
  return [template];
}

/**
 * Every `staff.*` key the three components resolve: the literal `t('staff.…')`
 * arguments plus the two dynamic families (`staff.permissions.codes.${code}.*`
 * reaches `t()` through `permissionLabelKey`, so that family is expanded from the
 * catalogue in the caller rather than by this regex).
 */
function staffKeysReadByComponents(): string[] {
  const keys = new Set<string>();
  for (const file of COMPONENT_SOURCES) {
    const source = readFileSync(path.join(process.cwd(), file), 'utf8');
    for (const match of source.matchAll(/\bt\(\s*'(staff\.[\w.]+)'/g)) {
      const key = match[1];
      if (key) {
        keys.add(key);
      }
    }
    for (const match of source.matchAll(/\bt\(\s*`(staff[^`]*)`/g)) {
      const template = match[1];
      if (template) {
        expandTemplate(template).forEach((key) => keys.add(key));
      }
    }
  }
  return [...keys];
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

describe('v080 staff overlay — i18n parity (fa == en)', () => {
  it('has a label and a description for every staff.* key the surface reads', () => {
    const faKeys = new Set(diskCopy('v080-staff.fa').keys());
    const enKeys = new Set(diskCopy('v080-staff.en').keys());

    expect(faKeys.size).toBeGreaterThan(0);
    // The two files are one namespace: same keys, so neither language can drift.
    expect([...enKeys].sort()).toEqual([...faKeys].sort());

    // Every key the three components resolve.
    const readKeys = staffKeysReadByComponents();
    expect(readKeys.length).toBeGreaterThan(20);

    // Plus the two families the regex cannot see: `permissionLabelKey(code)` and
    // `permissionDescriptionKey(code)` (`StaffSectionBody` renders both through
    // `labelsOf`, so a missing one paints a raw key path next to a member's name).
    for (const code of PERMISSION_CODES) {
      readKeys.push(`staff.permissions.codes.${code}.label`);
      readKeys.push(`staff.permissions.codes.${code}.description`);
    }

    const missingFa = [...new Set(readKeys)].filter((key) => !faKeys.has(key)).sort();
    const missingEn = [...new Set(readKeys)].filter((key) => !enKeys.has(key)).sort();
    expect({ missingFa, missingEn }).toEqual({ missingFa: [], missingEn: [] });
  });
});
