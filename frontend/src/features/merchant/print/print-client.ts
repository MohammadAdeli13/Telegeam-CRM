import type { PrintPalette } from './print-document';

/**
 * Print colours, resolved for the standalone document.
 *
 * `tokens.css` declares the four `--print-*` rows (the only place a colour literal
 * may live); this module reads their computed values so the exported file and the
 * in-app preview paint the same ink-on-paper sheet. When the cascade has not
 * resolved them (a bare jsdom document, or a document that never loaded the
 * stylesheet) the CSS system colours `Canvas` / `CanvasText` / `GrayText` are the
 * fallback: they are semantic keywords, not literals, and with the `color-scheme:
 * light` the document declares they print black-on-white on any paper.
 */
export function resolvePrintPalette(doc: Document = document): PrintPalette {
  const styles = doc.defaultView?.getComputedStyle(doc.documentElement);
  const read = (name: string, fallback: string): string =>
    styles?.getPropertyValue(name).trim() || fallback;
  return {
    paper: read('--print-paper', 'Canvas'),
    ink: read('--print-ink', 'CanvasText'),
    muted: read('--print-muted', 'GrayText'),
    border: read('--print-border', 'GrayText'),
  };
}

/**
 * Prints exactly the generated document, never the app chrome.
 *
 * The document is written into an off-screen same-origin iframe and that frame's
 * own `print()` is called, so the print job only ever contains the invoice/label
 * markup — no header, no bottom nav, no dialog and no app stylesheet. A WebView
 * that refuses (an iOS WKWebView without iframe printing, a locked-down shell)
 * resolves `false` and the dialog surfaces `orders.print.printFailed` next to the
 * download button instead of a dead control.
 */
export function printHtmlDocument(html: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let frame: HTMLIFrameElement | null = null;
    let settled = false;
    const finish = (ok: boolean, keepFrame: boolean): void => {
      if (settled) return;
      settled = true;
      if (!keepFrame) frame?.remove();
      resolve(ok);
    };

    try {
      frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.style.cssText =
        'position:fixed;inset-block-start:0;inset-inline-start:0;width:0;height:0;border:0;visibility:hidden';
      frame.onload = () => {
        const target = frame?.contentWindow;
        if (!target || typeof target.print !== 'function') {
          finish(false, false);
          return;
        }
        try {
          target.focus();
          target.print();
          // Keep the frame alive until the (asynchronous) print job is done, then
          // drop it so a long Telegram session collects no orphan documents.
          target.addEventListener('afterprint', () => frame?.remove(), { once: true });
          window.setTimeout(() => frame?.remove(), 60_000);
          finish(true, true);
        } catch {
          finish(false, false);
        }
      };
      document.body.appendChild(frame);
      frame.srcdoc = html;
      // A WebView that swallows `srcdoc` never fires `onload`: fail visibly.
      window.setTimeout(() => finish(false, false), 5_000);
    } catch {
      finish(false, false);
    }
  });
}

/**
 * Saves the same standalone document as a file.
 *
 * Nothing here depends on a network URL, a popup or the Telegram bridge, which is
 * what makes it work inside the WebView: a `text/html` Blob, an `<a download>`
 * click, and the object URL revoked once the download has been handed to the
 * browser. Returns `false` so the caller can surface `orders.print.printFailed`
 * rather than leave a silent button.
 *
 * v0.3.5-a F1-6 made this the last-resort path only: the server now renders the
 * file and `saveRemotePrintFile` saves that URL, so no HTML has to round-trip
 * through a Blob. This stays for a browser that refuses a cross-origin download.
 */
export function downloadPrintFile(html: string, fileName: string): boolean {
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Revoking synchronously can cancel the download in an in-app WebView.
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    return true;
  } catch {
    return false;
  }
}

/** Body of `POST /api/v1/merchant/orders/print-document` (v0.3.5-a F1-6). */
export interface PrintDocumentRequest {
  readonly orderIds: readonly string[];
  readonly docType: 'invoice' | 'label' | 'both';
  readonly paperSize: 'a4' | 'thermal';
  readonly lang: 'fa' | 'en';
}

/** The file the server rendered: a signed URL plus the name to save it under. */
export interface PrintDocumentFile {
  readonly downloadUrl: string;
  readonly fileName: string;
}

/**
 * Reads the `print-document` response.
 *
 * The endpoint is authored by the backend lane in the same wave and is not in
 * `contracts/openapi.json` yet, so the response is validated here instead of being
 * trusted: a missing signed URL fails loudly (`null`) rather than producing a
 * download button that does nothing. Both casings are accepted so the dialog keeps
 * working whichever casing the DTO lands with.
 */
export function readPrintDocumentFile(payload: unknown): PrintDocumentFile | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const downloadUrl = record.downloadUrl ?? record.download_url;
  const rawName = record.fileName ?? record.file_name;
  if (typeof downloadUrl !== 'string' || downloadUrl.length === 0) {
    return null;
  }
  return {
    downloadUrl,
    fileName: typeof rawName === 'string' && rawName.length > 0 ? rawName : 'print-file',
  };
}

/**
 * Saves a server-provided file URL with a plain `<a download>`.
 *
 * This is the non-Telegram path (and the fallback when the Bot API 8.0 downloader
 * refuses). It is deliberately synchronous so it can run inside the tap that
 * started the flow; a refused click returns `false` and the dialog surfaces
 * `orders.print.downloadFile.openFallback` instead of a dead button.
 */
export function saveRemotePrintFile(url: string, fileName: string): boolean {
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener noreferrer';
    anchor.target = '_blank';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  }
}
