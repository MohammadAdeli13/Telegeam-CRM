import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/shared/api/client';
import { toLatinDigits, toNumber } from '@/shared/lib/format';
import { normalizeCouponCode } from '@/shared/lib/coupon-code';
import type { components } from '@/types/api';

export type CouponDto = components['schemas']['CouponDto'];
export type CouponType = 'percent' | 'fixed';
export type CreateCouponRequest = components['schemas']['CreateCouponRequest'];
export type UpdateCouponRequest = components['schemas']['UpdateCouponRequest'];
export type TagDto = components['schemas']['TagDto'];

/**
 * v0.3.0-c §2.5 C-10 — the backend's documented «clear the tag restriction»
 * sentinel. PATCH treats an absent/null `applicableTagId` as *unchanged*, so
 * `Guid.Empty` is the only way to move a coupon back to «همهٔ مشتریان».
 */
export const CLEAR_COUPON_TAG_ID = '00000000-0000-0000-0000-000000000000';

/** Matches the other merchant lists (`pageSize=20`, «بارگذاری بیشتر» paging). */
export const COUPONS_PAGE_SIZE = 20;

/**
 * Server rule (v0.3.0-b5 §1.1): codes are CASE-SENSITIVE and stored verbatim —
 * no trim, no case folding — so the UI must send the exact string the merchant
 * typed. Max 32 chars.
 */
export const COUPON_CODE_MAX_LENGTH = 32;
export const COUPON_USAGE_LIMIT_MAX = 1_000_000;

/** Family key shared by the list page and every mutation invalidation. */
export function couponsFamilyKey(tenantKey: string): readonly [string, string, string] {
  return ['merchant', tenantKey, 'coupons'] as const;
}

/**
 * v0.3.0-c §2.5 — the shop's customer tags for the «محدود به برچسب مشتری»
 * select. The key is byte-identical to the customers page's, so opening the
 * coupon sheet there reuses the tag list already in the cache.
 */
export function merchantTagsKey(tenantKey: string): readonly [string, string, string] {
  return ['merchant', tenantKey, 'tags'] as const;
}

export function useMerchantTagsQuery(tenantKey: string) {
  return useQuery({
    queryKey: merchantTagsKey(tenantKey),
    enabled: tenantKey !== 'none',
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/tags');
      if (error || !data) {
        throw new Error('Failed to load tags');
      }
      return data;
    },
  });
}

export function useCouponsQuery({ tenantKey, page }: { tenantKey: string; page: number }) {
  return useQuery({
    queryKey: [...couponsFamilyKey(tenantKey), page] as const,
    enabled: tenantKey !== 'none',
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/coupons', {
        params: { query: { page, pageSize: COUPONS_PAGE_SIZE } },
      });
      if (error || !data) {
        throw new Error('Failed to load coupons');
      }
      return data;
    },
  });
}

/** The create/edit form draft. Money fields stay raw strings until save. */
export interface CouponFormState {
  code: string;
  type: CouponType;
  value: string;
  minOrderAmount: string;
  maxDiscountAmount: string;
  usageLimit: string;
  /** `type="date"` values (`yyyy-mm-dd`), '' = unset. */
  startsAt: string;
  expiresAt: string;
  /**
   * v0.3.0-c §2.5 — `null` = «همهٔ مشتریان» (no tag restriction), otherwise the
   * tenant tag id stored on the coupon.
   */
  applicableTagId: string | null;
  /**
   * The tag the row carried when the sheet opened. PATCH reads an absent
   * `applicableTagId` as "unchanged", so clearing the restriction needs the
   * `CLEAR_COUPON_TAG_ID` sentinel — and only this baseline can tell
   * "this coupon never had a tag" apart from "the merchant just cleared it".
   */
  initialApplicableTagId: string | null;
  /** v0.3.0-c §2.5 — default ON; OFF refuses carts with a discounted line. */
  allowOnDiscountedProducts: boolean;
  isActive: boolean;
}

