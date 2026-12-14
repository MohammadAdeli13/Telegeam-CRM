import {
  AlertTriangle,
  Boxes,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileCheck,
  Minus,
  PackageCheck,
  Send,
  ShieldAlert,
  Truck,
  XCircle,
  type IconComponent,
} from './icons';

/**
 * v0.6.0 §2 "beyond colour" — one shape per state, so every status badge stays
 * readable in greyscale (and under any colour-vision deficiency).
 *
 * The shapes are chosen to be distinct *within a badge family* rather than across
 * all of them: `XCircle` means "this is not going ahead" for a cancelled order, a
 * rejected payment, an out-of-stock product and a cancelled campaign alike, which
 * is the meaning a shopper already expects. Every family below has a different
 * glyph per state, never a colour variant of the same glyph.
 *
 * This module holds data only (no component) so the fast-refresh rule stays happy
 * and the digital-delivery (`digital.*`) and campaign (`campaign.*`) surfaces of
 * this wave can import the map without pulling in the renderer.
 */
export type StatusIconKey =
  | 'order.pending'
  | 'order.confirmed'
  | 'order.preparing'
  | 'order.shipped'
  | 'order.delivered'
  | 'order.cancelled'
  | 'payment.awaiting_receipt'
  | 'payment.receipt_submitted'
  | 'payment.verified'
  | 'payment.rejected'
  | 'payment.not_required'
  | 'stock.in_stock'
  | 'stock.low'
  | 'stock.out_of_stock'
  | 'digital.pending'
  | 'digital.delivered'
  | 'digital.out_of_stock'
  | 'digital.failed'
  | 'campaign.queued'
  | 'campaign.sending'
  | 'campaign.completed'
  | 'campaign.cancelled'
  | 'campaign.failed';

export const STATUS_ICONS: Record<StatusIconKey, IconComponent> = {
  'order.pending': Clock,
  'order.confirmed': Check,
  'order.preparing': PackageCheck,
  'order.shipped': Truck,
  'order.delivered': CheckCircle2,
  'order.cancelled': XCircle,
  'payment.awaiting_receipt': CreditCard,
  'payment.receipt_submitted': FileCheck,
  'payment.verified': CheckCircle2,
  'payment.rejected': XCircle,
  'payment.not_required': Minus,
  'stock.in_stock': Boxes,
  'stock.low': AlertTriangle,
  'stock.out_of_stock': XCircle,
  'digital.pending': Clock,
  'digital.delivered': Download,
  'digital.out_of_stock': XCircle,
  'digital.failed': ShieldAlert,
  'campaign.queued': Clock,
  'campaign.sending': Send,
  'campaign.completed': CheckCircle2,
  'campaign.cancelled': XCircle,
  'campaign.failed': ShieldAlert,
};
