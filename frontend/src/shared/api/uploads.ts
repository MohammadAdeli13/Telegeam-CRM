import type { components } from '@/types/api';
import { getAccessToken } from './session';

type ProductImageDto = components['schemas']['ProductImageDto'];
type MerchantShopDto = components['schemas']['MerchantShopDto'];
type OrderDetailDto = components['schemas']['OrderDetailDto'];

export interface UploadProblem {
  code?: string;
  detail?: string;
  title?: string;
  status?: number;
}

export interface UploadResult<T = ProductImageDto> {
  data?: T;
  error?: UploadProblem;
}

/** One retry only, after a short pause: a dropped mobile connection is not a 5xx. */
const NETWORK_RETRY_DELAY_MS = 250;
const NETWORK_FAILURE = /failed to fetch|networkerror|load failed|err_upload_file_changed/i;

/**
 * W4-1 — Android WebViews invalidate the gallery URI between `change` and
 * `fetch` (`ERR_UPLOAD_FILE_CHANGED`), so the picker `File` is read into memory
 * first and only an in-memory `Blob` ever reaches `FormData`/`fetch`.
 */
async function toInMemoryBlob(file: File): Promise<Blob> {
  const buffer = await file.arrayBuffer();
  return new Blob([buffer], { type: file.type || 'image/jpeg' });
}

/** A thrown `TypeError`/`Failed to fetch` is a transport failure worth one retry. */
function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  return error instanceof Error && NETWORK_FAILURE.test(error.message);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Maps a non-JSON failure by status: no English `statusText` may reach the UI. */
function statusProblem(status: number): UploadProblem {
  return status === 413
    ? { status: 413, code: 'payload_too_large' }
    : { status, code: 'upload_failed' };
}

async function sendMultipart<T>(url: string, form: FormData): Promise<UploadResult<T>> {
  const headers = new Headers();
  const token = getAccessToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  // No `Content-Type` on purpose: the browser writes the multipart boundary.
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: form,
  });

  if (response.ok) {
    try {
      const data = (await response.json()) as T;
      return { data };
    } catch {
      return { error: statusProblem(response.status) };
    }
  }

  try {
    const problem = (await response.json()) as UploadProblem;
    return { error: problem };
  } catch {
    return { error: statusProblem(response.status) };
  }
}

/**
 * Sends the multipart POST. A transport failure is retried **only** when the
 * caller opts in: the receipt upload replaces one stored file (idempotent), while
 * a product-image or logo upload that reached the API with a lost response would
 * append a duplicate on a blind re-send.
 */
async function postMultipart<T>(
  url: string,
  form: FormData,
  retryOnNetwork = false,
): Promise<UploadResult<T>> {
  try {
    return await sendMultipart<T>(url, form);
  } catch (error) {
    if (!retryOnNetwork || !isNetworkFailure(error)) {
      return { error: { code: 'upload_failed' } };
    }
  }

  await wait(NETWORK_RETRY_DELAY_MS);

  try {
    return await sendMultipart<T>(url, form);
  } catch {
    return { error: { code: 'upload_failed' } };
  }
}

/** Appends the in-memory copy under the original picker name. */
async function appendFile(form: FormData, file: File): Promise<void> {
  const blob = await toInMemoryBlob(file);
  form.append('file', blob, file.name || 'upload.jpg');
}

/**
 * Uploads a product image via multipart/form-data to POST /api/v1/merchant/products/{id}/images.
 */
export async function uploadProductImage(
  productId: string,
  file: File,
  altText?: string,
): Promise<UploadResult<ProductImageDto>> {
  const form = new FormData();
  await appendFile(form, file);
  if (altText && altText.trim().length > 0) {
    form.append('altText', altText.trim());
  }

  return postMultipart<ProductImageDto>(
    `/api/v1/merchant/products/${encodeURIComponent(productId)}/images`,
    form,
  );
}

/**
 * Uploads or replaces the active shop logo via POST /api/v1/merchant/shop/logo.
 */
export async function uploadShopLogo(file: File): Promise<UploadResult<MerchantShopDto>> {
  const form = new FormData();
  await appendFile(form, file);
  return postMultipart<MerchantShopDto>('/api/v1/merchant/shop/logo', form);
}

/**
 * Uploads or replaces the active shop's default product placeholder image.
 */
export async function uploadDefaultProductImage(
  file: File,
): Promise<UploadResult<MerchantShopDto>> {
  const form = new FormData();
  await appendFile(form, file);
  return postMultipart<MerchantShopDto>('/api/v1/merchant/shop/default-product-image', form);
}

/**
 * Uploads a card-to-card payment receipt image for a customer's storefront order.
 */
export async function uploadOrderReceipt(
  shopSlug: string,
  orderId: string,
  file: File,
): Promise<UploadResult<OrderDetailDto>> {
  const form = new FormData();
  await appendFile(form, file);
  return postMultipart<OrderDetailDto>(
    `/api/v1/storefront/${encodeURIComponent(shopSlug)}/orders/${encodeURIComponent(orderId)}/receipt`,
    form,
    // Replacing one receipt file is idempotent, so this one retries a dropped
    // connection: it is the upload the live-Telegram defect was about.
    true,
  );
}
