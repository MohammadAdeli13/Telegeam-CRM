import { useCallback, useMemo } from 'react';
import { useAuth } from '@/features/auth/auth-context';

/**
 * v0.8.0 §2.1 — the client-side permission catalogue, in the contract's order.
 *
 * This module is the *only* place the client learns what a code means: nothing
 * else may compare a string to a permission name, and no component may invent
 * one. The array is `readonly` so a caller cannot mutate the catalogue, and
 * `PermissionCode` is derived from it so the eleven codes and the type can never
 * disagree (a twelfth code lands in one place and every switch fails to compile).
 *
 * Authority stays server-side (§2.4, §4.1): the codes below decide which
 * controls are painted, never whether an API call succeeds. Hiding is cosmetic.
 */
export const PERMISSION_CODES = [
  'products.read',
  'products.manage',
  'stock.manage',
  'orders.read',
  'orders.manage',
  'customers.read',
  'customers.manage',
  'discounts.manage',
  'campaigns.manage',
  'channel.post',
  'settings.write',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

/**
 * The one role that outranks the code array (§2.4 step 3). Compared as a literal
 * because the API sends the role as a string, not as a union.
 */
const OWNER_ROLE = 'MerchantOwner';

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

export function isOwner(role: string | null | undefined): boolean {
  return role === OWNER_ROLE;
}

/**
 * The array check, and nothing else — deliberately.
 *
 * The owner pass-through lives in `usePermissions()` (§2.4 step 3) so it is
 * applied exactly once, at one place, instead of being duplicated in every
 * caller. This function therefore fails closed for every ambiguous input:
 * `undefined` (a session built by an older client, a failed refresh), `[]` (a
 * member with no codes), and an unknown code all return `false` — never `true`.
 * §7.2: "the wrapper fails closed: `permissions === undefined` denies."
 */
export function hasPermission(
  effective: readonly string[] | null | undefined,
  code: PermissionCode,
): boolean {
  if (effective == null || !Array.isArray(effective)) {
    return false;
  }
  return effective.includes(code);
}

export interface ActiveMembership {
  /** `TenantSummary.Role` for the active shop, or `null` when no shop is active. */
  role: string | null;
  isOwner: boolean;
  isAccessExpired: boolean;
  /** Effective codes for the active shop; `[]` when the field is absent (§6.5/F5). */
  permissions: readonly string[];
}

/**
 * Reads the membership of the *active* tenant out of the auth session — no fetch,
 * no storage write, no derived copy of server state in local state. §7.2 fixes
 * this as the only source that may gate a control.
 */
export function useActiveMembership(): ActiveMembership {
  const { session } = useAuth();
  const activeTenant = session?.activeTenant ?? null;
  const role = activeTenant?.role ?? null;
  const isAccessExpired = activeTenant?.isExpired ?? false;
  const permissions = useMemo<readonly string[]>(
    () => (Array.isArray(activeTenant?.permissions) ? activeTenant.permissions : []),
    [activeTenant],
  );

  return useMemo(
    () => ({ role, isOwner: isOwner(role), isAccessExpired, permissions }),
    [isAccessExpired, permissions, role],
  );
}

export interface PermissionsSurface extends ActiveMembership {
  /** `true` for the owner regardless of the array; otherwise the fail-closed array check. */
  can: (code: PermissionCode) => boolean;
}

/**
 * The single permission surface every component reads (§7.2: "one gate").
 *
 * `can()` returns `true` for `MerchantOwner` before the array is consulted,
 * because the owner's effective set is the whole catalogue and duplicating that
 * decision in the client is what §2.4 step 3 forbids. Everything else delegates
 * to `hasPermission`, so an absent or empty array denies.
 */
export function usePermissions(): PermissionsSurface {
  const membership = useActiveMembership();
  const { isOwner: owner, permissions } = membership;

  const can = useCallback(
    (code: PermissionCode): boolean => owner || hasPermission(permissions, code),
    [owner, permissions],
  );

  return useMemo(
    () => ({ ...membership, can }),
    [can, membership],
  );
}
