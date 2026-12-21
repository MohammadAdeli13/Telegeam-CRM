import { PROBLEM_CODE_KEYS, extractProblemCode } from './client';
import { getAccessToken } from './session';

/**
 * v0.6.0 F2a — the digital-delivery wire contract, declared locally.
 *
 * `src/types/api.d.ts` is a generated artefact (contract §8.4) and the v0.6.0
 * regeneration happens once, in wiring commit W4. Until then the typed client has
 * no `/digital-*` paths at all, so this module mirrors
 * `backend/src/TelegramCrm.Application/Digital/DigitalDeliveryDtos.cs` field for
 * field and talks to the API through the same low-level `fetch` + bearer pattern
 * `shared/api/uploads.ts` already uses for multipart. Nothing here is `any`: every
 * field is typed, and swapping in `apiClient.GET(...)` after W4 is mechanical once
 * the generated path keys exist.
 *
 * Security (§5.1): a code value is either masked (`••••1234`, `reveal=false`) or
 * real; nothing in this module ever sends a value back to the server — the import
 * body is built from the merchant's own textarea, never from a response.
 */

export type DigitalDeliveryType = 'None' | 'CodePool' | 'StaticContent' | 'FileAsset';
export type DigitalDeliveryStatus = 'Pending' | 'Delivered' | 'OutOfStock' | 'Failed';

export interface DigitalFileDto {
  fileName: string;
  sizeBytes: number;
  contentType: string;
}

export interface DigitalDeliveryConfigDto {
  enabled: boolean;
  deliveryType: DigitalDeliveryType;
  /** Only serialised for the owning merchant. */
  staticContentText?: string | null;
  deliveryNote?: string | null;
  syncStockWithCodePool: boolean;
  /** Present only when the delivery type is `FileAsset`. */
  file?: DigitalFileDto | null;
  freeCodeCount: number;
  claimedCodeCount: number;
}

export interface UpdateDigitalDeliveryRequest {
  enabled: boolean;
  deliveryType: DigitalDeliveryType;
  staticContentText: string | null;
  deliveryNote: string | null;
  syncStockWithCodePool: boolean;
}

export interface AddDigitalCodesResult {
  added: number;
  duplicates: number;
  invalid: number;
  freeCodeCount: number;
}

export interface DigitalCodeDto {
  id: string;
  /** `••••1234` unless the request asked for `reveal=true`. */
  value: string;
  isClaimed: boolean;
  claimedOrderId?: string | null;
  claimedAtUtc?: string | null;
  createdAtUtc: string;
}

export interface DigitalCodePageDto {
  items: DigitalCodeDto[];
  total: number;
  freeCount: number;
  claimedCount: number;
}

export interface RetryDigitalDeliveryResult {
  retried: number;
  delivered: number;
  outOfStock: number;
}

export interface ResendDigitalDeliveryResult {
  sent: boolean;
}

export interface DigitalDownloadTokenDto {
  token: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  expiresAtUtc: string;
}

export interface BuyerDigitalDeliveryItemDto {
  index: number;
  value: string;
}

export interface BuyerDigitalDeliveryFileDto {
  fileName: string;
  sizeBytes: number;
  hasDownload: boolean;
}

export interface BuyerDigitalDeliveryDto {
  deliveryId: string;
  productId: string;
  productName: string;
  deliveryType: string;
  status: DigitalDeliveryStatus;
  items: BuyerDigitalDeliveryItemDto[];
  deliveryNote?: string | null;
  file?: BuyerDigitalDeliveryFileDto | null;
}

/**
 * RFC 7807 problem body, narrowed to the fields the UI reads.
 *
 * `retryAfterSeconds` is the extension `DigitalResendLimiter` attaches to a 429
 * `digital_resend_rate_limited` (`DigitalDeliveryService` also forwards the
 * Telegram throttle's wait). The copy for the two 429 leaves is a wait-worded
 * sentence with no interpolation slot, so nothing renders the number yet — it is
 * typed here so a caller that wants a countdown reads it instead of re-parsing
 * the body (ADR-0020 D3).
 */
export interface DigitalProblem {
  code?: string;
  detail?: string;
  title?: string;
  status?: number;
  retryAfterSeconds?: number;
}

