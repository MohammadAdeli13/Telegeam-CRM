import {
  CheckCircle2,
  Clock,
  PackageCheck,
  Truck,
  XCircle,
  type IconComponent,
} from '@/shared/ui/icons';
import { useTranslation } from 'react-i18next';
import { Badge } from './badge';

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
    icon: IconComponent;
  }
> = {
  Pending: { variant: 'warning', icon: Clock },
  Confirmed: { variant: 'info', icon: CheckCircle2 },
  Preparing: { variant: 'secondary', icon: PackageCheck },
  Shipped: { variant: 'info', icon: Truck },
  Delivered: { variant: 'success', icon: CheckCircle2 },
  Cancelled: { variant: 'destructive', icon: XCircle },
};

export function OrderStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const known = status in STATUS_META ? (status as OrderStatusValue) : 'Pending';
  const meta = STATUS_META[known];
  const Icon = meta.icon;

  return (
    <Badge variant={meta.variant} className="whitespace-nowrap">
      <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
      <span>{t(`orders.statuses.${known}`)}</span>
    </Badge>
  );
}

/**
 * Storefront availability chip — the same subtle pill with a leading dot, so it
 * can never be confused with a filled call-to-action. Phase-1 storefront lanes
 * render this in place of the ad-hoc success/destructive `Badge`.
 */
export function AvailabilityBadge({
  available,
  label,
}: {
  available: boolean;
  label?: string;
}) {
  const { t } = useTranslation();
  return (
    <Badge variant={available ? 'success' : 'destructive'} className="whitespace-nowrap">
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      <span>{label ?? (available ? t('storefront.inStockOnly') : t('storefront.outOfStock'))}</span>
    </Badge>
  );
}
