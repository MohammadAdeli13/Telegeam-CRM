import { afterEach, describe, expect, it } from 'vitest';
import {
  absoluteImageUrl,
  downloadImage,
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
  afterEach(() => {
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
    const anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click() {
      clicked += 1;
      anchorClick.call(this);
    };

    try {
      downloadImage('javascript:alert(1)', 'name.png');
      expect(clicked).toBe(0);
    } finally {
      HTMLAnchorElement.prototype.click = anchorClick;
    }
  });

  it('derives a safe file name from the title and keeps the source extension', () => {
    expect(imageDownloadName('قهوه اسپرسو/a*b', 'https://cdn.example.com/x.webp', 2)).toBe(
      'قهوه اسپرسو a b-3.webp',
    );
    expect(imageDownloadName('   ', 'data:image/png;base64,iVBORw0KGgo=', 0)).toBe('image-1.png');
  });
});

/**
 * Wave 9 item 4 — the Bot API 8.0 downloader is gated, refusals are real
 * refusals, and every unsupported/refused/thrown path opens the absolute URL
 * synchronously while reporting a visible-feedback outcome to the caller.
 */
describe('image download bridge gate (Wave 9 item 4)', () => {
  const IMAGE = 'https://cdn.example.com/product.png';
  const FILE = 'product-1.png';

  interface BridgeOptions {
    version?: boolean | 'throw';
    download?: (url: string, fileName: string, callback?: (accepted: boolean) => void) => void;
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
    window.history.replaceState({}, '', '/');
  });

  it('opens the link when the client predates Bot API 8.0', () => {
    const download = vi.fn();
    installWebApp({ version: false, download });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).not.toHaveBeenCalled();
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(IMAGE);
    expect(outcome).toBe('unsupported');
    expectReportedOnce(onOutcome, 'unsupported');
  });

  it('opens the link when the client exposes no downloadFile', () => {
    installWebApp({ version: true });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(IMAGE);
    expect(outcome).toBe('unsupported');
    expectReportedOnce(onOutcome, 'unsupported');
  });

  it('treats accepted === false as a refusal and falls back to an anchor click', () => {
    // QA M3 — the 8.0 refusal callback is asynchronous, so the tap's activation is
    // gone by then; `openLink` can be swallowed. The fallback is an <a download>
    // click, which needs no activation, and the outcome still reaches the caller.
    const download = vi.fn((_url: string, _fileName: string, callback?: (accepted: boolean) => void) => {
      callback?.(false);
    });
    installWebApp({ version: true, download });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.download);
    });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(IMAGE, FILE, expect.any(Function));
    expect(clicked).toEqual([FILE]);
    expect(outcome).toBe('refused');
    expectReportedOnce(onOutcome, 'refused');
  });

  it('accepts the bridge download without opening any link', () => {
    const download = vi.fn((_url: string, _fileName: string, callback?: (accepted: boolean) => void) => {
      callback?.(true);
    });
    installWebApp({ version: true, download });
    const onOutcome = vi.fn();

    const outcome = downloadImage(IMAGE, FILE, onOutcome);

    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(IMAGE, FILE, expect.any(Function));
    expect(openLinkMock).not.toHaveBeenCalled();
    expect(outcome).toBe('downloaded');
    expectReportedOnce(onOutcome, 'downloaded');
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
    expect(openLinkMock).toHaveBeenCalledWith(IMAGE);
    expect(outcome).toBe('unsupported');
  });

  it('opens the link when the version probe itself throws', () => {
    const download = vi.fn();
    installWebApp({ version: 'throw', download });

    const outcome = downloadImage(IMAGE, FILE);

    expect(download).not.toHaveBeenCalled();
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock).toHaveBeenCalledWith(IMAGE);
    expect(outcome).toBe('unsupported');
  });

  it('keeps the anchor download path outside Telegram and reports it', () => {
    let clicked = 0;
    const anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click() {
      clicked += 1;
      anchorClick.call(this);
    };

    window.Telegram = { WebApp: { openLink: openLinkMock } };
    const onOutcome = vi.fn();

    try {
      const outcome = downloadImage(IMAGE, FILE, onOutcome);
      expect(clicked).toBe(1);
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
