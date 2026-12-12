import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/shared/api/client';

/**
 * v0.4.0 §2.1 — merchant feature flags.
 *
 * Flags gate *controls*, never correctness: every gated endpoint re-checks the flag
 * server side and answers `403 feature_disabled`, so a stale `true` here can only ever
 * surface that error, never a silent success.
 *
 * The query key carries the tenant (`['merchant', tenantKey, 'features']`, the repo's
 * tenant-scoped convention) instead of the bare `['merchant', 'features']`: flags are
 * per shop, and a shop switch must not show the previous shop's controls for up to
 * `staleTime`.
 *
 * 403/404 resolve to "no flags on" rather than an error — an older API build that does
 * not ship the endpoint yet, or a tenant without the entitlement, must render the
 * unchanged page, not an error card.
 */

export const MERCHANT_FEATURE_STALE_MS = 5 * 60_000;

/** Flag names exactly as the API reports them. */
export const MERCHANT_FEATURE = {
  quickTable: 'orders.quickTable',
  bulkAtomic: 'orders.bulkAtomic',
  trackingImport: 'orders.trackingImport',
  channelIngestion: 'channel.ingestion',
  channelPublishing: 'channel.publishing',
  channelCaptionSync: 'channel.captionSync',
} as const;

export type MerchantFeatureName = (typeof MERCHANT_FEATURE)[keyof typeof MERCHANT_FEATURE];

const NO_FLAGS: Record<string, boolean> = Object.freeze({});

async function loadMerchantFeatures(): Promise<Record<string, boolean>> {
  const { data, error, response } = await apiClient.GET('/api/v1/merchant/features');
  if (data) {
    return data.flags ?? NO_FLAGS;
  }
  if (response?.status === 403 || response?.status === 404) {
    return NO_FLAGS;
  }
  throw error ?? new Error('merchant_features_unavailable');
}

export interface MerchantFeaturesState {
  flags: Record<string, boolean>;
  /** `true` only while the first load is in flight; never blocks the page. */
  isLoading: boolean;
  has: (name: MerchantFeatureName) => boolean;
}

export function useMerchantFeatures(tenantKey: string): MerchantFeaturesState {
  const query = useQuery({
    queryKey: ['merchant', tenantKey, 'features'],
    queryFn: loadMerchantFeatures,
    staleTime: MERCHANT_FEATURE_STALE_MS,
    retry: false,
    enabled: tenantKey !== 'none',
  });

  const flags = query.data ?? NO_FLAGS;
  return {
    flags,
    isLoading: query.isLoading,
    // Not memoised: the callback is only ever called during render of the page that
    // owns this hook, never used as a dependency of an effect or a memo.
    has: (name) => flags[name] === true,
  };
}
