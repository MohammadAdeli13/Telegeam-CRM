import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, extractProblemMessage, problemMessage } from '@/shared/api/client';
import { toLatinDigits } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';
import type { components } from '@/types/api';
import { useStorefrontCart } from './cart-context';
import { cartLineKey, type CartItem } from './cart-store';

export type CouponPreview = components['schemas']['CouponPreviewDto'];

/** The preview family: code + cart shape + shipping method all re-price the coupon. */
export function couponPreviewKey(
  shopSlug: string,
  cartSignature: string,
  shippingMethodId: string | null,
  code: string,
) {
  return ['storefront-coupon-preview', shopSlug, cartSignature, shippingMethodId ?? 'none', code] as const;
}

/** Everything the cart page and the coupon box need about the applied code. */
export interface CartCouponState {
  couponCode: string | null;
  preview: CouponPreview | null;
  isApplying: boolean;
  isRefreshing: boolean;
  errorMessage: string | null;
  errorDetail: string | null;
  apply: (rawCode: string) => void;
  remove: () => void;
}

/**
 * v0.3.0-b4 W3 — the buyer-side coupon flow (request §5.7, ADR-0011).
 *
 * Applying a code runs `POST /storefront/{shopSlug}/coupons/validate` once and
 * seeds the preview cache, so the totals re-price from the same server response
 * the order will later be placed with. The applied code lives in the cart
 * context (never in the persisted cart) and travels as
 * `PlaceOrderRequest.couponCode`. Any cart change re-runs the preview; when the
 * server refuses the code (min order, expiry, usage limit, …) the inline error
 * shows the localized copy and the code is cleared — the buyer never checks out
 * with a code the server has already declined.
 *
 * v0.3.0-b5 — codes are case-sensitive: the draft travels exactly as typed
 * (only Persian/Arabic digits become Latin). No trim, no case fold.
 */
export function useCartCoupon({
  shopSlug,
  items,
  shippingMethodId,
}: {
  shopSlug: string;
  items: CartItem[];
  shippingMethodId: string | null;
}): CartCouponState {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { couponCode, setCouponCode } = useStorefrontCart();
  const [error, setError] = useState<{ message: string; detail: string } | null>(null);

  // The cart shape the price depends on: one change re-prices the preview.
  const cartSignature = items.map((item) => `${cartLineKey(item)}:${item.quantity}`).join('|');

  const previewQuery = useQuery({
    queryKey: couponPreviewKey(shopSlug, cartSignature, shippingMethodId, couponCode ?? 'none'),
    enabled: Boolean(couponCode) && items.length > 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error: problem } = await apiClient.POST(
        '/api/v1/storefront/{shopSlug}/coupons/validate',
        {
          params: { path: { shopSlug } },
          body: {
            code: couponCode ?? '',
            items: items.map((item) => ({ productId: item.productId, quantity: item.quantity, ...(item.variantId ? { variantId: item.variantId } : {}) })),
            shippingMethodId: shippingMethodId ?? null,
          },
        },
      );
      if (problem || !data) {
        throw problem ?? new Error('Coupon preview failed');
      }
      return data;
    },
  });

  // A cart change that breaks the coupon clears the applied code and surfaces
  // the server reason once (the failed query is disabled by the cleared code).
  useEffect(() => {
    if (!couponCode || !previewQuery.isError) {
      return;
    }
    const failed = previewQuery.error;
    setError({
      message: problemMessage(failed, t),
      detail: extractProblemMessage(failed, ''),
    });
    setCouponCode(null);
  }, [couponCode, previewQuery.isError, previewQuery.error, setCouponCode, t]);

  const preview = couponCode ? (previewQuery.data ?? null) : null;

  const applyMutation = useMutation({
    mutationFn: async (code: string) => {
      const { data, error: problem } = await apiClient.POST(
        '/api/v1/storefront/{shopSlug}/coupons/validate',
        {
          params: { path: { shopSlug } },
          body: {
            code,
            items: items.map((item) => ({ productId: item.productId, quantity: item.quantity, ...(item.variantId ? { variantId: item.variantId } : {}) })),
            shippingMethodId: shippingMethodId ?? null,
          },
        },
      );
      if (problem || !data) {
        throw problem ?? new Error('Coupon validation failed');
      }
      return data;
    },
    onSuccess: (data) => {
      triggerHaptic('success');
      setError(null);
      // Seed the mounted query so applying costs exactly one request.
      queryClient.setQueryData(
        couponPreviewKey(shopSlug, cartSignature, shippingMethodId, data.code),
        data,
      );
      setCouponCode(data.code);
    },
    onError: (failed) => {
      triggerHaptic('error');
      setError({
        message: problemMessage(failed, t),
        detail: extractProblemMessage(failed, ''),
      });
    },
  });

  const remove = () => {
    if (!couponCode) {
      return;
    }
    triggerHaptic('selection');
    setCouponCode(null);
    setError(null);
    // The cached preview must never resurface for a removed code.
    queryClient.removeQueries({ queryKey: ['storefront-coupon-preview', shopSlug] });
  };

  return {
    couponCode,
    preview,
    isApplying: applyMutation.isPending,
    isRefreshing: previewQuery.isFetching,
    errorMessage: error?.message ?? null,
    errorDetail: error?.detail ?? null,
    apply: (rawCode: string) => applyMutation.mutate(toLatinDigits(rawCode)),
    remove,
  };
}
