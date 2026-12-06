/**
 * Wave 10 review fix (M1) — the one cache identity for `GET /api/v1/merchant/shop`.
 *
 * Two surfaces read the same document: the settings page (which *writes* it, and
 * invalidates this key after a successful PATCH) and the receipt-review summary
 * (which reads the destination card number). When they drifted onto different
 * keys, a merchant who changed the card could still be shown the old number on a
 * money surface — with the whole suite green. Sharing one exported key makes that
 * drift structurally impossible instead of merely tested against.
 */
export function shopProfileQueryKey(tenantKey: string) {
  return ['merchant', tenantKey, 'shop-profile'] as const;
}
