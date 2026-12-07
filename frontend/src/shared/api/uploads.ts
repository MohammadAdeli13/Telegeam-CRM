import type { components } from '@/types/api';
import { extensionOf, imageMime } from '@/shared/lib/image-file';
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

/** A camera photo above this size is re-encoded before it leaves the device. */
const COMPRESS_ABOVE_BYTES = 1.5 * 1024 * 1024;
/** The server's per-file cap: an encoded blob above it would be rejected. */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 1600;
const LOGO_MAX_SIDE = 512;
const JPEG_QUALITY = 0.82;
/** The canvas decode is the last in-memory resort; it must not hang forever. */
const DECODE_TIMEOUT_MS = 10_000;

/** ASCII multipart file names: a Persian file name is unreadable in server logs. */
const UPLOAD_NAME_BY_MIME: Record<string, string> = {
  'image/jpeg': 'upload.jpg',
  'image/png': 'upload.png',
  'image/webp': 'upload.webp',
  'image/gif': 'upload.gif',
};

/**
 * W4-1 — Android WebViews invalidate the gallery URI between `change` and
 * `fetch` (`ERR_UPLOAD_FILE_CHANGED`) and can reject `file.arrayBuffer()` with a
 * `NotReadableError`, so the read degrades instead of throwing:
 * `arrayBuffer()` → `FileReader` → native canvas decode → raw `File` (the caller).
 */
async function readViaFileReader(file: File): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as ArrayBuffer);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('read failed'));
    };
    reader.readAsArrayBuffer(file);
  });
}

async function readBytes(file: File): Promise<ArrayBuffer | null> {
  try {
    return await file.arrayBuffer();
  } catch {
    // A content:// URI the WebView already invalidated: try the older reader API.
  }
  if (typeof FileReader === 'undefined') {
    return null;
  }
  try {
    return await readViaFileReader(file);
  } catch {
    return null;
  }
}

/**
 * Decodes through an `<img>` and a canvas, which reads the bitmap the WebView
 * already has in memory instead of re-reading the invalidated file. Always
 * re-encodes as JPEG, so it doubles as the compression pass. Resolves `null`
 * (never rejects) when canvas is unavailable or the image cannot be decoded.
 */
function decodeWithCanvas(file: File, maxSide?: number): Promise<Blob | null> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(null);
  }

  return new Promise<Blob | null>((resolve) => {
    let objectUrl: string | null = null;
    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Revocation is best-effort; the upload must still settle.
        }
      }
      resolve(blob);
    };

    let image: HTMLImageElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      objectUrl = URL.createObjectURL(file);
      image = new Image();
      // A canvas that never calls back must not hang the upload forever.
      timer = setTimeout(() => finish(null), DECODE_TIMEOUT_MS);
    } catch {
      finish(null);
      return;
    }

    image.onload = () => {
      try {
        const longest = Math.max(image.naturalWidth, image.naturalHeight);
        const scale = maxSide && longest > maxSide ? maxSide / longest : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale) || 1);
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale) || 1);
        const context = canvas.getContext('2d');
        if (!context) {
          finish(null);
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        // A PNG keeps its alpha channel: a re-encoded logo would otherwise
        // flatten a transparent background to black. A PNG that still lands
        // over the server cap is re-encoded as JPEG instead of being rejected.
        const outputType = imageMime(file) === 'image/png' ? 'image/png' : 'image/jpeg';
        canvas.toBlob(
          (blob) => {
            if (blob && blob.size > MAX_UPLOAD_BYTES && outputType !== 'image/jpeg') {
              canvas.toBlob((jpeg) => finish(jpeg), 'image/jpeg', JPEG_QUALITY);
              return;
            }
            finish(blob);
          },
          outputType,
          JPEG_QUALITY,
        );
      } catch {
        finish(null);
      }
    };
    image.onerror = () => finish(null);
    image.src = objectUrl;
  });
}

/**
 * Reads the picker `File` into an in-memory `Blob`, or `null` when every read
 * path failed (the caller then hands the raw `File` to `FormData`).
 */
