import { toLatinDigits } from '@/shared/lib/format';

export type DiscountGuardInput = {
  target: string;
  globalCategoryId: string;
  productIds: readonly string[];
  mode: string;
  value: string;
};

/**
 * Client-side mirror of the server's D-W4 validation: exactly one target, a strict
 * mode and an in-range value. Kept out of the page module so the guard can be
 * exercised with modes the segmented control cannot produce.
 */
export function discountGuardError(input: DiscountGuardInput): string | null {
  if (input.target !== 'category' && input.target !== 'products') {
    return 'discount_target_required';
  }
  if (input.target === 'category') {
    if (!input.globalCategoryId) {
      return 'discount_target_required';
    }
  } else if (input.productIds.length === 0) {
    return 'discount_target_required';
  }
  if (input.mode !== 'percent' && input.mode !== 'fixed' && input.mode !== 'clear') {
    return 'discount_mode_invalid';
  }
  if (input.mode === 'clear') {
    return null;
  }
  const raw = toLatinDigits(input.value.trim());
  const numeric = raw === '' ? Number.NaN : Number(raw);
  if (!Number.isFinite(numeric)) {
    return 'discount_value_invalid';
  }
  if (input.mode === 'percent' && (numeric < 1 || numeric > 100)) {
    return 'discount_value_invalid';
  }
  if (input.mode === 'fixed' && (numeric <= 0 || numeric > 1_000_000_000)) {
    return 'discount_value_invalid';
  }
  return null;
}
