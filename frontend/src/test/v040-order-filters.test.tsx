import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CARRIER_LENGTH, MAX_STATUS_FILTERS, OrderFilterSheet } from '@/features/merchant/OrderFilterSheet';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { AdvancedFilters } from '@/features/merchant/OrderFilterSheet';

/**
 * v0.4.0 §2.9 (F1.2/F1.7) — the new filter axes in the sheet.
 *
 * The sheet is a draft: every control only reports through `onAdvancedChange`, and
 * nothing leaves the drawer until «Apply». These tests pin that contract, the
 * status/statuses exclusivity the page relies on, and the hard caps that keep the
 * server from receiving a filter it would reject with `invalid_filter`.
 */

const STATUS_OPTIONS = Array.from({ length: 8 }, (_, index) => ({
  value: `Status${index + 1}`,
  label: `Label ${index + 1}`,
}));

const PAYMENT_OPTIONS = [
  { value: 'CardToCard', label: 'Card to card' },
  { value: 'Cash', label: 'Cash' },
];

function setup(advanced: AdvancedFilters = {}, opsEnabled = true) {
  const handlers = {
    onStatusChange: vi.fn(),
    onPaymentChange: vi.fn(),
    onAdvancedChange: vi.fn(),
    onClear: vi.fn(),
    onApply: vi.fn(),
    onClose: vi.fn(),
  };
  render(
    <DirectionProvider dir="ltr">
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <OrderFilterSheet
          open
          tenantKey="tenant-1"
          shopSlug="shop-1"
          status={undefined}
          payment={undefined}
          advanced={advanced}
          opsEnabled={opsEnabled}
          statusOptions={STATUS_OPTIONS}
          paymentOptions={PAYMENT_OPTIONS}
          {...handlers}
        />
      </QueryClientProvider>
    </DirectionProvider>,
  );
  return handlers;
}

function lastAdvanced(handler: ReturnType<typeof vi.fn>): AdvancedFilters {
  const calls = handler.mock.calls;
  return (calls[calls.length - 1]?.[0] ?? {}) as AdvancedFilters;
}

beforeEach(() => {
  setAppLanguage('en');
});

describe('order filter sheet — v0.4.0 axes', () => {
  it('hides the tracking and carrier controls while `orders.bulkAtomic` is off', () => {
    setup({}, false);

    expect(screen.queryByText('Shipment tracking')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Carrier')).not.toBeInTheDocument();
  });

  it('maps the shipment-tracking toggle onto `hasTracking`', async () => {
    const handlers = setup();

    const group = screen.getByRole('radiogroup', { name: 'Shipment tracking' });
    await userEvent.click(within(group).getByRole('radio', { name: 'Has tracking' }));
    expect(lastAdvanced(handlers.onAdvancedChange)).toMatchObject({ hasTracking: 'with' });
  });

  it('renders the carrier draft and caps the field at 64 characters', async () => {
    vi.useFakeTimers();
    setup({ carrier: 'Post Pishtaz' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();
    const carrier = screen.getByLabelText('Carrier') as HTMLInputElement;

    expect(carrier.value).toBe('Post Pishtaz');
    // The query builder trims again on commit; the field is the first guard.
    expect(carrier.maxLength).toBe(MAX_CARRIER_LENGTH);
  });

  it('disables further multi-status chips once six are chosen', async () => {
    vi.useFakeTimers();
    const chosen = STATUS_OPTIONS.slice(0, MAX_STATUS_FILTERS).map((option) => option.value);
    setup({ statuses: chosen });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();

    // The seventh chip must not be clickable: the server rejects `invalid_filter`
    // above six, and the drawer never lets the draft reach that state.
    expect(screen.getByRole('button', { name: 'Label 7' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Label 1' })).toBeEnabled();
  });

  it('reports clear-all from the footer without committing', async () => {
    const handlers = setup({ statuses: ['Status1'], hasTracking: 'with', carrier: 'Post' });

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(handlers.onClear).toHaveBeenCalledTimes(1);
    expect(handlers.onApply).not.toHaveBeenCalled();
  });
});
