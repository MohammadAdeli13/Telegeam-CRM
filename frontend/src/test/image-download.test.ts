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