export interface DigitalResult<T> {
  data?: T;
  error?: DigitalProblem;
}

/** The server's per-file cap (`DigitalDeliveryService.UploadFileAsync`). */
export const DIGITAL_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** The server's extension allow-list, lower-case, without the dot. */
export const DIGITAL_FILE_EXTENSIONS = [
  'pdf',
  'zip',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'epub',
  'mp3',
  'mp4',
] as const;
export const DIGITAL_FILE_ACCEPT = DIGITAL_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(',');
/** `AddDigitalCodesRequest` is capped at 5,000 lines per call. */
export const DIGITAL_MAX_CODE_LINES = 5000;
export const DIGITAL_NOTE_MAX = 1000;
export const DIGITAL_STATIC_MAX = 4000;

/**
 * Mirrors the server: the extension is the last dot of the **last path segment**,
 * so `a/b.c/d` has no extension and `report.svg` is rejected before it is sent.
 */
export function digitalExtensionOf(fileName: string): string {
  const segment = (fileName || '').split(/[\\/]/).pop() ?? '';
  const dot = segment.lastIndexOf('.');
  return dot > 0 ? segment.slice(dot + 1).toLowerCase() : '';
}

/**
 * Client-side gate for the picker: the 20 MB cap and the allow-list are enforced
 * *before* a byte leaves the device, so the merchant never waits for a 415.
 */
export function validateDigitalFile(file: File): 'file_too_large' | 'unsupported_media_type' | null {
  if (file.size > DIGITAL_MAX_UPLOAD_BYTES) {
    return 'file_too_large';
  }
  const extension = digitalExtensionOf(file.name);
  if (!extension || !(DIGITAL_FILE_EXTENSIONS as readonly string[]).includes(extension)) {
    return 'unsupported_media_type';
  }
  return null;
}

/**
 * The digital-only problem codes. Contract §11.2 hands the eager `errors.*`
 * entries to the wiring step, so until then these codes are translated from the
 * lazy v0.6.0 bundle under `merchant.digital.error*` / `buyer.digital.error*`.
 *
 * ADR-0020 D3 — the five resend outcomes the owner saw as «خطای نامشخص»:
 * `digital_delivery_not_found` (404), `digital_delivery_not_retryable` (409),
 * `digital_resend_rate_limited` (429), `robot_blocked` (403) and
 * `telegram_unavailable` (503). The legacy `resend_rate_limited` stays mapped so
 * records written before the split keep their copy.
 */
const MERCHANT_PROBLEM_LEAVES: Record<string, string> = {
  digital_config_invalid: 'errorConfigInvalid',
  digital_codes_invalid: 'errorCodesInvalid',
  digital_code_claimed: 'errorCodeClaimed',
  digital_delivery_not_retryable: 'errorNotRetryable',
  digital_delivery_not_found: 'errorDeliveryNotFound',
  digital_resend_rate_limited: 'errorRateLimited',
  // Pre-split writer: records and older responses still say `resend_rate_limited`.
  resend_rate_limited: 'errorRateLimited',
  robot_blocked: 'errorRobotBlocked',
  telegram_unavailable: 'errorTelegramUnavailable',
};

const BUYER_PROBLEM_LEAVES: Record<string, string> = {
  resend_rate_limited: 'errorRateLimited',
  digital_resend_rate_limited: 'errorRateLimited',
  digital_delivery_not_paid: 'errorNotPaid',
  digital_delivery_disabled: 'errorDeliveryDisabled',
  digital_download_not_found: 'errorDownloadNotFound',
  digital_delivery_not_retryable: 'errorNotRetryable',
  digital_delivery_not_found: 'errorDeliveryNotFound',
  robot_blocked: 'errorRobotBlocked',
  telegram_unavailable: 'errorTelegramUnavailable',
};

const ALLOWED_PROBLEM_CODES: Readonly<Record<string, string>> = PROBLEM_CODE_KEYS;

/**
 * One translation key for any digital failure. Digital-only codes resolve inside
 * the lazy bundle; codes the shared allow-list already owns (`file_too_large`,
 * `unsupported_media_type`, `empty_file`, `product_not_found`, …) keep using the
 * eager `errors.*` copy; everything else falls back to the local generic string.
 * A raw server `detail`/`title` never reaches visible text.
 */
