import { requestJson, type ApiResult } from './request';

/**
 * v0.6.0 F2b — the buyer's promotional-message preference (contract §8.3 routes 28/29).
 *
 * Declared locally for the same reason as `campaigns.ts`: the v0.6.0 OpenAPI
 * regeneration is one orchestrator step (W4), so `src/types/api.d.ts` has no
 * `/notification-preferences` path yet. The wire shape is exactly
 * `{ marketingOptOut: boolean }` — the *opt-out* flag, which the storefront switch
 * reverses into “receive messages”. Order notifications are transactional and are
 * never governed by this flag (§5.3).
 */
export interface NotificationPreferencesDto {
  marketingOptOut: boolean;
}

const path = (shopSlug: string) =>
  `/api/v1/storefront/${encodeURIComponent(shopSlug)}/notification-preferences`;

export function getNotificationPreferences(
  shopSlug: string,
): Promise<ApiResult<NotificationPreferencesDto>> {
  return requestJson<NotificationPreferencesDto>(path(shopSlug), { method: 'GET' });
}

export function updateNotificationPreferences(
  shopSlug: string,
  body: NotificationPreferencesDto,
): Promise<ApiResult<NotificationPreferencesDto>> {
  return requestJson<NotificationPreferencesDto>(path(shopSlug), { method: 'PATCH', body });
}
