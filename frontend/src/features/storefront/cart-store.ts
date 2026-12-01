export interface CartItem {
  productId: string;
  name: string;
  nameEn: string | null;
  unitPrice: number;
  stock: number;
  imageUrl: string | null;
  quantity: number;
}

export interface PersistedCartState {
  items: CartItem[];
  idempotencyKey: string;
}

const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;

/** Hard ceiling per line, shared by every mutation helper (stock can exceed it). */
const MAX_LINE_QUANTITY = 1000;

type UnknownRecord = Record<string, unknown>;

export function isValidOptionalE164Phone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) {
    return true;
  }
  return E164_PHONE_REGEX.test(trimmed);
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ord-${crypto.randomUUID()}`;
  }
  return `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function cartStorageKey(shopSlug: string): string {
  return `telegram-crm:cart:${shopSlug.toLowerCase()}`;
}

export function createEmptyCartState(): PersistedCartState {
  return {
    items: [],
    idempotencyKey: generateIdempotencyKey(),
  };
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Migration guard for a persisted line.
 *
 * The stored shape has never carried a version field (and must not start now:
 * `test/storefront-cart.test.tsx` pins the exact `{ items, idempotencyKey }`
 * payload), so legacy and malformed rows are normalised on read instead:
 *
 *  - v0.2.x drafts used `price` / `qty` / `title`; map them onto the current keys.
 *  - unknown keys are dropped, so a stale payload can never leak extra fields
 *    into the checkout request body.
 *  - a non-positive or non-numeric quantity invalidates the line (it can never be
 *    ordered); `stock` defaults to the line quantity so a legacy row still counts.
 *
 * Returns `null` for a row that cannot be repaired.
 */
function migrateCartItem(raw: unknown): CartItem | null {
  if (!isRecord(raw)) {
    return null;
  }

  const productId = readOptionalString(raw.productId);
  const name = readOptionalString(raw.name) ?? readOptionalString(raw.title);
  if (!productId || !name) {
    return null;
  }

  const unitPrice = readFiniteNumber(raw.unitPrice) ?? readFiniteNumber(raw.price);
  const rawQuantity = readFiniteNumber(raw.quantity) ?? readFiniteNumber(raw.qty);
  if (unitPrice === null || unitPrice < 0 || rawQuantity === null || rawQuantity <= 0) {
    return null;
  }

  const rawStock = readFiniteNumber(raw.stock);
  const quantity = Math.min(Math.trunc(rawQuantity), MAX_LINE_QUANTITY);
  if (quantity <= 0) {
    return null;
  }

  return {
    productId,
    name,
    nameEn: readOptionalString(raw.nameEn),
    unitPrice,
    stock: rawStock !== null && rawStock >= 0 ? rawStock : quantity,
    imageUrl: readOptionalString(raw.imageUrl),
    quantity,
  };
}

export function loadCartState(shopSlug: string): PersistedCartState {
  if (typeof window === 'undefined' || !shopSlug) {
    return createEmptyCartState();
  }
  try {
    const raw = window.sessionStorage.getItem(cartStorageKey(shopSlug));
    if (!raw) {
      return createEmptyCartState();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
      return createEmptyCartState();
    }

    const seen = new Set<string>();
    const items: CartItem[] = [];
    for (const row of parsed.items) {
      const item = migrateCartItem(row);
      if (!item || seen.has(item.productId)) {
        continue;
      }
      seen.add(item.productId);
      items.push(item);
    }

    const storedKey = readOptionalString(parsed.idempotencyKey);
    return {
      items,
      idempotencyKey: storedKey ?? generateIdempotencyKey(),
    };
  } catch {
    return createEmptyCartState();
  }
}

export function saveCartState(shopSlug: string, state: PersistedCartState): void {
  if (typeof window === 'undefined' || !shopSlug) {
    return;
  }
  try {
    if (state.items.length === 0) {
      window.sessionStorage.removeItem(cartStorageKey(shopSlug));
    } else {
      window.sessionStorage.setItem(cartStorageKey(shopSlug), JSON.stringify(state));
    }
  } catch {
    // Ignore restricted WebView storage errors; in-memory state stays active.
  }
}

export function addCartItem(
  items: readonly CartItem[],
  incoming: Omit<CartItem, 'quantity'>,
  delta = 1,
): CartItem[] {
  if (delta <= 0 || incoming.stock <= 0) {
    return [...items];
  }
  const existing = items.find((item) => item.productId === incoming.productId);
  if (!existing) {
    const clamped = Math.min(delta, incoming.stock, MAX_LINE_QUANTITY);
    return [...items, { ...incoming, quantity: clamped }];
  }
  const maxAllowed = Math.min(incoming.stock, MAX_LINE_QUANTITY);
  const nextQty = Math.min(existing.quantity + delta, maxAllowed);
  return items.map((item) =>
    item.productId === incoming.productId
      ? { ...incoming, quantity: Math.max(1, nextQty) }
      : item,
  );
}

export function setCartItemQuantity(
  items: readonly CartItem[],
  productId: string,
  nextQuantity: number,
): CartItem[] {
  if (nextQuantity <= 0) {
    return items.filter((item) => item.productId !== productId);
  }
  return items.map((item) => {
    if (item.productId !== productId) {
      return item;
    }
    const maxAllowed = Math.max(1, Math.min(item.stock > 0 ? item.stock : nextQuantity, MAX_LINE_QUANTITY));
    return { ...item, quantity: Math.min(nextQuantity, maxAllowed) };
  });
}

export function removeCartItem(items: readonly CartItem[], productId: string): CartItem[] {
  return items.filter((item) => item.productId !== productId);
}

export function computeCartCount(items: readonly CartItem[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export function computeCartSubtotal(items: readonly CartItem[]): number {
  return items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}