export function digitalProblemKey(error: unknown, scope: 'merchant' | 'buyer'): string {
  const code = extractProblemCode(error);
  if (code) {
    const leaves = scope === 'merchant' ? MERCHANT_PROBLEM_LEAVES : BUYER_PROBLEM_LEAVES;
    const leaf = leaves[code];
    if (leaf) {
      return `${scope}.digital.${leaf}`;
    }
    const allowed = ALLOWED_PROBLEM_CODES[code];
    if (allowed) {
      return allowed;
    }
  }
  return `${scope}.digital.errorGeneric`;
}

/**
 * Human file size for the uploader. `formatNumber` keeps the digits in the page's
 * numeral system and the unit comes from copy, so the run is bidi-safe.
 */
export function fileSizeParts(sizeBytes: number): { value: number; unit: 'kb' | 'mb' } {
  const bytes = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
  return bytes >= 1024 * 1024
    ? { value: Math.round((bytes / (1024 * 1024)) * 10) / 10, unit: 'mb' }
    : { value: Math.max(1, Math.round(bytes / 1024)), unit: 'kb' };
}

function bearerHeaders(json: boolean): Headers {
  const headers = new Headers();
  const token = getAccessToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (json) {
    headers.set('Content-Type', 'application/json');
  }
  return headers;
}

async function readProblem(response: Response): Promise<DigitalProblem> {
  try {
    const body = (await response.json()) as DigitalProblem;
    return { ...body, status: response.status };
  } catch {
    /* A non-JSON failure (gateway, proxy timeout) still needs a status. */
  }
  return { status: response.status };
}

async function request<T>(
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
): Promise<DigitalResult<T>> {
  const hasBody = init.body !== undefined;
  try {
    const response = await fetch(path, {
      method: init.method,
      headers: bearerHeaders(hasBody),
      body: hasBody ? JSON.stringify(init.body) : undefined,
    });

    if (!response.ok) {
      return { error: await readProblem(response) };
    }

    if (response.status === 204) {
      return { data: undefined };
    }

    return { data: (await response.json()) as T };
  } catch (error) {
    /* A transport failure has no problem code: callers show the generic copy. */
    return { error: { code: 'network_failed', detail: error instanceof Error ? error.message : '' } };
  }
}

const MERCHANT = '/api/v1/merchant';
const STOREFRONT = '/api/v1/storefront';

export function getDigitalConfig(productId: string, variantId?: string): Promise<DigitalResult<DigitalDeliveryConfigDto>> {
  const query = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
  return request<DigitalDeliveryConfigDto>(
    `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-delivery${query}`,
    { method: 'GET' },
  );
}

export function updateDigitalConfig(
  productId: string,
  body: UpdateDigitalDeliveryRequest,
  variantId?: string,
): Promise<DigitalResult<DigitalDeliveryConfigDto>> {
  const query = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
  return request<DigitalDeliveryConfigDto>(
    `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-delivery${query}`,
    { method: 'PUT', body },
  );
}

/**
 * Uploads the delivery file. Raw `FormData` on purpose: `shared/api/uploads.ts`
 * re-encodes images through a canvas, which would corrupt a PDF or a zip.
 */
export async function uploadDigitalFile(
  productId: string,
  file: File,
  variantId?: string,
): Promise<DigitalResult<DigitalDeliveryConfigDto>> {
  const form = new FormData();
  form.append('file', file, file.name);

  try {
    const response = await fetch(
      `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-delivery/file${variantId ? `?variantId=${encodeURIComponent(variantId)}` : ''}`,
      { method: 'POST', headers: bearerHeaders(false), body: form },
    );
    if (!response.ok) {
      return { error: await readProblem(response) };
    }
    return { data: (await response.json()) as DigitalDeliveryConfigDto };
  } catch (error) {
    return { error: { code: 'network_failed', detail: error instanceof Error ? error.message : '' } };
  }
}

export function addDigitalCodes(
  productId: string,
  codes: string[],
  variantId?: string,
): Promise<DigitalResult<AddDigitalCodesResult>> {
  const query = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
  return request<AddDigitalCodesResult>(
    `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-codes${query}`,
    { method: 'POST', body: { codes } },
  );
}

