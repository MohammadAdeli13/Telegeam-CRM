import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemMessage } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import {
  uploadDefaultProductImage,
  uploadOrderReceipt,
  uploadProductImage,
  uploadShopLogo,
} from '@/shared/api/uploads';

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
  vi.restoreAllMocks();
  clearSession();
});

function firstCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls[0];
  return { url: String(call?.[0] ?? ''), init: (call?.[1] ?? {}) as RequestInit };
}

describe('uploads transport (W4-1)', () => {
  it('appends an in-memory Blob under an ASCII name, never the picker File', async () => {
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
    expect(part?.name).toBe('upload.png');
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

/** A picker File whose `arrayBuffer()` fails the way Android WebView reports it. */
function unreadableFile(name = 'photo.jpg', type = 'image/jpeg'): File {
  const file = pickerFile(name, type);
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: vi
      .fn()
      .mockRejectedValue(new DOMException('The file could not be read.', 'NotReadableError')),
  });
  return file;
}

/** Fails the FileReader read path deterministically (jsdom does not decode images). */
function failFileReader(): void {
  vi.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (
    this: FileReader,
  ) {
    queueMicrotask(() => {
      this.dispatchEvent(new ProgressEvent('error'));
    });
  });
}

/** Makes the canvas decode path fail fast instead of waiting on a jsdom image. */
function failImageDecode(): void {
  class BrokenImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 0;
    naturalHeight = 0;
    set src(_value: string) {
      queueMicrotask(() => this.onerror?.());
    }
  }
  vi.stubGlobal('Image', BrokenImage);
}

describe('Android WebView read fallbacks and multipart naming', () => {
  it('falls back to FileReader when arrayBuffer() throws NotReadableError', async () => {
    const readerSpy = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-1' }));

    const result = await uploadProductImage('product-1', unreadableFile('photo.png', 'image/png'));

    expect(result.data).toEqual({ id: 'img-1' });
    expect(readerSpy).toHaveBeenCalledTimes(1);
    const part = (firstCall().init.body as FormData).get('file') as File;
    expect(part.size).toBe(PNG_BYTES.length);
    expect(part.type).toBe('image/png');
    expect(part.name).toBe('upload.png');
  });

  it('sends the raw picker File when arrayBuffer() and FileReader both fail', async () => {
    failFileReader();
    failImageDecode();
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-2' }));

    // The empty MIME proves the part is the picker File, not a re-typed Blob.
    const result = await uploadProductImage('product-1', unreadableFile('scan.jpg', ''));

    expect(result.data).toEqual({ id: 'img-2' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const part = (firstCall().init.body as FormData).get('file') as File;
    expect(part.size).toBe(PNG_BYTES.length);
    expect(part.type).toBe('');
    expect(part.name).toBe('upload.jpg');
  });

  it('returns file_read_failed when even the raw append throws, and never fetches', async () => {
    failFileReader();
    failImageDecode();
    const RealFormData = FormData;
    class ThrowingFormData extends RealFormData {
      override append(name: string, value: string | Blob, filename?: string): void {
        if (value instanceof File) {
          throw new DOMException('Cannot append the picker file.', 'InvalidStateError');
        }
        if (typeof value === 'string') {
          super.append(name, value);
          return;
        }
        super.append(name, value, filename);
      }
    }
    vi.stubGlobal('FormData', ThrowingFormData);

    const result = await uploadProductImage('product-1', unreadableFile());

    expect(result.error).toEqual({ code: 'file_read_failed' });
    expect(problemMessage(result.error, (key) => key)).toBe('errors.file_read_failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('normalizes a non-ASCII file name and an empty MIME to an ASCII name', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-3' }));

    await uploadProductImage(
      'product-1',
      new File([PNG_BYTES], 'عکس محصول نهایی.png', { type: 'image/png' }),
    );
    expect(((firstCall().init.body as FormData).get('file') as File).name).toBe('upload.png');

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse({ id: 'img-4' }));
    await uploadProductImage('product-1', new File([PNG_BYTES], 'IMG_0042.JPG', { type: '' }));

    const part = (firstCall().init.body as FormData).get('file') as File;
    expect(part.name).toBe('upload.jpg');
    expect(part.type).toBe('image/jpeg');
  });

  it('retries a dropped connection for the idempotent logo and default-image uploads', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ id: 'shop-1' }));

    const logo = await uploadShopLogo(pickerFile('logo.png'));

    expect(logo.data).toEqual({ id: 'shop-1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockClear();
    fetchMock
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce(jsonResponse({ id: 'shop-2' }));

    const placeholder = await uploadDefaultProductImage(pickerFile('placeholder.png'));

    expect(placeholder.data).toEqual({ id: 'shop-2' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the product-image upload unretried: a re-send could duplicate the image', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await uploadProductImage('product-1', pickerFile());

    expect(result.error).toEqual({ code: 'upload_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('re-encodes a >1.5 MB photo through canvas at the 1600 px / logo 512 px cap', async () => {
    const originalCreateElement = document.createElement.bind(document);
    const drawn: Array<{ width: number; height: number }> = [];
    let outputType = '';
    let oversizePng = false;

    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 4000;
      naturalHeight = 2000;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: () => drawn.push({ width: canvas.width, height: canvas.height }),
      }),
      toBlob: (callback: (blob: Blob | null) => void, type: string) => {
        outputType = type;
        // The first PNG encode can overshoot the server cap; the code must then
        // re-encode as JPEG instead of shipping a part the API would reject.
        if (oversizePng && type === 'image/png') {
          callback(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type }));
          return;
        }
        callback(new Blob(['jpeg'], { type }));
      },
    };
    vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) =>
      tag === 'canvas' ? (canvas as unknown as HTMLElement) : originalCreateElement(tag, options),
    );
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:big' });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });

    try {
      const bigJpeg = new File([new Uint8Array(1_600_000)], 'camera.jpg', { type: 'image/jpeg' });
      const arrayBufferSpy = vi.spyOn(bigJpeg, 'arrayBuffer');
      fetchMock.mockResolvedValue(jsonResponse({ id: 'img-5' }));

      await uploadProductImage('product-1', bigJpeg);

      expect(drawn[0]).toEqual({ width: 1600, height: 800 });
      expect(outputType).toBe('image/jpeg');
      expect(arrayBufferSpy).not.toHaveBeenCalled();
      const part = (firstCall().init.body as FormData).get('file') as File;
      expect(part.type).toBe('image/jpeg');
      expect(part.name).toBe('upload.jpg');

      drawn.length = 0;
      fetchMock.mockClear();
      fetchMock.mockResolvedValue(jsonResponse({ id: 'shop-3' }));
      await uploadShopLogo(new File([new Uint8Array(1_600_000)], 'logo.png', { type: 'image/png' }));

      expect(drawn[0]).toEqual({ width: 512, height: 256 });
      // A transparent PNG keeps its alpha: no flatten-to-black JPEG re-encode.
      expect(outputType).toBe('image/png');
      const logo = (firstCall().init.body as FormData).get('file') as File;
      expect(logo.type).toBe('image/png');
      expect(logo.name).toBe('upload.png');

      oversizePng = true;
      fetchMock.mockClear();
      fetchMock.mockResolvedValue(jsonResponse({ id: 'shop-4' }));
      await uploadShopLogo(new File([new Uint8Array(1_600_000)], 'huge.png', { type: 'image/png' }));

      const fallback = (firstCall().init.body as FormData).get('file') as File;
      expect(fallback.type).toBe('image/jpeg');
      expect(fallback.name).toBe('upload.jpg');
    } finally {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });
});
