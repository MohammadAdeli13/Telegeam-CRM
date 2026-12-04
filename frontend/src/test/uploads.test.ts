import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemMessage } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { uploadOrderReceipt, uploadProductImage } from '@/shared/api/uploads';

/**
 * W4-1 — the upload client's transport contract.
 *
 * An Android WebView can invalidate the gallery URI between `change` and
 * `fetch` (`ERR_UPLOAD_FILE_CHANGED`), so the picker `File` is read into memory
 * and only a `Blob` is appended. A pure transport failure is retried exactly
 * once; a non-JSON response is mapped by status, never by `statusText`.
 */

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/**
 * jsdom's `Blob` has no `arrayBuffer()` (every WebView the app ships to does).
 * The polyfill keeps the production path — `await file.arrayBuffer()` — intact
 * instead of stubbing the code under test.
 */
if (typeof Blob.prototype.arrayBuffer !== 'function') {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(reader.result as ArrayBuffer);
      };
      reader.onerror = () => {
        reject(reader.error ?? new Error('read failed'));
      };
      reader.readAsArrayBuffer(this);
    });
  };
}

function pickerFile(name = 'receipt.png', type = 'image/png'): File {
  return new File([PNG_BYTES], name, { type });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setSession({
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'en',
    },
    tenants: [],
    activeTenant: null,
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

function firstCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls[0];
  return { url: String(call?.[0] ?? ''), init: (call?.[1] ?? {}) as RequestInit };
}

describe('uploads transport (W4-1)', () => {
  it('appends an in-memory Blob under the picker name, never the picker File', async () => {
    const file = pickerFile();
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-1', url: '/img.png' }));

    const result = await uploadProductImage('product-1', file, 'Alt text');

    expect(result.data).toEqual({ id: 'img-1', url: '/img.png' });

    const { url, init } = firstCall();
    expect(url).toBe('/api/v1/merchant/products/product-1/images');
    expect(init.method).toBe('POST');

    const form = init.body as FormData;
    const part = form.get('file') as File | null;
    expect(part).toBeInstanceOf(Blob);
    expect(part).not.toBe(file);
    expect(part?.name).toBe('receipt.png');
    expect(part?.type).toBe('image/png');
    expect(part?.size).toBe(PNG_BYTES.length);
    expect(form.get('altText')).toBe('Alt text');
  });

  it('keeps the bearer header and never sets a multipart Content-Type', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-1' }));

    await uploadProductImage('product-1', pickerFile());

    const headers = firstCall().init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer test-token');
    expect(headers.has('content-type')).toBe(false);
  });

  it('retries a thrown TypeError exactly once and returns the second attempt', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ id: 'img-2' }));

    const result = await uploadOrderReceipt('demo-shop', 'order-1', pickerFile());

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ id: 'img-2' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not re-send an image upload after a transport failure', async () => {
    // A blind re-send could append a duplicate image: only the idempotent receipt
    // upload opts into the automatic retry.
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await uploadProductImage('product-1', pickerFile());

    expect(result.error).toEqual({ code: 'upload_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after the single retry when the transport keeps failing', async () => {
    fetchMock.mockRejectedValue(new TypeError('Load failed'));

    const result = await uploadOrderReceipt('demo-shop', 'order-1', pickerFile());

    expect(result.error).toEqual({ code: 'upload_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('maps a 413 with an HTML body to payload_too_large and does not retry', async () => {
    fetchMock.mockResolvedValue(
      new Response('<html><body>413 Request Entity Too Large</body></html>', {
        status: 413,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const result = await uploadOrderReceipt('demo-shop', 'order-1', pickerFile());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.error).toEqual({ status: 413, code: 'payload_too_large' });
    expect(problemMessage(result.error, (key) => key)).toBe('errors.payload_too_large');
  });

  it('maps any other non-JSON failure by status and never surfaces statusText', async () => {
    fetchMock.mockResolvedValue(
      new Response('boom', { status: 500, statusText: 'Internal Server Error' }),
    );

    const result = await uploadProductImage('product-1', pickerFile());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.error).toEqual({ status: 500, code: 'upload_failed' });
    expect(result.error?.title).toBeUndefined();
    expect(problemMessage(result.error, (key) => key)).toBe('errors.upload_failed');
  });

  it('returns the DTO from a 200 JSON body for a receipt upload', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 'order-1', status: 'AwaitingPayment' }));

    const result = await uploadOrderReceipt('demo-shop', 'order-1', pickerFile());

    expect(result.data).toEqual({ id: 'order-1', status: 'AwaitingPayment' });
    expect(firstCall().url).toBe('/api/v1/storefront/demo-shop/orders/order-1/receipt');
  });
});
