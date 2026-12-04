import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ShippingMethodModal } from '@/features/merchant/ShippingMethodModal';
import { apiClient } from '@/shared/api/client';
import type { components } from '@/types/api';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * M5 (qa-review chunk 5): `freeAboveAmount` used to set `aria-invalid` and render nothing,
 * so typing `abc` invalidated the form with no visible reason. The field now owns an inline
 * error element and an `aria-describedby` link to it.
 *
 * W4-2 extends this file: the digital/instant switch defaults to on for a new method, off
 * for an existing `requiresAddress: false` method, and the submitted body carries the
 * boolean on both create and update.
 */
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async () => ({ data: null, response: new Response() })),
      POST: vi.fn(async () => ({ data: null, response: new Response() })),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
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

type ShippingMethodDto = components['schemas']['ShippingMethodDto'];

const digitalMethod: ShippingMethodDto = {
  id: '00000000-0000-4000-8000-000000000301',
  name: 'Digital delivery',
  description: null,
  price: 0,
  freeAboveAmount: null,
  isPayAtDestination: false,
  requiresAddress: false,
  estimatedDaysText: null,
  sortOrder: 0,
  isActive: true,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
};

const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);
const SWITCH_LABEL = 'Instant delivery / no address needed';

function renderSheet(editing: ShippingMethodDto | null = null) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <ShippingMethodModal tenantKey="noor-gallery" currency="IRT" editing={editing} onClose={() => {}} />
    </AppProviders>,
  );
}

beforeEach(() => {
  setAppLanguage('en');
  postMock.mockClear();
  patchMock.mockClear();
});

describe('shipping method sheet — invalid free-above amount is announced', () => {
  it('shows a described error instead of silently blocking submit', async () => {
    const user = userEvent.setup();
    renderSheet();

    const field = await screen.findByLabelText(/Free shipping over/);
    expect(field).toHaveAttribute('aria-invalid', 'false');
    expect(field).not.toHaveAttribute('aria-describedby');

    await user.type(field, 'abc');
    await user.type(screen.getByLabelText('Method name'), 'Courier');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const error = await screen.findByText(
      'Free-above amount must be a valid non-negative number.',
    );
    expect(error).toHaveAttribute('id', 'ship-free-above-error');
    expect(error).toHaveAttribute('role', 'status');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAttribute('aria-describedby', 'ship-free-above-error');
    expect(screen.getByLabelText('Method name')).not.toHaveAttribute('aria-invalid', 'true');
    expect(postMock).not.toHaveBeenCalled();
  });
});

describe('shipping method sheet — digital/instant switch (W4-2)', () => {
  it('defaults on for a new method and sends true in the create body', async () => {
    const user = userEvent.setup();
    renderSheet();

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    // The row keeps a real, persistent <label>, not just the accessible name.
    const label = document.querySelector('label[for="ship-requires-address"]');
    expect(label).not.toBeNull();
    expect(label?.textContent).toContain(SWITCH_LABEL);
    expect(
      screen.getByText('Turn off for digital goods or pickup at the shop.'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Method name'), 'Express Post');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const [path, init] = postMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/shipping-methods');
    const body = (init as unknown as { body: Record<string, unknown> }).body;
    expect(body.requiresAddress).toBe(true);
  });

  it('opens off for an edited digital method and sends false in the patch body', async () => {
    const user = userEvent.setup();
    renderSheet(digitalMethod);

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const [path, init] = patchMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/shipping-methods/{id}');
    const body = (init as unknown as { body: Record<string, unknown> }).body;
    expect(body.requiresAddress).toBe(false);
  });

  it('sends true when the merchant turns the edited method back into a physical one', async () => {
    const user = userEvent.setup();
    renderSheet(digitalMethod);

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.requiresAddress).toBe(true);
  });
});
