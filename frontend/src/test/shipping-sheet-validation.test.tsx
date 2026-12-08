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
 * W5-1 — the sheet switch is `instantDelivery` (default off for a new method, on for an
 * existing `requiresAddress: false` method) and the request body keeps
 * `requiresAddress: !instantDelivery` on both create and update.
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

describe('shipping method sheet — free-above amount is a money field', () => {
  it('drops a non-numeric amount and posts the raw digits instead of blocking', async () => {
    const user = userEvent.setup();
    renderSheet();

    const field = await screen.findByLabelText(/Free shipping over/);
    expect(field).toHaveAttribute('aria-invalid', 'false');
    expect(field).not.toHaveAttribute('aria-describedby');

    // F8 — the money field only ever holds digits, so `abc` cannot invalidate the form.
    await user.type(field, 'abc');
    expect(field).toHaveValue('');
    expect(field).not.toHaveAttribute('aria-invalid', 'true');

    // Grouped while typing, raw on the wire.
    await user.type(field, '1250000');
    expect(field).toHaveValue('1,250,000');

    await user.type(screen.getByLabelText('Method name'), 'Courier');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = (postMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.freeAboveAmount).toBe(1250000);
    expect(screen.getByLabelText('Method name')).not.toHaveAttribute('aria-invalid', 'true');
  });
});

describe('shipping method sheet — instant-delivery switch (W5-1)', () => {
  it('defaults off for a new method and sends requiresAddress: true', async () => {
    const user = userEvent.setup();
    renderSheet();

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    // The row keeps a real, persistent <label>, not just the accessible name.
    const label = document.querySelector('label[for="ship-requires-address"]');
    expect(label).not.toBeNull();
    expect(label?.textContent).toContain(SWITCH_LABEL);
    // The hint is the positive instruction: turn it ON for digital pickup.
    expect(
      screen.getByText("Turn on for digital products or services that don't require a shipping address."),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Method name'), 'Express Post');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const [path, init] = postMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/shipping-methods');
    const body = (init as unknown as { body: Record<string, unknown> }).body;
    expect(body.requiresAddress).toBe(true);
  });

  it('sends requiresAddress: false once the merchant turns the switch on', async () => {
    const user = userEvent.setup();
    renderSheet();

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    await user.type(screen.getByLabelText('Method name'), 'Instant delivery');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = (postMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.requiresAddress).toBe(false);
  });

  it('opens an existing instant method with the switch on and round-trips requiresAddress: false', async () => {
    const user = userEvent.setup();
    renderSheet(digitalMethod);

    const toggle = await screen.findByRole('switch', { name: SWITCH_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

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
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.requiresAddress).toBe(true);
  });
});
