/**
 * Telegram Mini App bridge — direct `window.Telegram.WebApp` access.
 *
 * The `@tma.js/sdk-react` dependency is gone: it dragged `@tma.js/sdk`,
 * `@tma.js/bridge`, `valibot` and `fp-ts` into the entry chunk for six small
 * capabilities. Each one below is a guarded read of the WebView global, and every
 * exported symbol of this module keeps its name and signature.
 */

interface TelegramHapticBridge {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

interface TelegramContact {
  phone_number?: string;
}

/**
 * W4-3 — `contactRequested` payload. Real clients answer `requestContact`
 * through this event, and the shape differs per client version: some send
 * `responseUnsafe`, others only the raw query string in `response`.
 */
export interface TelegramContactRequestedEvent {
  status?: 'sent' | 'cancelled';
  response?: string;
  responseUnsafe?: { contact?: TelegramContact };
}

type TelegramEventCallback = (payload?: unknown) => void;

interface TelegramBackButtonBridge {
  isVisible?: boolean;
  show?: () => void;
  hide?: () => void;
  onClick?: (handler: () => void) => void;
  offClick?: (handler: () => void) => void;
}

interface TelegramWebAppBridge {
  initData?: string;
  initDataUnsafe?: {
    start_param?: string;
    user?: {
      id?: number;
      language_code?: string;
      username?: string;
    };
  };
  themeParams?: {
    bg_color?: string;
  };
  colorScheme?: 'dark' | 'light';
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openTelegramLink?: (url: string) => void;
  openLink?: (url: string) => void;
  requestContact?: (callback: (shared: boolean, contact?: TelegramContact) => void) => void;
  shareMessage?: (id: string, callback?: (success: boolean) => void) => void;
  isVersionAtLeast?: (version: string) => boolean;
  HapticFeedback?: TelegramHapticBridge;
  BackButton?: TelegramBackButtonBridge;
  onEvent?: (eventType: string, callback: TelegramEventCallback) => void;
  offEvent?: (eventType: string, callback: TelegramEventCallback) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppBridge;
    };
  }
}

export interface TelegramEnvironment {
  inTelegram: boolean;
  initDataRaw: string | null;
  startParam: string | null;
  colorScheme: 'dark' | 'light' | null;
  userLanguageCode: string | null;
}

let initialized = false;

interface BackStackEntry {
  id: number;
  handler: () => void;
}

let nextBackId = 1;
const backStack: BackStackEntry[] = [];
let activeBackOff: (() => void) | null = null;

function getWebApp(): TelegramWebAppBridge | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.Telegram?.WebApp ?? null;
}

/**
 * Raw `initData` is the definitive inside-Telegram signal: Telegram injects it into
 * the WebView only after signature validation, and a browser tab never has it.
 * The value is returned verbatim (it is the auth payload); only the emptiness test
 * is trimmed.
 */
