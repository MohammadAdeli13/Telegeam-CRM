import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CurrencyChangeWizard } from '@/features/merchant/CurrencyChangeWizard';
import { isAutoFixedRatioPair, isModeAllowed } from '@/features/merchant/currency-wizard-rules';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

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

const previewResponse = {
  tenantId: '00000000-0000-0000-0000-000000000010',
  fromCurrency: 'IRT',
  targetCurrency: 'USD',
  mode: 'CustomExchangeRate',
  effectiveExchangeRate: 0.000017,
  roundingStep: 0.01,
  productCount: 2,
  shippingMethodCount: 1,
  roundedItems: 1,
  samples: [
    {
      itemType: 'Product',
      itemId: '00000000-0000-0000-0000-000000000020',
      name: 'Coffee beans',
      amountKind: 'Price',
      oldAmount: 1250000,
      newAmount: 21.25,
    },
  ],
  productTotals: { itemCount: 2, beforeTotal: 2500000, afterTotal: 42.5 },
  shippingTotals: { itemCount: 1, beforeTotal: 50000, afterTotal: 0.85 },
  requiresAcknowledgeNoConversion: false,
};

const applyResponse = {
  ...previewResponse,
  appliedAt: '2026-11-30T00:00:00Z',
};

function renderWizard(overrides?: {
  role?: string;
  onApplied?: (currency: string) => void;
  onReloadShop?: () => void;
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onApplied = overrides?.onApplied ?? vi.fn();
  const onReloadShop = overrides?.onReloadShop ?? vi.fn();

  render(
    <QueryClientProvider client={client}>
      <CurrencyChangeWizard
        currentCurrency="IRT"
        role={overrides?.role ?? 'MerchantOwner'}
        onApplied={onApplied}
        onReloadShop={onReloadShop}
      />
    </QueryClientProvider>,
  );

  return { onApplied, onReloadShop };
}

describe('CurrencyChangeWizard', () => {
  const postMock = vi.mocked(apiClient.POST);

  beforeEach(() => {
    postMock.mockReset();
    // Silent seed: a test does not simulate the user's language toggle, and the
    // storage posture assertion below requires an untouched localStorage.
    setAppLanguage('en', { explicit: false });
  });

  it('enforces the mode × currency-pair matrix', () => {
    expect(isAutoFixedRatioPair('IRR', 'IRT')).toBe(true);
    expect(isAutoFixedRatioPair('IRT', 'IRR')).toBe(true);
    expect(isAutoFixedRatioPair('IRT', 'USD')).toBe(false);

    expect(isModeAllowed('IRR', 'IRT', 'AutoFixedRatio')).toBe(true);
    expect(isModeAllowed('IRR', 'IRT', 'CustomExchangeRate')).toBe(false);
    expect(isModeAllowed('IRT', 'USD', 'AutoFixedRatio')).toBe(false);
    expect(isModeAllowed('IRT', 'USD', 'CustomExchangeRate')).toBe(true);
    expect(isModeAllowed('IRT', 'USD', 'KeepRawNumbers')).toBe(true);
  });

  it('disables legal-option violations in the mode select', async () => {
    const user = userEvent.setup();
    renderWizard();

    await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    expect(screen.getByRole('option', { name: /Fixed ratio/ })).toBeEnabled();
    expect(screen.getByRole('option', { name: /Custom exchange rate/ })).toBeDisabled();

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    expect(screen.getByRole('option', { name: /Fixed ratio/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /Custom exchange rate/ })).toBeEnabled();
  });

  it('hides conversion mode and rate until a different target currency is chosen', () => {
    renderWizard();

    // UX-01: only the target picker is on the primary surface before a selection.
    expect(screen.getByLabelText('New currency')).toBeInTheDocument();
    expect(screen.queryByLabelText('Conversion mode')).toBeNull();
    expect(screen.queryByLabelText(/how many/)).toBeNull();
    expect(screen.queryByLabelText(/Rounding step/)).toBeNull();

    // The active currency can never be the target of its own conversion sentence.
    expect(screen.queryByText(/Toman = how many Toman/)).toBeNull();
    expect(screen.queryByText(/how many Toman/)).toBeNull();
  });

  it('reveals the mode and a rate label naming the localized new currency, never the active one', async () => {
    const user = userEvent.setup();
    renderWizard();

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');

    expect(screen.getByLabelText('Conversion mode')).toHaveValue('CustomExchangeRate');

    const rate = screen.getByLabelText('1 Toman = how many Dollar?');
    expect(rate).toHaveAttribute('inputmode', 'decimal');
    expect(rate).toHaveAttribute('dir', 'ltr');
    expect(rate).toHaveAttribute('autocomplete', 'off');

    const step = screen.getByLabelText('Rounding step (Dollar)');
    expect(step).toHaveAttribute('inputmode', 'decimal');
    expect(step).toHaveAttribute('dir', 'ltr');
    expect(step).toHaveAttribute('autocomplete', 'off');

    // §3.1 — the wire codes never reach the label; only the display labels do.
    expect(screen.queryByLabelText('1 Toman = how many Toman?')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(/\bIRT\b|\bUSD\b/);
  });

  it('labels the pair and the rounding step in Persian without wire codes', async () => {
    const user = userEvent.setup();
    setAppLanguage('fa');
    renderWizard();

    await user.selectOptions(screen.getByLabelText('واحد پول جدید'), 'USD');

    expect(screen.getByLabelText('۱ تومان = چند دلار؟')).toBeInTheDocument();
    expect(screen.getByLabelText('گام رند کردن (دلار)')).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(/\bIRT\b|\bUSD\b/);
  });

  it('requires acknowledgement before KeepRawNumbers can be previewed', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({ data: previewResponse, response: new Response() } as never);
    renderWizard();

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    await user.selectOptions(screen.getByLabelText('Conversion mode'), 'KeepRawNumbers');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));

    expect(
      screen.getByText(
        'To change the currency without conversion you must confirm the numbers are already in the new currency.',
      ),
    ).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: 'I confirm the numbers stay untouched' }));
    await user.click(screen.getByRole('button', { name: 'Preview change' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const previewCall = (postMock.mock.calls as unknown as [
      string,
      { body?: Record<string, unknown> },
    ][])[0];
    expect(previewCall?.[0]).toBe('/api/v1/merchant/shop/currency-change-preview');
    expect(previewCall?.[1]?.body).toMatchObject({
      targetCurrency: 'USD',
      mode: 'KeepRawNumbers',
      acknowledgeNoConversion: true,
    });
  });

  it('previews then applies with fromCurrency = current shop currency', async () => {
    const user = userEvent.setup();
    const onApplied = vi.fn();
    postMock
      .mockResolvedValueOnce({ data: previewResponse, response: new Response() } as never)
      .mockResolvedValueOnce({ data: applyResponse, response: new Response() } as never);

    renderWizard({ onApplied });

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    await user.type(screen.getByLabelText(/how many/), '0.000017');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));

    expect(await screen.findByRole('heading', { name: 'Preview' })).toBeInTheDocument();
    expect(screen.getByText('Coffee beans')).toBeInTheDocument();
    // §3.1 — the pair sentence names localized labels, not wire codes.
    expect(screen.getByText(/From Toman to Dollar/)).toBeInTheDocument();
    expect(screen.queryByText(/From IRT to USD/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Confirm and convert prices' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    const applyCall = (postMock.mock.calls as unknown as [
      string,
      { body?: Record<string, unknown> },
    ][])[1];
    expect(applyCall?.[0]).toBe('/api/v1/merchant/shop/change-currency');
    expect(applyCall?.[1]?.body).toMatchObject({
      fromCurrency: 'IRT',
      targetCurrency: 'USD',
      mode: 'CustomExchangeRate',
      exchangeRate: 0.000017,
    });

    expect(await screen.findByText('Shop currency changed')).toBeInTheDocument();
    expect(await screen.findByText('Every price was converted to Dollar.')).toBeInTheDocument();
    expect(onApplied).toHaveBeenCalledWith('USD');
  });

  it('restarts the wizard and reloads the shop on a stale preview (400)', async () => {
    const user = userEvent.setup();
    const onReloadShop = vi.fn();
    const onApplied = vi.fn();
    postMock
      .mockResolvedValueOnce({ data: previewResponse, response: new Response() } as never)
      .mockResolvedValueOnce({
        error: { code: 'currency_change_stale_preview', status: 400 },
        response: new Response(),
      } as never);

    renderWizard({ onReloadShop, onApplied });

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    await user.type(screen.getByLabelText(/how many/), '0.000017');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    await screen.findByRole('heading', { name: 'Preview' });

    await user.click(screen.getByRole('button', { name: 'Confirm and convert prices' }));

    expect(
      await screen.findByText(
        'The shop currency changed since the preview. Data was refreshed; please run the steps again.',
      ),
    ).toBeInTheDocument();
    expect(onReloadShop).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByLabelText('New currency')).toBeInTheDocument();
  });

  it('renders only the forbidden notice for a non-owner and never calls an endpoint', async () => {
    renderWizard({ role: 'MerchantStaff' });

    expect(screen.getByText('Only the shop owner can change the shop currency.')).toBeInTheDocument();
    expect(screen.queryByLabelText('New currency')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview change' })).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps the mode legal when the pair changes and clears a stale acknowledgement', async () => {
    const user = userEvent.setup();
    const ackBox = () => screen.getByRole('checkbox', { name: 'I confirm the numbers stay untouched' });
    renderWizard();

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    expect(screen.getByLabelText('Conversion mode')).toHaveValue('CustomExchangeRate');
    await user.type(screen.getByLabelText(/how many/), '0.000017');

    // A fixed-ratio pair cannot keep CustomExchangeRate, so the mode must be corrected.
    await user.selectOptions(screen.getByLabelText('New currency'), 'IRR');
    expect(screen.getByLabelText('Conversion mode')).toHaveValue('AutoFixedRatio');
    expect(screen.queryByLabelText(/how many/)).toBeNull();

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    await user.selectOptions(screen.getByLabelText('Conversion mode'), 'KeepRawNumbers');
    await user.click(ackBox());
    expect(ackBox()).toBeChecked();

    // A different target invalidates the acknowledgement: the merchant must confirm again.
    await user.selectOptions(screen.getByLabelText('New currency'), 'EUR');
    expect(screen.getByLabelText('Conversion mode')).toHaveValue('KeepRawNumbers');
    expect(ackBox()).not.toBeChecked();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('leaves localStorage and sessionStorage untouched across preview and apply', async () => {
    const user = userEvent.setup();
    postMock
      .mockResolvedValueOnce({ data: previewResponse, response: new Response() } as never)
      .mockResolvedValueOnce({ data: applyResponse, response: new Response() } as never);

    renderWizard();
    const before = {
      local: readStorage(window.localStorage),
      session: readStorage(window.sessionStorage),
    };

    await user.selectOptions(screen.getByLabelText('New currency'), 'USD');
    await user.type(screen.getByLabelText(/how many/), '0.000017');
    await user.click(screen.getByRole('button', { name: 'Preview change' }));
    await screen.findByRole('heading', { name: 'Preview' });
    await user.click(screen.getByRole('button', { name: 'Confirm and convert prices' }));
    await screen.findByText('Shop currency changed');

    expect(readStorage(window.localStorage)).toEqual(before.local);
    expect(readStorage(window.sessionStorage)).toEqual(before.session);
    expect(window.localStorage.length).toBe(0);
  });
});

function readStorage(storage: Storage): Record<string, string> {
  const entries: Record<string, string> = {};
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key) {
      entries[key] = storage.getItem(key) ?? '';
    }
  }
  return entries;
}