export function listDigitalCodes(
  productId: string,
  options: { page: number; pageSize: number; reveal: boolean; claimed?: boolean | null; variantId?: string },
): Promise<DigitalResult<DigitalCodePageDto>> {
  const params = new URLSearchParams({
    page: String(options.page),
    pageSize: String(options.pageSize),
    reveal: options.reveal ? 'true' : 'false',
  });
  if (typeof options.claimed === 'boolean') {
    params.set('claimed', options.claimed ? 'true' : 'false');
  }
  if (options.variantId) {
    params.set('variantId', options.variantId);
  }
  return request<DigitalCodePageDto>(
    `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-codes?${params.toString()}`,
    { method: 'GET' },
  );
}

export function deleteDigitalCode(productId: string, codeId: string, variantId?: string): Promise<DigitalResult<unknown>> {
  const query = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
  return request<unknown>(
    `${MERCHANT}/products/${encodeURIComponent(productId)}/digital-codes/${encodeURIComponent(codeId)}${query}`,
    { method: 'DELETE' },
  );
}

export function retryOrderDigitalDelivery(orderId: string): Promise<DigitalResult<RetryDigitalDeliveryResult>> {
  return request<RetryDigitalDeliveryResult>(
    `${MERCHANT}/orders/${encodeURIComponent(orderId)}/digital-delivery/retry`,
    { method: 'POST' },
  );
}

export function resendOrderDigitalDelivery(
  shopSlug: string,
  orderId: string,
): Promise<DigitalResult<ResendDigitalDeliveryResult>> {
  return request<ResendDigitalDeliveryResult>(
    `${STOREFRONT}/${encodeURIComponent(shopSlug)}/orders/${encodeURIComponent(orderId)}/digital-delivery/resend-telegram`,
    { method: 'POST' },
  );
}

export function mintDigitalDownloadToken(
  shopSlug: string,
  orderId: string,
  deliveryId: string,
): Promise<DigitalResult<DigitalDownloadTokenDto>> {
  return request<DigitalDownloadTokenDto>(
    `${STOREFRONT}/${encodeURIComponent(shopSlug)}/orders/${encodeURIComponent(orderId)}/digital-delivery/${encodeURIComponent(deliveryId)}/download-token`,
    { method: 'POST' },
  );
}

/** Anonymous, short-lived: the token is the only credential in the URL. */
export function digitalDownloadUrl(token: string): string {
  return `/api/v1/public/digital-downloads/${encodeURIComponent(token)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readItems(value: unknown): BuyerDigitalDeliveryItemDto[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.value !== 'string') {
      return [];
    }
    return [{ index: typeof entry.index === 'number' ? entry.index : 0, value: entry.value }];
  });
}

function readFile(value: unknown): BuyerDigitalDeliveryFileDto | null {
  if (!isRecord(value) || typeof value.fileName !== 'string') {
    return null;
  }
  return {
    fileName: value.fileName,
    sizeBytes: typeof value.sizeBytes === 'number' ? value.sizeBytes : 0,
    hasDownload: value.hasDownload === true,
  };
}

/**
 * Reads `digitalDeliveries` off an order body without trusting it.
 *
 * The field exists on `OrderDetailDto` from B2 onwards (`= null` default) but is
 * absent from the regenerated client until W4, so the buyer page feature-detects
 * it at runtime: an order without the field, or with a malformed one, simply
 * renders no «اقلام تحویل‌شده» card.
 */
export function readBuyerDigitalDeliveries(order: unknown): BuyerDigitalDeliveryDto[] {
  if (!isRecord(order) || !Array.isArray(order.digitalDeliveries)) {
    return [];
  }

  return order.digitalDeliveries.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.deliveryId !== 'string' || typeof entry.productName !== 'string') {
      return [];
    }
    const status = typeof entry.status === 'string' ? entry.status : 'Pending';
    return [
      {
        deliveryId: entry.deliveryId,
        productId: typeof entry.productId === 'string' ? entry.productId : '',
        productName: entry.productName,
        deliveryType: typeof entry.deliveryType === 'string' ? entry.deliveryType : 'None',
        status: status as DigitalDeliveryStatus,
        items: readItems(entry.items),
        deliveryNote: typeof entry.deliveryNote === 'string' ? entry.deliveryNote : null,
        file: readFile(entry.file),
      },
    ];
  });
}
