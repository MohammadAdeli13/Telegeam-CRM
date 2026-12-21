import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  absoluteImageUrl,
  downloadImage,
  downloadImageUrl,
  imageDownloadName,
  isSafeImageUrl,
} from '@/shared/lib/image-download';

/**
 * W8-1 — the download sink's URL guard.
 *
 * Every product image URL travels through `absoluteImageUrl` before it reaches an
 * `<a download>` click or the WebView's `openLink`, so a hostile scheme must never
 * resolve into a click. The audit fixtures ship 1x1 `data:image/…` URIs, which stay
 * allowed; everything that is not http(s), blob or an image data URI is refused.
 */

describe('image download URL guard (W8-1)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('resolves relative API paths to absolute http(s) URLs', () => {
    expect(absoluteImageUrl('/uploads/product.png')).toBe(
      'http://localhost:3000/uploads/product.png',
    );
    expect(absoluteImageUrl('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
  });

  it('keeps inline data-image URIs and local object URLs', () => {
    expect(isSafeImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeImageUrl('blob:http://localhost:3000/2a1b')).toBe(true);
    expect(absoluteImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
  });

  it('refuses script and file schemes before they can reach a click', () => {
    for (const hostile of [
      'javascript:alert(1)',
      ' javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'vbscript:msgbox',
      'file:///etc/passwd',
      'data:text/html;base64,PHNjcmlwdD4=',
    ]) {
      expect(isSafeImageUrl(hostile), hostile).toBe(false);
      expect(absoluteImageUrl(hostile), hostile).toBe('');
    }
  });

  it('never issues a click for an unsafe URL', () => {
    let clicked = 0;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      clicked += 1;
    });

    downloadImage('javascript:alert(1)', 'name.png');
    expect(clicked).toBe(0);
  });

  it('derives a safe file name from the title and keeps the source extension', () => {
    expect(imageDownloadName('قهوه اسپرسو/a*b', 'https://cdn.example.com/x.webp', 2)).toBe(
      'قهوه اسپرسو a b-3.webp',
    );
    expect(imageDownloadName('   ', 'data:image/png;base64,iVBORw0KGgo=', 0)).toBe('image-1.png');
  });
});

/**
 * Wave 10 A-5 — the download URL itself.
 *
 * The server turns `?download=1` into `Content-Disposition: attachment`, so the
 * flag must be present exactly once on every http(s) URL the sinks receive, an
 * existing query must survive, and no URL may gain a second `?`.
 */
describe('download URL carries download=1 exactly once (Wave 10 A-5)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('appends the flag once to a plain absolute URL', () => {
    const url = downloadImageUrl('https://cdn.example.com/product.png');
    expect(url).toBe('https://cdn.example.com/product.png?download=1');
    expect(url.split('download=').length - 1).toBe(1);
    expect(url.split('?').length - 1).toBe(1);
  });

  it('merges with an existing query instead of concatenating a second ?', () => {
    const url = downloadImageUrl('https://cdn.example.com/product.png?v=2&size=full');
    expect(url).toBe('https://cdn.example.com/product.png?v=2&size=full&download=1');
    expect(url.split('?').length - 1).toBe(1);
    expect(new URL(url).searchParams.get('v')).toBe('2');
    expect(new URL(url).searchParams.get('size')).toBe('full');
    expect(new URL(url).searchParams.getAll('download')).toEqual(['1']);
  });

  it('replaces an existing download value instead of duplicating it', () => {
    const url = downloadImageUrl('https://cdn.example.com/product.png?download=0&download=0');
    expect(new URL(url).searchParams.getAll('download')).toEqual(['1']);
  });

  it('resolves a relative API path onto the current origin', () => {
    expect(downloadImageUrl('/uploads/product.png')).toBe(
      'http://localhost:3000/uploads/product.png?download=1',
    );
  });

  it('leaves data: and blob: URLs untouched — a query would corrupt them', () => {
    expect(downloadImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
    expect(downloadImageUrl('blob:http://localhost:3000/2a1b')).toBe(
      'blob:http://localhost:3000/2a1b',
    );
  });

  it('still refuses an unsafe scheme', () => {
    expect(downloadImageUrl('javascript:alert(1)')).toBe('');
    expect(downloadImageUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('');
  });
});

/**
 * Wave 9 item 4 / Wave 10 A-5 — the Bot API 8.0 downloader is gated, refusals
 * are real refusals, every sink receives the `?download=1` URL and the call
 * payload is the documented `{ url, file_name }` object.
 */
