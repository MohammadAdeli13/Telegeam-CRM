import { PROBLEM_CODE_KEYS, extractProblemCode } from './client';
import { requestJson, type ApiResult } from './request';

/**
 * v0.6.0 F2b — the campaign wire contract, declared locally (contract §8.3).
 *
 * `src/types/api.d.ts` is generated and the v0.6.0 regeneration is one
 * orchestrator step after B3 (W4), so the typed client has no `/campaigns` path
 * today. This module mirrors `backend/src/TelegramCrm.Application/Campaigns/
 * CampaignDtos.cs` field for field and calls the API through the shared
 * low-level `requestJson` helper. After W4 the swap to `apiClient.POST(...)` is
 * mechanical.
 *
 * Enum values are serialised as names on this API (`'ByTag'`, `'Queued'`, …),
 * matching every other DTO in the tree (`deliveryType`, `paymentStatus`).
 */

/** `CampaignAudience` (domain enum). */
export type CampaignAudienceType = 'All' | 'ByTag' | 'InactiveDays' | 'PaidBuyers';
/** `CampaignCta`. */
export type CampaignCtaType = 'None' | 'Storefront' | 'Product';
/** `CampaignStatus`. */
export type CampaignStatus = 'Queued' | 'Sending' | 'Completed' | 'Cancelled' | 'Failed';

/** `CampaignAudienceRequest` — the body of `POST /merchant/campaigns/preview`. */
export interface CampaignAudienceRequest {
  audienceType: CampaignAudienceType;
  filterTagId?: string | null;
  inactiveDays?: number | null;
}

/** The preview answer: the five numbers the confirmation step must show verbatim. */
export interface CampaignPreviewDto {
  totalMatched: number;
  eligibleCount: number;
  skippedOptOutCount: number;
  skippedBlockedCount: number;
  remainingDailyQuota: number;
}

/** `CampaignDraftRequest` — create and test-send share one body. */
export interface CampaignDraftRequest extends CampaignAudienceRequest {
  /** ≤ 120 characters (`campaign_body_invalid` past that). */
  title: string;
  /** ≤ 2000 characters after the placeholder substitution preview. */
  messageBody: string;
  ctaType: CampaignCtaType;
  ctaProductId?: string | null;
}

/** `CampaignDto` (intake §5). */
export interface CampaignDto {
  id: string;
  title: string;
  messageBody: string;
  audienceType: CampaignAudienceType;
  filterTagId?: string | null;
  inactiveDays?: number | null;
  ctaType: CampaignCtaType;
  ctaProductId?: string | null;
  status: CampaignStatus;
  totalMatched: number;
  eligibleCount: number;
  skippedOptOutCount: number;
  skippedBlockedCount: number;
  sentCount: number;
  failedCount: number;
  blockedCount: number;
  /**
   * The intake names this `CreatedAtUtc` while the entity inherits plain
   * `CreatedAt` (contract appendix B-4 keeps the base column). B3 is not written
   * yet, so both spellings are accepted and `campaignCreatedAt` picks whichever
   * the server sends — a flagged contract risk, not a guess in the UI.
   */
  createdAtUtc?: string;
  createdAt?: string;
  startedAtUtc?: string | null;
  completedAtUtc?: string | null;
}

export interface CampaignListDto {
  items: CampaignDto[];
  total: number;
}

export interface CampaignTestSendResult {
  sent: boolean;
}

/** `GET /merchant/campaigns/{id}` adds a `progress` object; the card derives its own
 * ratio from `sentCount/eligibleCount`, so the extra field is deliberately ignored. */

const MERCHANT = '/api/v1/merchant';

export function previewCampaignAudience(
  body: CampaignAudienceRequest,
): Promise<ApiResult<CampaignPreviewDto>> {
  return requestJson<CampaignPreviewDto>(`${MERCHANT}/campaigns/preview`, { method: 'POST', body });
}

/** Quota-free (contract §4.5) but capped at 5/hour with `429 campaign_rate_limited`. */
export function sendCampaignTest(body: CampaignDraftRequest): Promise<ApiResult<CampaignTestSendResult>> {
  return requestJson<CampaignTestSendResult>(`${MERCHANT}/campaigns/test-send`, {
    method: 'POST',
    body,
  });
}

/**
 * `Idempotency-Key` travels as a header (§8.3 route 24). The key identifies one
 * submitted draft: a retry after a transport failure replays the stored result
 * instead of creating a second campaign, and a fresh key is generated after a
 * success (see `useCampaignIdempotencyKey`).
 */
export function createCampaign(
  body: CampaignDraftRequest,
  idempotencyKey: string,
): Promise<ApiResult<CampaignDto>> {
  return requestJson<CampaignDto>(`${MERCHANT}/campaigns`, {
    method: 'POST',
    body,
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

export function listCampaigns(options: {
  page: number;
  pageSize: number;
}): Promise<ApiResult<CampaignListDto>> {
  const params = new URLSearchParams({
    page: String(options.page),
    pageSize: String(options.pageSize),
  });
  return requestJson<CampaignListDto>(`${MERCHANT}/campaigns?${params.toString()}`, { method: 'GET' });
}

export function getCampaign(id: string): Promise<ApiResult<CampaignDto>> {
  return requestJson<CampaignDto>(`${MERCHANT}/campaigns/${encodeURIComponent(id)}`, {
    method: 'GET',
  });
}

export function cancelCampaign(id: string): Promise<ApiResult<CampaignDto>> {
  return requestJson<CampaignDto>(`${MERCHANT}/campaigns/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
}

/** The date the card shows, whichever of the two spellings B3 ends up serialising. */
export function campaignCreatedAt(campaign: CampaignDto): string {
  return campaign.createdAtUtc ?? campaign.createdAt ?? '';
}

/**
 * The campaign-only problem codes. Contract §11.2 hands the eager `errors.*`
 * entries to the wiring step, so until then these resolve inside the lazy v0.6.0
 * bundle; codes the shared allow-list already owns keep their eager copy.
 */
const CAMPAIGN_PROBLEM_LEAVES: Record<string, string> = {
  campaign_rate_limited: 'errorRateLimited',
  campaign_audience_invalid: 'errorAudienceInvalid',
  campaign_body_invalid: 'errorBodyInvalid',
  campaign_not_cancellable: 'errorNotCancellable',
  campaign_not_found: 'errorNotFound',
  idempotency_key_required: 'errorIdempotencyRequired',
  idempotency_key_reused: 'errorIdempotencyReused',
};

const ALLOWED_PROBLEM_CODES: Readonly<Record<string, string>> = PROBLEM_CODE_KEYS;

/** One translation key for any campaign failure. Never returns a raw `detail`. */
export function campaignProblemKey(error: unknown): string {
  const code = extractProblemCode(error);
  if (code) {
    const leaf = CAMPAIGN_PROBLEM_LEAVES[code];
    if (leaf) {
      return `merchant.campaigns.${leaf}`;
    }
    const allowed = ALLOWED_PROBLEM_CODES[code];
    if (allowed) {
      return allowed;
    }
  }
  return 'merchant.campaigns.errorGeneric';
}

/** `retryAfterSeconds` off a 429 body, or `null` when the server did not send one. */
export function retryAfterSecondsOf(error: unknown): number | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const value = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}
