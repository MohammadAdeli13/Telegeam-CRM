import { useTranslation } from 'react-i18next';
import { Badge } from './badge';
import { StatusIcon } from './status-icon';
import type { StatusIconKey } from './status-icon-map';

/**
 * Wave 9 §1.3 — status chips are subtle pills, never theme-filled controls.
 *
 * `Badge` carries the role tint plus the 40 % role-foreground border; the icon
 * (or a leading dot, for the availability chip) keeps status from being
 * colour-alone. `Confirmed` and `Shipped` deliberately use the new `info`
 * variant: their old `default` treatment was the exact "badge looks like a
 * theme button" collision the owner reported.
 */
export type OrderStatusValue =
  | 'Pending'
  | 'Confirmed'
  | 'Preparing'
  | 'Shipped'
  | 'Delivered'
  | 'Cancelled';

const STATUS_META: Record<
  OrderStatusValue,
  {
    variant: 'warning' | 'info' | 'secondary' | 'success' | 'destructive';
    statusKey: StatusIconKey;
  }
> = {
  Pending: { variant: 'warning', statusKey: 'order.pending' },
  Confirmed: { variant: 'info', statusKey: 'order.confirmed' },
  Preparing: { variant: 'secondary', statusKey: 'order.preparing' },
  Shipped: { variant: 'info', statusKey: 'order.shipped' },
  Delivered: { variant: 'success', statusKey: 'order.delivered' },
  Cancelled: { variant: 'destructive', statusKey: 'order.cancelled' },
};

export function OrderStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const known = status in STATUS_META ? (status as OrderStatusValue) : 'Pending';
  const meta = STATUS_META[known];

  return (
    <Badge variant={meta.variant} className="whitespace-nowrap">
      <StatusIcon statusKey={meta.statusKey} />
      <span>{t(`orders.statuses.${known}`)}</span>
    </Badge>
  );
}

/** The three stock states the v0.6.0 low-stock machine reports. */
export type StockLevel = 'in_stock' | 'low' | 'out_of_stock';

/**
 * Storefront availability chip — the same subtle pill, so it can never be
 * confused with a filled call-to-action. v0.6.0 §2 replaces the colour-only dot
 * with a distinct glyph per stock level; `available` alone still maps to the two
 * original states, so existing call sites keep their meaning unchanged.
 */
export function AvailabilityBadge({
  available,
  label,
  stockLevel,
}: {
  available: boolean;
  label?: string;
  stockLevel?: StockLevel;
}) {
  const { t } = useTranslation();
  const level: StockLevel = stockLevel ?? (available ? 'in_stock' : 'out_of_stock');
  const variant = level === 'in_stock' ? 'success' : level === 'low' ? 'warning' : 'destructive';

  return (
    <Badge variant={variant} className="whitespace-nowrap">
      <StatusIcon statusKey={`stock.${level}`} />
      <span>{label ?? (available ? t('storefront.inStockOnly') : t('storefront.outOfStock'))}</span>
    </Badge>
  );
}
