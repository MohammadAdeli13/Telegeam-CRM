import { downloadFileViaBridge } from './telegram';

/**
 * Saving a product image (Wave 8, item 1).
 *
 * The primary path is Telegram's own downloader (`WebApp.downloadFile`, Bot API
 * 8.0) — inside the Mini App it is the only path that reliably writes a file the
 * user can then open in their gallery. Everything else is a fallback that keeps
 * the control alive in an ordinary browser tab: a plain `<a download>` with the
 * same absolute URL, then `openLink` when even that throws.
 *
 * Both the URL and the file name are computed here so the three call sites (gallery
 * popup, lightbox) cannot drift: the URL is always absolute, and the name is always
 * derived from the product title plus the image position.
 */

/**
 * Schemes a download may target. `http`/`https` are the real product images,
 * `blob:` is a locally created object URL. `data:image/…` is allowed because a
 * shop image can be an inline data URI; every other scheme — `javascript:`,
 * `vbscript:`, `file:` and friends — is refused before the URL can reach an
 * anchor click or the WebView's link opener.
 */
const ALLOWED_IMAGE_SCHEMES = new Set(['http:', 'https:', 'blob:']);

/** True when the resolved URL may be handed to the downloader. */
export function isSafeImageUrl(src: string): boolean {
  if (src.startsWith('data:image/')) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return ALLOWED_IMAGE_SCHEMES.has(new URL(src, window.location.origin).protocol);
  } catch {
    return false;
  }
}

/**
 * `new URL(src, location.origin).href` — absolute even for a relative API path.
 * An unsafe scheme resolves to an empty string, so the caller never issues a
 * click for it.
 */
export function absoluteImageUrl(src: string): string {
  if (typeof window === 'undefined') {
    return src;
  }
  try {
    const resolved = new URL(src, window.location.origin);
    if (!isSafeImageUrl(resolved.href)) {
      return '';
    }
    return resolved.href;
  } catch {
    return '';
  }
}

/** Path separators and shell-hostile characters never reach a file name. */
const PATH_SEPARATOR = /[\\/:*?"<>|]/;

/**
 * File name for the download: product title (path separators and control
 * characters stripped) plus the 1-based image position, keeping the source
 * extension so the saved file opens in the user's gallery.
 */
export function imageDownloadName(title: string, src: string, index: number): string {
  const cleaned = Array.from(title)
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      const isControl = code < 32 || code === 127;
      return isControl || PATH_SEPARATOR.test(char) ? ' ' : char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
  // Path extension first; an inline `data:image/…` URI carries its type in the
  // media type instead, so the saved file still opens as the right format.
  const extension =
    /\.(png|jpe?g|webp|gif|avif|bmp)$/i.exec(absoluteImageUrl(src))?.[0] ??
    /^data:image\/(png|jpe?g|webp|gif|avif|bmp)[;,]/i.exec(src)?.[1]?.replace(/^jpeg$/i, '.jpg') ??
    null;
  const suffix = extension
    ? (extension.startsWith('.') ? extension : `.${extension}`).toLowerCase()
    : '.jpg';
  return `${cleaned || 'image'}-${index + 1}${suffix}`;
}

/** Bridge → anchor download → `openLink`. Never throws, never a dead control. */
export function downloadImage(src: string, fileName: string): void {
  const url = absoluteImageUrl(src);

  // An unsafe or unparsable URL never reaches a click sink (W8 security review).
  if (!url) {
    return;
  }

  if (downloadFileViaBridge(url, fileName)) {
    return;
  }

  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return;
  } catch {
    // Fall through to the WebView's own link opener below.
  }

  const openLink = typeof window === 'undefined' ? undefined : window.Telegram?.WebApp?.openLink;
  if (typeof openLink === 'function') {
    try {
      openLink(url);
    } catch {
      // The download genuinely cannot be issued on this client; stay silent
      // rather than surface a raw bridge error.
    }
  }
}
