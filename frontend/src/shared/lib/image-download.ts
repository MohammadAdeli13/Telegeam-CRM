import { downloadFileViaBridge, isInsideTelegram } from './telegram';

/**
 * Saving a product image (Wave 8 item 1, hardened in Wave 9 item 4).
 *
 * The primary path is Telegram's own downloader (`WebApp.downloadFile`, Bot API
 * 8.0) — inside the Mini App it is the only path that reliably writes a file the
 * user can then open in their gallery. It is gated on the Mini App context, the
 * method and the client version; a plain browser tab defines `downloadFile` too,
 * where the call is a silent no-op. A refusal callback (`accepted === false`) is
 * treated as a refusal, not a success.
 *
 * On ANY unsupported / refused / thrown path the WebView's `openLink` is called
 * synchronously in the same tick, so the control is never dead, and the outcome
 * is reported through `onOutcome` (and returned) so the caller can surface a
 * visible toast/banner instead of failing silently.
 *
 * Both the URL and the file name are computed here so the call sites cannot
 * drift: the URL is always absolute and carries `download=1` (the server answers
 * that with `Content-Disposition: attachment`, so the save happens instead of an
 * in-viewer open), and the name is derived from the product title plus the image
 * position.
 */

/**
 * Schemes a download may target. `http`/`https` are the real product images,
 * `blob:` is a locally created object URL. `data:image/…` is allowed because a
 * shop image can be an inline data URI; every other scheme — `javascript:`,
 * `vbscript:`, `file:` and friends — is refused before the URL can reach an
 * anchor click or the WebView's link opener.
 */
const ALLOWED_IMAGE_SCHEMES = new Set(['http:', 'https:', 'blob:']);

/**
 * What happened to one download; the caller renders refused/unsupported.
 *
 * `pending` means the Bot API call was issued and its verdict has not arrived yet
 * (the 8.0 callback is asynchronous) — it is never a success: `downloaded` is
 * reported only for an explicit `accepted === true`.
 */
export type DownloadOutcome =
  | 'downloaded'
  | 'browser'
  | 'refused'
  | 'unsupported'
  | 'blocked'
  | 'pending';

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
 * The URL the downloader and every fallback must receive (Wave 10 A-5).
 *
 * The server answers `?download=1` with `Content-Disposition: attachment` and a
 * real image `Content-Type`, so the client's downloader, the system downloader
 * and a plain `<a download>` all save a file instead of opening a viewer tab.
 * The flag is merged into the parsed URL — `searchParams.set()` replaces an
 * existing `download` value and never appends a second `?` — so a URL that
 * already carries `?v=2` keeps its query and gains exactly one `download=1`.
 *
 * `data:` and `blob:` URLs have no server behind them: appending a query to a
 * data URI corrupts the base64 payload and a query changes the identity of a
 * blob URL, so those pass through untouched. An unsafe scheme still resolves to
 * an empty string (via `absoluteImageUrl`) and is never returned.
 */
export function downloadImageUrl(src: string): string {
  const absolute = absoluteImageUrl(src);
  if (!absolute) {
    return '';
  }
  if (!/^https?:\/\//i.test(absolute)) {
    return absolute;
  }
  try {
    const parsed = new URL(absolute);
    parsed.searchParams.set('download', '1');
    return parsed.toString();
  } catch {
    return absolute;
  }
}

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

/**
 * Bridge (gated) → `openLink` fallback → `<a download>` for a plain browser.
 *
 * Every sink receives `downloadImageUrl(src)` — the `?download=1` URL — so the
 * server's `Content-Disposition: attachment` decides the save, whatever path the
 * device ends up taking.
 */
export function downloadImage(
  src: string,
  fileName: string,
  onOutcome?: (outcome: DownloadOutcome) => void,
): DownloadOutcome {
  const notify = (outcome: DownloadOutcome): DownloadOutcome => {
    try {
      onOutcome?.(outcome);
    } catch {
      // A broken feedback handler must never break the download.
    }
    return outcome;
  };

  // An unsafe or unparsable URL never reaches a click sink (W8 security review).
  const url = downloadImageUrl(src);
  if (!url) {
    return notify('blocked');
  }

  if (isInsideTelegram()) {
    let settled = false;
    // Not `downloaded`: the 8.0 verdict is asynchronous, so an unanswered call is
    // still in flight — `onOutcome` reports the real outcome when it lands.
    let outcome: DownloadOutcome = 'pending';
    const settle = (next: DownloadOutcome): DownloadOutcome => {
      if (settled) return outcome;
      settled = true;
      outcome = notify(next);
      return outcome;
    };
    const openLinkNow = (next: DownloadOutcome): DownloadOutcome => {
      try {
        // QA L6 — a merchant-controlled `data:image/svg+xml` must never be handed
        // to the in-client opener; only real http(s) links leave the WebView.
        if (/^https?:\/\//i.test(url)) {
          window.Telegram?.WebApp?.openLink?.(url);
        }
      } catch {
        // The bridge refused the opener too: the outcome still reaches the
        // caller, which renders the visible feedback.
      }
      return settle(next);
    };

    /**
     * QA M3 — Bot API 8.0 resolves the save dialog asynchronously, so by the time a
     * refusal arrives the tap's activation is gone and `openLink` may be swallowed.
     * An `<a download>` click does not need activation, so the refusal path uses it.
     */
    const anchorFallback = (next: DownloadOutcome): DownloadOutcome => {
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } catch {
        // The visible outcome below is the guarantee; the browser is best effort.
      }
      return settle(next);
    };

    const issued = downloadFileViaBridge(url, fileName, (accepted) => {
      if (accepted) {
        settle('downloaded');
        return;
      }
      anchorFallback('refused');
    });

    if (!issued) {
      return openLinkNow('unsupported');
    }
    // A verdict that arrived synchronously has already replaced this value; without
    // one the call is still pending and the callback reports the final outcome.
    return outcome;
  }

  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
    return notify('browser');
  } catch {
    try {
      window.Telegram?.WebApp?.openLink?.(url);
    } catch {
      // No opener available; the outcome is still reported.
    }
    return notify('unsupported');
  }
}