function readRawInitData(): string | null {
  const raw = getWebApp()?.initData;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

/** `tgWebAppStartParam` lives in the launch hash, never in `location.search`. */
function readHashStartParam(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash) {
    return null;
  }
  try {
    const value = new URLSearchParams(hash).get('tgWebAppStartParam');
    return value && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Ref-counted native BackButton: every `pushTelegramBackButton` caller registers one
 * handler, and only the top of the LIFO stack is wired to the bridge at a time.
 * Outside a Telegram WebView (no `initData`) this is a no-op.
 */
function refreshTelegramBackButton(): void {
  const bridge = getWebApp()?.BackButton;
  if (!bridge || !readRawInitData()) {
    activeBackOff = null;
    return;
  }

  try {
    if (activeBackOff) {
      activeBackOff();
      activeBackOff = null;
    }

    const top = backStack[backStack.length - 1];
    if (top) {
      bridge.show?.();
      bridge.onClick?.(top.handler);
      activeBackOff = () => {
        bridge.offClick?.(top.handler);
      };
    } else {
      bridge.hide?.();
    }
  } catch {
    activeBackOff = null;
  }
}

/**
 * Safely bootstraps the Telegram Mini App bridge when running inside Telegram WebView,
 * expands the viewport to full height, and degrades gracefully in standard browsers.
 */
export function initTelegramEnvironment(): TelegramEnvironment {
  let colorScheme: 'dark' | 'light' | null = null;
  let userLanguageCode: string | null = null;

  const webApp = getWebApp();

  if (webApp && !initialized) {
    initialized = true;
    try {
      webApp.ready?.();
    } catch {
      // Non-fatal: continue with best-effort fallback.
    }
    try {
      webApp.expand?.();
    } catch {
      // Non-fatal outside full Telegram bridge.
    }
    // D-C5-10 palette sovereignty: the bridge's `themeParams` is read for the
    // initial scheme only. Its variables are never written onto the root — that
    // used to let the client repaint the shell and defeat the manual theme
    // toggle. The tokens own the palette now.
  }

  const initDataRaw = readRawInitData();
  const inTelegram = initDataRaw !== null;

  const bgColor = webApp?.themeParams?.bg_color;
  if (typeof bgColor === 'string' && bgColor.trim().length > 0) {
    colorScheme = isDarkHex(bgColor.trim()) ? 'dark' : 'light';
  }

  const startParam = readStartParam();

  if (!colorScheme) {
    const scheme = webApp?.colorScheme;
    if (scheme === 'dark' || scheme === 'light') {
      colorScheme = scheme;
    }
  }

  const lang = webApp?.initDataUnsafe?.user?.language_code;
  if (typeof lang === 'string' && lang.trim().length > 0) {
    userLanguageCode = lang.trim();
  }

  return { inTelegram, initDataRaw, startParam, colorScheme, userLanguageCode };
}

export type StartParamTarget =
  | { kind: 'merchant' }
  | { kind: 'storefront'; slug: string }
  | { kind: 'product'; slug: string; productToken: string };

/**
 * ADR-0003 §3.2: `shop_` prefix is case-insensitive, slug is lower-cased, the
 * product token is case-sensitive and exactly 22 base64url characters. The slug
 * group is the only legality bound (3..40); the payload budget is Telegram's
 * 512-character `startapp` limit (ADR-0003 §8), which no legal slug can exhaust,
 * so a product link is never flattened to the storefront.
 */
const START_PARAM_PATTERN = /^shop_([a-z0-9-]{3,40})(?:__p_([A-Za-z0-9_-]{22}))?$/i;

export function isInsideTelegram(): boolean {
  return readRawInitData() !== null;
}

/**
 * Reads the launch `start_param` with the frozen precedence (ADR-0003 §3.2):
 * `initDataUnsafe.start_param` → `tgWebAppStartParam` in the launch hash →
 * `?startapp=` in the query string → `null`.
 */
export function readStartParam(): string | null {
  const unsafeParam = getWebApp()?.initDataUnsafe?.start_param;
  if (typeof unsafeParam === 'string' && unsafeParam.trim().length > 0) {
    return unsafeParam.trim();
  }

  const hashParam = readHashStartParam();
  if (hashParam) {
    return hashParam;
  }

  if (typeof window !== 'undefined') {
    const urlParam = new URLSearchParams(window.location.search).get('startapp');
    if (urlParam && urlParam.trim().length > 0) {
      return urlParam.trim();
    }
  }

  return null;
}

export function parseStartParam(raw: string | null): StartParamTarget {
  const normalized = raw?.trim() ?? '';
  if (!normalized) {
    return { kind: 'merchant' };
  }

  const match = START_PARAM_PATTERN.exec(normalized);
  if (!match) {
    return { kind: 'merchant' };
  }

  const slug = (match[1] ?? '').toLowerCase();
  if (!slug) {
    return { kind: 'merchant' };
  }

  const productToken = match[2];
  if (!productToken) {
    return { kind: 'storefront', slug };
  }

  // No payload-length flattening: the slug is already bounded by the pattern and the 512-character
  // startapp budget fits every legal slug (ADR-0003 §8, amendment A1).
  return { kind: 'product', slug, productToken };
}

/**
 * @deprecated Use `parseStartParam` — kept as a thin wrapper for existing call sites.
 */
export function extractShopSlugFromStartParam(startParam: string | null): string | null {
  const target = parseStartParam(startParam);
  return target.kind === 'merchant' ? null : target.slug;
}

/**
 * Pushes a Telegram native BackButton handler onto the LIFO stack.
 * Modals push above route handlers so pressing Back closes the modal first.
 */
export function pushTelegramBackButton(onBack: () => void): () => void {
  const id = nextBackId++;
  backStack.push({ id, handler: onBack });
  refreshTelegramBackButton();

  return () => {
    const index = backStack.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      backStack.splice(index, 1);
      refreshTelegramBackButton();
    }
  };
}

export function syncTelegramBackButton(visible: boolean, onBack: () => void): () => void {
  if (!visible) {
    refreshTelegramBackButton();
    return () => undefined;
  }
  return pushTelegramBackButton(onBack);
}

/**
 * D-C5-10 / ADR-0004 §3.1.3 — syncs the native WebView chrome to the tokens the
 * shell actually paints: the top app bar is `bg-card`, the page canvas is
 * `--background`. The bridge accepts a hex colour only, hence the read; these
 * are the DESIGN_SPEC §2 literals, used solely when `getComputedStyle` cannot
 * resolve the custom property (first paint before the stylesheet applies, or
 * jsdom). Both calls are optional and guarded — outside a Telegram WebView the
 * function is a no-op.
 */
const CHROME_FALLBACKS: Record<'dark' | 'light', { header: string; background: string }> = {
  dark: { header: '#1A1A1E', background: '#111113' }, /* design-tokens-allow: setHeaderColor()/setBackgroundColor() take a hex string, not a CSS var — pre-paint fallback only */
  light: { header: '#FFFFFF', background: '#F6F6F7' }, /* design-tokens-allow: setHeaderColor()/setBackgroundColor() take a hex string, not a CSS var — pre-paint fallback only */
};

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The bridge wants a six-digit hex. The minified stylesheet emits the short
 * three-digit form for white (both `--card` and `--card-foreground` in light
 * mode), so a strict six-digit test would silently fall back instead of syncing
 * the token. Expand the short form; an eight-digit alpha form is not a bridge
 * colour and falls back.
 */
function toBridgeHex(value: string): string | null {
  if (!HEX_COLOR.test(value)) {
    return null;
  }
  if (value.length === 4) {
    return `#${[...value.slice(1)].map((char) => char + char).join('')}`;
  }
  return value.length === 5 || value.length === 9 ? null : value;
}

export function syncTelegramChromeColors(theme: 'dark' | 'light'): void {
  if (typeof window === 'undefined') {
    return;
  }
  const fallbacks = CHROME_FALLBACKS[theme];
  const read = (name: string, fallback: string): string => {
    try {
      const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return toBridgeHex(value) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const headerHex = read('--card', fallbacks.header);
  const bgHex = read('--background', fallbacks.background);
  try {
    window.Telegram?.WebApp?.setHeaderColor?.(headerHex);
    window.Telegram?.WebApp?.setBackgroundColor?.(bgHex);
  } catch {
    // Non-fatal outside Telegram WebView.
  }
}

export function subscribeTelegramThemeChange(
  onChange: (scheme: 'dark' | 'light') => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const webApp = window.Telegram?.WebApp;
  if (!webApp?.onEvent || !webApp.offEvent) {
    return () => undefined;
  }
  const listener = () => {
    const scheme = window.Telegram?.WebApp?.colorScheme;
    if (scheme === 'dark' || scheme === 'light') {
      onChange(scheme);
    }
  };
  try {
    webApp.onEvent('themeChanged', listener);
    return () => {
      try {
        webApp.offEvent?.('themeChanged', listener);
      } catch {
        // Ignore.
      }
    };
  } catch {
    return () => undefined;
  }
}

export function triggerHaptic(
  type: 'light' | 'medium' | 'success' | 'warning' | 'error' | 'selection',
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const haptic = window.Telegram?.WebApp?.HapticFeedback;
  if (!haptic) {
    return;
  }
  try {
    if (type === 'selection') {
      haptic.selectionChanged?.();
    } else if (type === 'light' || type === 'medium') {
      haptic.impactOccurred?.(type);
    } else {
      haptic.notificationOccurred?.(type);
    }
  } catch {
    // Ignore on desktop / unsupported Telegram clients.
  }
}

export function openTelegramUrl(url: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (url.startsWith('https://t.me/') && window.Telegram?.WebApp?.openTelegramLink) {
      window.Telegram.WebApp.openTelegramLink(url);
      return;
    }
    if (url.startsWith('tg://')) {
      window.location.href = url;
      return;
    }
  } catch {
    // Fallback below.
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Opens a Telegram link through the native WebView bridge when available. */
export function openTelegramLink(url: string): void {
  openTelegramUrl(url);
}

/**
 * Shares an API-provided Mini App URL (never a client-composed t.me link) through
 * Telegram's share sheet. `url` must come from a DTO field such as `miniAppUrl`
 * or `miniAppProductUrl`.
 */
export function shareProduct(url: string, text: string): void {
  if (!url) {
    return;
  }
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  openTelegramLink(shareUrl);
}

/**
 * D-W2-4: `shareMessage` exists in a plain browser too (the script defines it),
 * where the call is a silent no-op. Require the Mini App context, the method and
 * Bot API 8.0 in that order so the prepared-share path is only taken when the
 * client can actually open its native share sheet.
 */
export function canShareMessage(): boolean {
  if (!isInsideTelegram()) {
    return false;
  }
  const webApp = getWebApp();
  return (
    typeof webApp?.shareMessage === 'function' &&
    webApp.isVersionAtLeast?.('8.0') === true
  );
}

/**
 * Hands a single-use prepared message id to the client's share sheet. The
 * callback is optional and guarded: a thrown bridge call or a dismissed sheet
 * must never bubble into React, because the caller falls back silently.
 *
 * Returns whether the bridge call was actually issued, so a synchronous caller
 * can open the legacy `t.me/share/url` sheet in the same user gesture instead of
 * leaving the tap dead when the bridge is missing or throws.
 */
export function sharePreparedMessage(id: string, onDone?: () => void): boolean {
  if (!id) {
    return false;
  }
  const shareMessage = getWebApp()?.shareMessage;
  if (typeof shareMessage !== 'function') {
    return false;
  }
  try {
    shareMessage(id, () => {
      onDone?.();
    });
    return true;
  } catch {
    // Non-fatal: the caller owns the legacy fallback.
    return false;
  }
}

/** True only inside Telegram with a client that exposes the contact-request API. */
export function canRequestContact(): boolean {
  if (!isInsideTelegram()) {
    return false;
  }
  return typeof window !== 'undefined' && typeof window.Telegram?.WebApp?.requestContact === 'function';
}

/**
 * Asks the Telegram client for the user's phone number (Bot API `requestContact`).
 *
 * W4-3 — real clients deliver the number through the `contactRequested` event,
 * not (only) through the callback, so one promise settles from whichever path
 * arrives first: the callback's `contact.phone_number`, the event's
 * `responseUnsafe.contact.phone_number`, or the event's raw query string
 * (`contact={"phone_number":"+98…"}`). A cancelled request, a missing number or
 * the 60 s budget resolves `null` — it never throws.
 */
export function requestContact(): Promise<string | null> {
  if (!canRequestContact() || typeof window === 'undefined') {
    return Promise.resolve(null);
  }

  const webApp = window.Telegram?.WebApp;
  const requester = webApp?.requestContact;
  if (!requester) {
    return Promise.resolve(null);
  }

  return new Promise<string | null>((resolve) => {
    // One mutable holder keeps the settle latch and the 60 s budget together.
    const state: { settled: boolean; timer: number | undefined } = {
      settled: false,
      timer: undefined,
    };

    const finish = (raw: string | null) => {
      if (state.settled) {
        return;
      }
      state.settled = true;
      if (state.timer !== undefined) {
        window.clearTimeout(state.timer);
      }
      if (webApp?.offEvent) {
        try {
          webApp.offEvent('contactRequested', onEvent);
        } catch {
          // The listener is gone with the promise either way.
        }
      }
      resolve(raw ? normalizeSharedPhone(raw) : null);
    };

    const onEvent: TelegramEventCallback = (payload) => {
      const event = (payload ?? {}) as TelegramContactRequestedEvent;
      if (event.status === 'cancelled') {
        finish(null);
        return;
      }
      const phone = readEventPhone(event);
      if (phone) {
        finish(phone);
      }
    };

    state.timer = window.setTimeout(() => finish(null), 60_000);

    try {
      webApp?.onEvent?.('contactRequested', onEvent);
    } catch {
      // Older clients expose no event; the callback path still applies.
    }

    try {
      requester((shared, contact) => {
        const phone = contact?.phone_number;
        if (shared && typeof phone === 'string' && phone.trim()) {
          finish(phone.trim());
          return;
        }
        // A declined request must settle now, not after the 60 s budget: the
        // caller shows its «no number» hint the moment the user says no.
        finish(null);
      });
    } catch {
      // A bridge that throws cannot deliver either path.
      finish(null);
    }
  });
}

/**
 * `responseUnsafe` first, then the event's `response` string. That string is a
 * query string on most clients (`contact=%7B…%7D`), but some versions hand over
 * raw JSON or a form value whose `=` sits inside the JSON — all three shapes
 * resolve here instead of falling through to the 60 s budget.
 */
function readEventPhone(event: TelegramContactRequestedEvent): string | null {
  const unsafe = event.responseUnsafe?.contact?.phone_number;
  if (typeof unsafe === 'string' && unsafe.trim()) {
    return unsafe.trim();
  }

  const raw = typeof event.response === 'string' ? event.response : '';
  if (!raw) {
    return null;
  }

  const candidates: Array<string | null> = [new URLSearchParams(raw).get('contact')];
  const embedded = /contact=(.+)$/.exec(raw);
  candidates.push(embedded?.[1] ? decodeURIComponent(embedded[1]) : null);
  candidates.push(raw);

  for (const candidate of candidates) {
    if (!candidate || candidate.trim()[0] !== '{') {
      continue;
    }
    try {
      const parsed = JSON.parse(candidate) as { phone_number?: unknown };
      if (typeof parsed.phone_number === 'string' && parsed.phone_number.trim()) {
        return parsed.phone_number.trim();
      }
    } catch {
      // Try the next shape.
    }
  }

  return null;
}

const NON_LATIN_DIGITS = /[\u06F0-\u06F9\u0660-\u0669]/g;

/**
 * Persian/Arabic-Indic digits → Latin, kept local on purpose: importing
 * `format.ts` here would drag that module's money/date `Intl` helpers into the
 * entry chunk (measured: +1,900 B gzip) for one phone field.
 */
function toPhoneDigits(raw: string): string {
  return raw.replace(NON_LATIN_DIGITS, (digit) => String(digit.charCodeAt(0) & 0x0f));
}

/**
 * Normalizes the number the client hands back to the `+98…` shape the checkout
 * feeds into `normalizePhoneToE164`: spaces/dashes/parens and Persian digits are
 * collapsed, and `0098…` / `98…` / `09…` / `9…` all become `+98…`. Anything else
 * is returned trimmed, and an empty value is `null`.
 */
export function normalizeSharedPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const compact = toPhoneDigits(trimmed).replace(/[\s\-().]/g, '');
  // Iranian mobile E.164 is +98 followed by exactly ten digits; a longer tail is
  // not a phone number and must not be reshaped into a 13-digit one.
  if (/^0098\d{10}$/.test(compact)) {
    return `+98${compact.slice(4)}`;
  }
  if (/^\+98\d{10}$/.test(compact)) {
    return `+98${compact.slice(3)}`;
  }
  if (/^98\d{10}$/.test(compact)) {
    return `+98${compact.slice(2)}`;
  }
  if (/^09\d{9}$/.test(compact)) {
    return `+98${compact.slice(1)}`;
  }
  if (/^9\d{9}$/.test(compact)) {
    return `+98${compact}`;
  }
  return trimmed;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to execCommand below for restricted WebViews.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function isDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) {
    return true;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}
