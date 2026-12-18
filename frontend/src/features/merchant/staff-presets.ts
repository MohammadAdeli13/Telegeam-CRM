import { PERMISSION_CODES, type PermissionCode } from '@/features/auth/permissions';

/**
 * v0.8.0 PR-2 — the three contract presets (§2.2), verbatim.
 *
 * The arrays are `readonly` and the ids are a closed union: a preset is an
 * *exact set*, never a label, and nothing in the UI may invent a fourth one.
 *
 * These live outside the component file on purpose: a `.tsx` that exports both a
 * component and constants defeats React Fast Refresh (and the lint gate is zero
 * warnings), so the data and the two key builders sit here and the component
 * only renders them.
 */
export const STAFF_PRESETS = [
  {
    id: 'sales_admin',
    codes: [
      'products.read',
      'orders.read',
      'orders.manage',
      'customers.read',
      'customers.manage',
      'settings.write',
    ],
  },
  {
    id: 'stock_keeper',
    codes: ['products.read', 'products.manage', 'stock.manage', 'orders.read', 'settings.write'],
  },
  { id: 'shop_manager', codes: [...PERMISSION_CODES] },
] as const satisfies ReadonlyArray<{
  id: 'sales_admin' | 'stock_keeper' | 'shop_manager';
  codes: readonly PermissionCode[];
}>;

export type StaffPresetId = (typeof STAFF_PRESETS)[number]['id'];

/**
 * The overlay keys for one code. i18next's `keySeparator` is `.`, so a code is
 * interpolated straight into the path (`products.read` → `…codes.products.read.label`);
 * the mapping stays in the locale files and never in a component `Record`.
 */
export function permissionLabelKey(code: PermissionCode): string {
  return `staff.permissions.codes.${code}.label`;
}

export function permissionDescriptionKey(code: PermissionCode): string {
  return `staff.permissions.codes.${code}.description`;
}

/** Order-independent set equality (a preset is an exact set, not a sequence). */
export function isSameSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && right.every((code) => left.includes(code));
}
