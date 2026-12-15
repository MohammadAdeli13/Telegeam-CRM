import type { QueryClient } from '@tanstack/react-query';
import type { OrderStatusValue } from '@/shared/ui/status-badge';

/**
 * Every tenant-scoped cache slice an order mutation invalidates. One declaration for
 * both surfaces (the orders page and the dashboard receipt modal), so the two lists
 * can never drift apart.
 */
export function invalidateOrderCaches(
  queryClient: QueryClient,
  tenantKey: string,
  orderId: string,
): void {
  for (const slice of ['order-detail', 'order-history']) {
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, slice, orderId] });
  }
  for (const slice of [
    'orders',
    'order-count',
    'order-total',
    'kpi-pending-orders',
    'recent-orders',
    'products',
  ]) {
    void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, slice] });
  }
}

const ALLOWED_TRANSITIONS: Record<OrderStatusValue, readonly OrderStatusValue[]> = {
  Pending: ['Confirmed', 'Cancelled'],
  Confirmed: ['Preparing', 'Cancelled'],
  Preparing: ['Shipped', 'Cancelled'],
  Shipped: ['Delivered', 'Cancelled'],
  Delivered: [],
  Cancelled: [],
};

export const ORDER_STATUS_LIST: readonly OrderStatusValue[] = [
  'Pending',
  'Confirmed',
  'Preparing',
  'Shipped',
  'Delivered',
  'Cancelled',
];

/**
 * v0.4.0 §2.3 — server-side caps for the filter axes, declared next to the status list
 * so the page (which serializes the request) and the sheet (which renders the chips)
 * read the same numbers. Kept out of `OrderFilterSheet` because that module is lazy:
 * importing a constant from it would pull the whole sheet into the entry chunk.
 */
export const MAX_STATUS_FILTERS = 6;
export const MAX_PAYMENT_METHOD_FILTERS = 4;
/** `carrier` is a 64-character contains-match on the wire. */
export const MAX_CARRIER_LENGTH = 64;

export function getNextOrderStatuses(currentStatus: string): readonly OrderStatusValue[] {
  if (currentStatus in ALLOWED_TRANSITIONS) {
    return ALLOWED_TRANSITIONS[currentStatus as OrderStatusValue];
  }
  return [];
}

/** The address fields an order carries when its shipping method requires one. */
export interface OrderDeliveryAddress {
  shippingCity?: string | null;
  shippingProvince?: string | null;
  shippingAddressSnapshot?: string | null;
  shippingPostalCode?: string | null;
}

/**
 * Instant/digital delivery is the shipping method that never asked for an address
 * (`ShippingMethod.RequiresAddress == false` server-side), so the snapshot is empty
 * on every address field. The order DTOs do not carry the flag itself, so the empty
 * snapshot is the signal: no destination ⇒ nothing to ship ⇒ carrier and tracking
 * fields have no meaning and must not be offered (§5.1, §5.2).
 */
export function orderHasDeliveryAddress(order: OrderDeliveryAddress): boolean {
  const values = [
    order.shippingCity,
    order.shippingProvince,
    order.shippingAddressSnapshot,
    order.shippingPostalCode,
  ];
  return values.some((value) => typeof value === 'string' && value.trim() !== '');
}

export function isValidJsonText(raw: string): boolean {
  if (!raw.trim()) {
    return false;
  }
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Unwraps JSON string values into plain text for friendly inputs while preserving
 * structured JSON (objects, arrays, numbers, booleans) as readable text.
 */
export function parseSettingDisplayValue(rawJson: string): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (typeof parsed === 'string') {
      return parsed;
    }
    if (parsed === null || parsed === undefined) {
      return '';
    }
    return JSON.stringify(parsed);
  } catch {
    return rawJson;
  }
}

/**
 * Converts a friendly plain-text input into a valid JSON document for the backend.
 * Plain text is always serialized safely as a JSON string unless `preserveStructuredJson`
 * is enabled and the user supplied an explicit JSON object/array/boolean/number.
 */
export function serializeSettingValue(
  input: string,
  options?: { preserveStructuredJson?: boolean },
): string {
  const trimmed = input.trim();
  if (options?.preserveStructuredJson && trimmed.length > 0) {
    const first = trimmed[0];
    if (
      first === '{' ||
      first === '[' ||
      trimmed === 'true' ||
      trimmed === 'false' ||
      /^-?\d+(?:\.\d+)?$/.test(trimmed)
    ) {
      try {
        JSON.parse(trimmed);
        return trimmed;
      } catch {
        // Fall through to string serialization.
      }
    }
  }
  return JSON.stringify(trimmed);
}
