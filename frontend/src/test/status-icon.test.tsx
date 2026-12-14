import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@/shared/lib/i18n';
import { OrderStatusBadge, AvailabilityBadge } from '@/shared/ui/status-badge';
import { PaymentStatusBadge } from '@/shared/ui/payment-badge';
import { StatusIcon } from '@/shared/ui/status-icon';
import { STATUS_ICONS, type StatusIconKey } from '@/shared/ui/status-icon-map';

/**
 * v0.6.0 §2 "beyond colour" — every status badge carries a distinct shape.
 *
 * The glyph is decorative (the badge text is the accessible name), so the tests
 * assert the two things the palettes cannot: a stable `data-status-icon` per
 * state, and `aria-hidden` so a screen reader never reads the icon name twice.
 */
const ORDER_STATUSES = [
  ['Pending', 'order.pending'],
  ['Confirmed', 'order.confirmed'],
  ['Preparing', 'order.preparing'],
  ['Shipped', 'order.shipped'],
  ['Delivered', 'order.delivered'],
  ['Cancelled', 'order.cancelled'],
] as const;

const PAYMENT_STATUSES = [
  ['AwaitingReceipt', 'payment.awaiting_receipt'],
  ['ReceiptSubmitted', 'payment.receipt_submitted'],
  ['Verified', 'payment.verified'],
  ['Rejected', 'payment.rejected'],
] as const;

const STOCK_LEVELS = [
  ['in_stock', 'stock.in_stock'],
  ['low', 'stock.low'],
  ['out_of_stock', 'stock.out_of_stock'],
] as const;

const ALL_KEYS = Object.keys(STATUS_ICONS) as StatusIconKey[];

describe('status-icon map', () => {
  it('covers the order, payment, stock, digital and campaign states', () => {
    expect(ALL_KEYS).toHaveLength(23);
    for (const prefix of ['order.', 'payment.', 'stock.', 'digital.', 'campaign.']) {
      expect(ALL_KEYS.filter((key) => key.startsWith(prefix)).length, prefix).toBeGreaterThan(0);
    }
    // The two lanes that reuse this map in the same wave.
    for (const key of [
      'digital.pending',
      'digital.delivered',
      'digital.out_of_stock',
      'digital.failed',
      'campaign.queued',
      'campaign.sending',
      'campaign.completed',
      'campaign.cancelled',
      'campaign.failed',
    ] as StatusIconKey[]) {
      expect(STATUS_ICONS[key], `${key} is missing from STATUS_ICONS`).toBeDefined();
    }
  });

  it.each(ALL_KEYS)('renders %s as an aria-hidden decorative glyph', (key) => {
    render(<StatusIcon statusKey={key} />);
    const hook = document.querySelector(`[data-status-icon="${key}"]`);
    expect(hook, `${key} did not render a data-status-icon hook`).not.toBeNull();
    expect(hook?.getAttribute('aria-hidden')).toBe('true');
    const svg = hook?.querySelector('svg');
    expect(svg, `${key} did not render an svg`).not.toBeNull();
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
  });

  it('uses a different shape per state inside each badge family', () => {
    // Cross-family reuse is intentional (`XCircle` always means "not going ahead"),
    // so distinctness is asserted per family — that is what a shopper compares.
    for (const prefix of ['order.', 'payment.', 'stock.', 'digital.', 'campaign.']) {
      const glyphs = ALL_KEYS.filter((key) => key.startsWith(prefix)).map((key) => STATUS_ICONS[key]);
      expect(new Set(glyphs).size, `${prefix} reuses one glyph for several states`).toBe(glyphs.length);
    }
  });
});

describe('status badges are wired to the shared icon map', () => {
  it.each(ORDER_STATUSES)('order %s renders the %s glyph', (status, expected) => {
    render(<OrderStatusBadge status={status} />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe(expected);
    // The text stays: the icon differentiates, it never replaces the label.
    expect(document.querySelector('[data-status-icon]')?.parentElement?.textContent).toBeTruthy();
  });

  it.each(PAYMENT_STATUSES)('payment %s renders the %s glyph', (status, expected) => {
    render(<PaymentStatusBadge status={status} />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe(expected);
  });

  it('renders nothing for a payment that is not required', () => {
    const { container } = render(<PaymentStatusBadge status="NotRequired" />);
    expect(container.querySelector('[data-status-icon]')).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it.each(STOCK_LEVELS)('stock level %s renders the %s glyph', (level, expected) => {
    render(<AvailabilityBadge available={level !== 'out_of_stock'} stockLevel={level} />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe(expected);
  });

  it('keeps the legacy boolean contract for existing call sites', () => {
    const { unmount } = render(<AvailabilityBadge available />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe('stock.in_stock');
    expect(document.querySelector('[data-status-icon]')?.parentElement?.textContent).toBeTruthy();
    unmount();

    render(<AvailabilityBadge available={false} />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe('stock.out_of_stock');
  });

  it('keeps the unknown-status fallback (a new backend state cannot blank a row)', () => {
    render(<OrderStatusBadge status="SomethingNew" />);
    expect(document.querySelector('[data-status-icon]')?.getAttribute('data-status-icon')).toBe('order.pending');
  });
});