describe('image download bridge gate (Wave 9 item 4, Wave 10 A-5)', () => {
  const IMAGE = 'https://cdn.example.com/product.png';
  /** Every sink must receive this URL, never the bare image URL. */
  const DOWNLOAD = 'https://cdn.example.com/product.png?download=1';
  const FILE = 'product-1.png';

  beforeEach(() => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  interface BridgeOptions {
    version?: boolean | 'throw';
    download?: (
      params: { url: string; file_name: string },
      callback?: (accepted: boolean) => void,
    ) => void;
  }

  function installWebApp({ version = true, download }: BridgeOptions) {
    window.Telegram = {
      WebApp: {
        initData: 'query_id=1&hash=abc',
        openLink: openLinkMock,
        downloadFile: download,
        isVersionAtLeast:
          version === 'throw'
            ? () => {
                throw new Error('bridge exploded');
              }
            : () => version === true,
      },
    };
  }

  const openLinkMock = vi.fn();

  function expectReportedOnce(callback: ReturnType<typeof vi.fn>, outcome: string) {
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(outcome);
  }

  afterEach(() => {
    delete window.Telegram;
    openLinkMock.mockReset();
    // An `<a download>` spy from one case must never leak into the next one.
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('opens the link when the client predates Bot API 8.0', () => {
    const download = vi.fn();
    installWebApp({ version: false, download });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).not.toHaveBeenCalled();
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(DOWNLOAD);
    expect(outcome).toBe('unsupported');
    expectReportedOnce(onOutcome, 'unsupported');
  });

  it('opens the link when the client exposes no downloadFile', () => {
    installWebApp({ version: true });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(DOWNLOAD);
    expect(outcome).toBe('unsupported');
    expectReportedOnce(onOutcome, 'unsupported');
  });

  it('treats accepted === false as a refusal and falls back to an anchor click', () => {
    // QA M3 — the 8.0 refusal callback is asynchronous, so the tap's activation is
    // gone by then; `openLink` can be swallowed. The fallback is an <a download>
    // click, which needs no activation, and the outcome still reaches the caller.
    const download = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
        callback?.(false);
      },
    );
    installWebApp({ version: true, download });
    const clicked: Array<{ name: string; href: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ name: this.download, href: this.getAttribute('href') ?? '' });
    });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(
      { url: DOWNLOAD, file_name: FILE },
      expect.any(Function),
    );
    // The fallback saves the download URL, not the bare viewer URL.
    expect(clicked).toEqual([{ name: FILE, href: DOWNLOAD }]);
    expect(outcome).toBe('refused');
    expectReportedOnce(onOutcome, 'refused');
  });

  it('accepts the bridge download without opening any link', () => {
    const download = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
        callback?.(true);
      },
    );
    installWebApp({ version: true, download });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).toHaveBeenCalledTimes(1);
    // The real client only understands the object form; positional args are ignored.
    expect(download).toHaveBeenCalledWith(
      { url: DOWNLOAD, file_name: FILE },
      expect.any(Function),
    );
    expect(openLinkMock).not.toHaveBeenCalled();
    expect(outcome).toBe('downloaded');
    expectReportedOnce(onOutcome, 'downloaded');
  });

  /**
   * F2 — a missing verdict is NOT an acceptance. The previous
   * `accepted !== false` check reported a started download for `undefined`.
   */
  it('reports a missing verdict as a refusal, never as a started download', () => {
    const download = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted?: boolean) => void) => {
        callback?.(undefined);
      },
    );
    installWebApp({ version: true, download: download as never });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(outcome).toBe('refused');
    expect(outcome).not.toBe('downloaded');
    expectReportedOnce(onOutcome, 'refused');
  });

  it('reports pending (not downloaded) when the client never calls back', () => {
    const download = vi.fn();
    installWebApp({ version: true, download });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).toHaveBeenCalledTimes(1);
    // The call is issued, the verdict is still in flight: nothing claims success.
    expect(outcome).toBe('pending');
    expect(onOutcome).not.toHaveBeenCalledWith('downloaded');
    expect(onOutcome).not.toHaveBeenCalled();
  });

  it('reports an explicit refusal once, and the fallback still saves the file', () => {
    const download = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
        callback?.(false);
      },
    );
    installWebApp({ version: true, download });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.download);
    });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(outcome).toBe('refused');
    expect(clicked).toEqual([FILE]);
    expectReportedOnce(onOutcome, 'refused');
  });

  it('merges the flag into an image URL that already has a query', () => {
    const download = vi.fn(
      (_params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => {
        callback?.(true);
      },
    );
    installWebApp({ version: true, download });

    downloadImage(`${IMAGE}?v=2`, FILE);

    const payload = download.mock.calls[0]?.[0] as { url: string; file_name: string };
    expect(payload.url).toBe(`${IMAGE}?v=2&download=1`);
    expect(payload.url.split('download=').length - 1).toBe(1);
    expect(payload.url.split('?').length - 1).toBe(1);
  });

  it('opens the link when the bridge throws', () => {
    installWebApp({
      version: true,
      download: () => {
        throw new Error('client refused');
      },
    });

    const outcome = downloadImage(IMAGE, FILE);

    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(DOWNLOAD);
    expect(outcome).toBe('unsupported');
  });

  it('opens the link when the version probe itself throws', () => {
    const download = vi.fn();
    installWebApp({ version: 'throw', download });

    const outcome = downloadImage(IMAGE, FILE);

    expect(download).not.toHaveBeenCalled();
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(DOWNLOAD);
    expect(outcome).toBe('unsupported');
  });

  it('keeps the anchor download path outside Telegram and reports it', () => {
    const clicked: Array<{ name: string; href: string }> = [];
    const anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click() {
      clicked.push({ name: this.download, href: this.getAttribute('href') ?? '' });
    };

    window.Telegram = { WebApp: { openLink: openLinkMock } };
    const onOutcome = vi.fn();

    try {
      const outcome = downloadImage(IMAGE, FILE, onOutcome);
      expect(clicked).toEqual([{ name: FILE, href: DOWNLOAD }]);
      expect(openLinkMock).not.toHaveBeenCalled();
      expect(outcome).toBe('browser');
      expectReportedOnce(onOutcome, 'browser');
    } finally {
      HTMLAnchorElement.prototype.click = anchorClick;
    }
  });

  it('reports an unsafe URL as blocked without touching any sink', () => {
    installWebApp({ version: true, download: vi.fn() });
    const onOutcome = vi.fn();

    const outcome = downloadImage('javascript:alert(1)', FILE, onOutcome);

    expect(openLinkMock).not.toHaveBeenCalled();
    expect(outcome).toBe('blocked');
    expectReportedOnce(onOutcome, 'blocked');
  });
});