export function emptyCouponForm(): CouponFormState {
  return {
    code: '',
    type: 'percent',
    value: '',
    minOrderAmount: '',
    maxDiscountAmount: '',
    usageLimit: '',
    startsAt: '',
    expiresAt: '',
    applicableTagId: null,
    initialApplicableTagId: null,
    allowOnDiscountedProducts: true,
    isActive: true,
  };
}

/**
 * An API instant (`…Z`) → the **local** calendar day (`yyyy-mm-dd`).
 *
 * The server stores the merchant's local midnight, so ۱۴۰۵/۰۹/۲۱ in Tehran
 * (+03:30 — no DST since 2022) travels as `2026-12-11T20:30:00Z`: slicing that
 * string's UTC prefix hands back the *previous* day, which is exactly how the
 * edit sheet reopened one day early. The local getters read the day on the
 * merchant's own clock, i.e. the same calendar day the list row already shows
 * through `formatDate` (Intl, runtime zone), and the same day `couponStartOfDay`
 * builds a midnight for — so re-opening and re-saving round-trips the instant.
 */
export function isoInstantToLocalDay(iso: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) {
    return '';
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`;
}

/** Prefills the edit sheet from the list row. */
export function couponToForm(coupon: CouponDto): CouponFormState {
  const amountToString = (raw: number | string | null | undefined): string =>
    raw === null || raw === undefined ? '' : String(toNumber(raw));
  const applicableTagId = coupon.applicableTagId ?? null;
  return {
    code: coupon.code,
    type: coupon.type === 'fixed' ? 'fixed' : 'percent',
    value: amountToString(coupon.value),
    minOrderAmount: amountToString(coupon.minOrderAmount),
    maxDiscountAmount: amountToString(coupon.maxDiscountAmount),
    usageLimit:
      coupon.usageLimit === null || coupon.usageLimit === undefined
        ? ''
        : String(toNumber(coupon.usageLimit)),
    // §1.5.2 — the instant is the merchant's LOCAL midnight, so the local day (not the
    // UTC prefix) is the day they picked: +03:30 stores ۱۴۰۵/۰۹/۲۱ as …11T20:30:00Z.
    startsAt: coupon.startsAt ? isoInstantToLocalDay(coupon.startsAt) : '',
    expiresAt: coupon.expiresAt ? isoInstantToLocalDay(coupon.expiresAt) : '',
    applicableTagId,
    initialApplicableTagId: applicableTagId,
    // The column is non-null with a `true` default; a payload that omits it is a
    // pre-v0.3.0-c row and keeps the permissive server behaviour.
    allowOnDiscountedProducts: coupon.allowOnDiscountedProducts !== false,
    isActive: coupon.isActive,
  };
}

/**
 * Client mirror of the server validators (ADR-0011). Returns the i18n key under
 * `merchant.coupons.validation.*`, or `null` when the draft is legal. Dates are
 * `yyyy-mm-dd`, so the window comparison can stay lexicographic.
 */
export function couponFormError(form: CouponFormState): string | null {
  const code = form.code.trim();
  if (code.length === 0) {
    return 'merchant.coupons.validation.codeRequired';
  }
  if (code.length > COUPON_CODE_MAX_LENGTH) {
    return 'merchant.coupons.validation.codeLength';
  }
  const rawValue = toLatinDigits(form.value).trim();
  const value = Number(rawValue);
  if (rawValue === '' || !Number.isFinite(value)) {
    return 'merchant.coupons.validation.valueRequired';
  }
  if (form.type === 'percent' && (!Number.isInteger(value) || value < 1 || value > 100)) {
    return 'merchant.coupons.validation.percentRange';
  }
  if (form.type === 'fixed' && value <= 0) {
    return 'merchant.coupons.validation.fixedPositive';
  }
  const rawMin = toLatinDigits(form.minOrderAmount).trim();
  if (rawMin !== '') {
    const min = Number(rawMin);
    if (!Number.isFinite(min) || min < 0) {
      return 'merchant.coupons.validation.minOrderInvalid';
    }
  }
  const rawMax = toLatinDigits(form.maxDiscountAmount).trim();
  if (rawMax !== '') {
    const max = Number(rawMax);
    if (!Number.isFinite(max) || max <= 0) {
      return 'merchant.coupons.validation.maxDiscountInvalid';
    }
  }
  const rawLimit = toLatinDigits(form.usageLimit).trim();
  if (rawLimit !== '') {
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > COUPON_USAGE_LIMIT_MAX) {
      return 'merchant.coupons.validation.usageLimitInvalid';
    }
  }
  if (form.startsAt !== '' && form.expiresAt !== '' && form.expiresAt <= form.startsAt) {
    return 'merchant.coupons.validation.windowInvalid';
  }
  return null;
}

/** `type="date"` value → the day's first moment (local offset, serialized to ISO). */
export function couponStartOfDay(date: string): string | undefined {
  if (!date) {
    return undefined;
  }
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/** `type="date"` value → the day's last moment, so «expires today» stays usable all day. */
export function couponEndOfDay(date: string): string | undefined {
  if (!date) {
    return undefined;
  }
  const parsed = new Date(`${date}T23:59:59.999`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function optionalAmount(raw: string): number | undefined {
  const trimmed = toLatinDigits(raw).trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalInt(raw: string): number | undefined {
  const trimmed = toLatinDigits(raw).trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : undefined;
}

/** The POST payload: optional fields travel only when the merchant set them. */
export function buildCreateCouponPayload(form: CouponFormState): CreateCouponRequest {
  return {
    // §1.1 — verbatim, never case-folded: `Save10` and `save10` are distinct. Whitespace is
    // the one thing that is normalised away (v0.4.0 QA-sweep 6.x): the API rejects it, so the
    // payload must never carry it even when the field was never blurred.
    code: normalizeCouponCode(form.code),
    type: form.type,
    value: Number(toLatinDigits(form.value).trim()),
    minOrderAmount: optionalAmount(form.minOrderAmount),
    // The discount cap only exists for percent codes.
    maxDiscountAmount: form.type === 'percent' ? optionalAmount(form.maxDiscountAmount) : undefined,
    usageLimit: optionalInt(form.usageLimit),
    startsAt: couponStartOfDay(form.startsAt),
    expiresAt: couponEndOfDay(form.expiresAt),
    isActive: form.isActive,
    // §2.5 — no tag restriction on create is «همهٔ مشتریان»; omitted, not null.
    applicableTagId: form.applicableTagId ?? undefined,
    // Never dropped when true: the switch's value is always explicit on the wire.
    allowOnDiscountedProducts: form.allowOnDiscountedProducts,
  };
}

/**
 * The PATCH payload. The contract says a null/absent field is left unchanged, so
 * a field the merchant cleared is omitted — clearing an optional field needs a
 * server-side «clear» flag and is out of this wave's contract. The one exception
 * is `applicableTagId` (C-10): «همهٔ مشتریان» on a previously tagged coupon sends
 * `Guid.Empty`, because omitting it would keep the restriction forever.
 */
export function buildUpdateCouponPayload(form: CouponFormState): UpdateCouponRequest {
  return {
    // §1.1 — verbatim, never case-folded; whitespace-only differences are normalised away.
    code: normalizeCouponCode(form.code),
    type: form.type,
    value: Number(toLatinDigits(form.value).trim()),
    minOrderAmount: optionalAmount(form.minOrderAmount),
    maxDiscountAmount: form.type === 'percent' ? optionalAmount(form.maxDiscountAmount) : undefined,
    usageLimit: optionalInt(form.usageLimit),
    startsAt: couponStartOfDay(form.startsAt),
    expiresAt: couponEndOfDay(form.expiresAt),
    isActive: form.isActive,
    applicableTagId:
      form.applicableTagId ??
      (form.initialApplicableTagId !== null ? CLEAR_COUPON_TAG_ID : undefined),
    // Sent explicitly even when true — the switch value is never silently dropped.
    allowOnDiscountedProducts: form.allowOnDiscountedProducts,
  };
}