async function toInMemoryBlob(file: File, maxSide = MAX_SIDE): Promise<Blob | null> {
  const mime = imageMime(file);
  const compress = file.size > COMPRESS_ABOVE_BYTES && mime !== 'image/gif';

  if (compress) {
    // Downscale first: the bytes never need to enter JS memory at full size.
    const compressed = await decodeWithCanvas(file, maxSide);
    if (compressed) {
      return compressed;
    }
  }

  const buffer = await readBytes(file);
  if (buffer) {
    return new Blob([buffer], { type: mime });
  }

  return decodeWithCanvas(file, compress ? maxSide : undefined);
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
 * caller opts in: the logo / default-image / receipt uploads replace one stored
 * file (idempotent), while a product-image upload that reached the API with a
 * lost response would append a duplicate on a blind re-send.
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

/**
 * Appends the in-memory copy under an ASCII name derived from the MIME type.
 * Returns a problem code when even the raw `File` could not be appended, so no
 * `DOMException` ever escapes to the caller.
 */
async function appendFile(
  form: FormData,
  file: File,
  maxSide?: number,
): Promise<string | null> {
  const fallbackName =
    UPLOAD_NAME_BY_MIME[imageMime(file)] ?? `upload.${extensionOf(file.name) || 'jpg'}`;

  try {
    const blob = await toInMemoryBlob(file, maxSide);
    if (blob) {
      // A canvas re-encode is JPEG even when the pick was a PNG: name the part
      // after the bytes actually sent, never after the picker's MIME.
      form.append('file', blob, UPLOAD_NAME_BY_MIME[blob.type] ?? fallbackName);
      return null;
    }
  } catch {
    // Fall through: the raw picker File still gives fetch a chance to send bytes.
  }

  try {
    form.append('file', file, fallbackName);
    return null;
  } catch {
    return 'file_read_failed';
  }
}

/** Shared prologue: build the form or return the read failure as a problem. */
async function buildForm(
  file: File,
  maxSide?: number,
  altText?: string,
): Promise<{ form: FormData } | { error: UploadProblem }> {
  const form = new FormData();
  const failure = await appendFile(form, file, maxSide);
  if (failure) {
    return { error: { code: failure } };
  }
  if (altText && altText.trim().length > 0) {
    form.append('altText', altText.trim());
  }
  return { form };
}

/**
 * Uploads a product image via multipart/form-data to POST /api/v1/merchant/products/{id}/images.
 */
export async function uploadProductImage(
  productId: string,
  file: File,
  altText?: string,
): Promise<UploadResult<ProductImageDto>> {
  const prepared = await buildForm(file, MAX_SIDE, altText);
  if ('error' in prepared) {
    return { error: prepared.error };
  }

  // Never retried: a blind re-send could append a duplicate image.
  return postMultipart<ProductImageDto>(
    `/api/v1/merchant/products/${encodeURIComponent(productId)}/images`,
    prepared.form,
  );
}

/**
 * Uploads or replaces the active shop logo via POST /api/v1/merchant/shop/logo.
 */
export async function uploadShopLogo(file: File): Promise<UploadResult<MerchantShopDto>> {
  const prepared = await buildForm(file, LOGO_MAX_SIDE);
  if ('error' in prepared) {
    return { error: prepared.error };
  }
  // Replacing the logo is idempotent, so a dropped connection is retried once.
  return postMultipart<MerchantShopDto>('/api/v1/merchant/shop/logo', prepared.form, true);
}

/**
 * Uploads or replaces the active shop's default product placeholder image.
 */
export async function uploadDefaultProductImage(
  file: File,
): Promise<UploadResult<MerchantShopDto>> {
  const prepared = await buildForm(file);
  if ('error' in prepared) {
    return { error: prepared.error };
  }
  return postMultipart<MerchantShopDto>('/api/v1/merchant/shop/default-product-image', prepared.form, true);
}

/**
 * Uploads a card-to-card payment receipt image for a customer's storefront order.
 */
export async function uploadOrderReceipt(
  shopSlug: string,
  orderId: string,
  file: File,
): Promise<UploadResult<OrderDetailDto>> {
  const prepared = await buildForm(file);
  if ('error' in prepared) {
    return { error: prepared.error };
  }
  return postMultipart<OrderDetailDto>(
    `/api/v1/storefront/${encodeURIComponent(shopSlug)}/orders/${encodeURIComponent(orderId)}/receipt`,
    prepared.form,
    // Replacing one receipt file is idempotent, so this one retries a dropped
    // connection: it is the upload the live-Telegram defect was about.
    true,
  );
}
