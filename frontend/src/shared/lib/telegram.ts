/**
 * Telegram Mini App bridge — direct `window.Telegram.WebApp` access.
 *
 * The `@tma.js/sdk-react` dependency is gone: it dragged `@tma.js/sdk`,
 * `@tma.js/bridge`, `valibot` and `fp-ts` into the entry chunk for six small
 * capabilities. Each one below is a guarded read of the WebView global, and every
 * exported symbol of this module keeps its name and signature.
 */
import type { ThemeMode } from './theme-mode';

interface TelegramHapticBridge {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

interface TelegramContact {
  phone_number?: string;
}

/**
 * W5-3 — the payload `requestContact` hands to its callback and to the
 * `contactRequested` event. The second argument is the *web-view event*, not a
 * contact: `responseUnsafe.contact` carries the number on recent clients, some
 * builds put a plain `phone_number` on the same object, and `response` is either
 * the web-app query string (`contact=%7B…%7D`) or that JSON, sometimes still
 * wrapped in double quotes (the script's macOS workaround).
 */
export interface TelegramContactRequestedEvent {
  phone_number?: string;
  status?: 'sent' | 'cancelled';
  response?: string;
  responseUnsafe?: { contact?: TelegramContact };
}

/** `custom_method_invoked` envelope the WebView answers `getRequestedContact` with. */
interface TelegramCustomMethodPayload {
  req_id?: string;
  result?: unknown;
  error?: unknown;
}

type TelegramEventCallback = (payload?: unknown) => void;

/**
 * Bot API 8.0 `WebApp.downloadFile` params. The real client takes ONE object —
 * `downloadFile({ url, file_name }, callback)` — never positional arguments, so
 * the declaration and the call site must both use this shape.
 */
interface TelegramDownloadFileParams {
  url: string;
  file_name: string;
}

/**
 * W5-3 — the raw WebView bridge (`window.Telegram.WebView`) that sits next to
 * `WebApp`. Stage 2 of `requestContact` posts a custom method through it; the
 * script's own handler silently ignores unknown `req_id`s, so this is safe.
 * `postEvent(eventType, callback, eventData)` is the script's real signature
 * (line 128 of telegram-web-app.js): the payload is the third argument.
 * WebView listeners are called as `(eventType, eventData)`.
 */
type TelegramWebViewEventCallback = (eventType: string, eventData?: unknown) => void;

interface TelegramWebViewBridge {
  postEvent?: (
    eventType: string,
    callback?: (() => void) | false,
    eventData?: unknown,
  ) => void;
  onEvent?: (eventType: string, callback: TelegramWebViewEventCallback) => void;
  offEvent?: (eventType: string, callback: TelegramWebViewEventCallback) => void;
}

interface TelegramBackButtonBridge {
  isVisible?: boolean;
  show?: () => void;
  hide?: () => void;
  onClick?: (handler: () => void) => void;
  offClick?: (handler: () => void) => void;
}

export interface TelegramInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

interface TelegramWebAppBridge {
  isFullscreen?: boolean;
  isExpanded?: boolean;
  safeAreaInset?: TelegramInsets;
  contentSafeAreaInset?: TelegramInsets;
  initData?: string;
  initDataUnsafe?: {
    start_param?: string;
    user?: {
      id?: number;
      language_code?: string;
      username?: string;
    };
  };
  themeParams?: Record<string, string | undefined>;
  colorScheme?: 'dark' | 'light';
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openTelegramLink?: (url: string) => void;
  openLink?: (url: string) => void;
  /**
   * Bot API 8.0 — saves a remote file through the client's own downloader.
   *
   * The single argument is the documented params object (`{ url, file_name }`);
   * the callback receives whether the client accepted the URL, and a refusal
   * (`accepted === false`) is the caller's cue to fall back synchronously.
   */
  downloadFile?: (
    params: TelegramDownloadFileParams,
    callback?: (accepted: boolean) => void,
  ) => void;
  requestContact?: (
    callback: (shared: boolean, payload?: TelegramContactRequestedEvent) => void,
  ) => void;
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
      WebView?: TelegramWebViewBridge;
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
const SAFE_AREA_EVENTS = ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged', 'viewportChanged'] as const;
const safeAreaEvents = new Set<string>();

function normalizeInset(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function applySafeAreaInsets(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const webApp = getWebApp();
  const publish = (insets: TelegramInsets | undefined, prefix: string) => {
    for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
      const property = `${prefix}${edge}`;
      const value = webApp?.isFullscreen === true ? normalizeInset(insets?.[edge]) : null;
      if (value === null) {
        if (root.style.getPropertyValue(property)) root.style.removeProperty(property);
      } else if (root.style.getPropertyValue(property) !== `${value}px`) {
        root.style.setProperty(property, `${value}px`);
      }
    }
  };
  publish(webApp?.safeAreaInset, '--tg-safe-');
  publish(webApp?.contentSafeAreaInset, '--tg-content-safe-');
}

function registerSafeAreaListeners(): void {
  const webApp = getWebApp();
  if (!webApp?.onEvent) return;
  const handler = () => syncTelegramSafeArea();
  for (const event of SAFE_AREA_EVENTS) {
    if (safeAreaEvents.has(event)) continue;
    try {
      webApp.onEvent(event, handler);
      safeAreaEvents.add(event);
    } catch {
      // Retry this event on the next init invocation.
    }
  }
}

export function syncTelegramSafeArea(): void {
  if (!readRawInitData()) return;
  applySafeAreaInsets();
  registerSafeAreaListeners();
}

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
    // Guarded inheritance (Wave 9 §1.1): the bridge's `themeParams` is read by
    // `telegram-theme-engine`, which derives and guards every colour. Nothing
    // binds the client's variables straight onto the root, and the static
    // `tokens.css` palette remains the neutral fallback.
  }

  const initDataRaw = readRawInitData();
  const inTelegram = initDataRaw !== null;
  syncTelegramSafeArea();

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
  | { kind: 'product'; slug: string; productToken: string }
  | { kind: 'invitation'; token: string };

/**
 * ADR-0003 §3.2: `shop_` prefix is case-insensitive, slug is lower-cased, the
 * product token is case-sensitive and exactly 22 base64url characters. The slug
 * group is the only legality bound (3..40); the payload budget is Telegram's
 * 512-character `startapp` limit (ADR-0003 §8), which no legal slug can exhaust,
 * so a product link is never flattened to the storefront.
 */
const START_PARAM_PATTERN = /^shop_([a-z0-9-]{3,40})(?:__p_([A-Za-z0-9_-]{22}))?$/i;

/**
 * v0.8.0 §5.3 — a staff invitation payload is `inv_` + the 43-character
 * base64url token (32 random bytes, unpadded). Length is part of the grammar:
 * the anchor plus the exact quantifier make `inv_abc` or a 44-character token an
 * unrecognised start param that falls through to `{ kind: 'merchant' }`, instead
 * of an invitation the API would have to reject. The prefix is case-sensitive on
 * purpose — unlike `shop_`, nothing in the backend upper-cases it, and a
 * case-insensitive match would silently accept a payload that is not a token.
 */
const INVITATION_START_PARAM_PATTERN = /^inv_([A-Za-z0-9_-]{43})$/;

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

  // v0.8.0 §5.3 — the invitation branch is evaluated BEFORE the shop pattern and
  // before the terminal `{ kind: 'merchant' }` return, because that return is a
  // catch-all that would silently absorb an unrecognised payload: an invitation
  // checked after it could never be reached.
  const invitationMatch = INVITATION_START_PARAM_PATTERN.exec(normalized);
  if (invitationMatch) {
    const token = invitationMatch[1] ?? '';
    if (token) {
      return { kind: 'invitation', token };
    }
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
  // v0.8.0 §5.3 — an invitation payload names no shop, so it yields no slug here;
  // the invitee plane reads the token from the route param, never from this helper.
  return 'slug' in target ? target.slug : null;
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
 * ADR-0020 §2.1.4 — syncs the native WebView chrome to the tokens the shell
 * actually paints. The provider applies the resolved theme first, so this reads
 * the resolved inline custom property; the static map below is only the pre-paint
 * fallback for when stylesheets/inline styles cannot resolve yet (first paint, or
 * jsdom). The bridge accepts a hex colour only, hence the read. Both calls are
 * optional and guarded — outside a Telegram WebView this is a no-op.
 *
 * The header is the **accent fill** (`--primary`) together with the
 * `--primary-foreground` label the engine measures against it — the one pair in
 * the palette that is guaranteed ≥ 4.5:1 in both shipped modes (measured label
 * ratios: light 10.39:1, dark 5.25:1; the bar also clears the 1.4.11
 * non-text floor against its canvas in both). It is never `--card`: a
 * `--card` header is white in light mode, and Telegram derives the Back/menu
 * glyph colour from the header it paints, so a pure-white header over a white app
 * bar is a white-on-white trap (a client still holding its dark scheme can leave
 * light glyphs on it). The accent fill is never white and always carries a
 * measured label pair, so the glyph polarity is deterministic and the header can
 * never be indistinguishable from the canvas. `setBackgroundColor` keeps the page
 * canvas.
 */
const CHROME_FALLBACKS: Record<ThemeMode, { header: string; background: string }> = {
  dark: { header: '#19768A', background: '#0D1014' }, /* design-tokens-allow: setHeaderColor()/setBackgroundColor() take a hex string, not a CSS var — pre-paint fallback only */
  light: { header: '#124559', background: '#F4F7F5' }, /* design-tokens-allow: setHeaderColor()/setBackgroundColor() take a hex string, not a CSS var — pre-paint fallback only */
};

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The bridge wants a six-digit hex. The minified stylesheet can emit the short
 * three-digit form (e.g. white), so a strict six-digit test would silently fall
 * back instead of syncing the token. Expand the short form; an eight-digit alpha
 * form is not a bridge colour and falls back.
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

export function syncTelegramChromeColors(theme: ThemeMode): void {
  if (typeof window === 'undefined') {
    return;
  }
  const fallbacks = CHROME_FALLBACKS[theme] ?? CHROME_FALLBACKS.dark;
  const read = (name: string, fallback: string): string => {
    try {
      const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return toBridgeHex(value) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const headerHex = read('--primary', fallbacks.header);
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
 * Saves a remote file through Telegram's own downloader (Bot API 8.0).
 *
 * Guarded in the Mini App context, on the method and on the client version — a
 * plain browser tab defines `downloadFile` too, where the call is a silent
 * no-op. The call uses the documented object form
 * (`downloadFile({ url, file_name }, callback)`): the real client ignores
 * positional arguments, so the old three-positional call could never save
 * anything. The optional `onResult` receives the client's verdict so the caller
 * can fall back and surface feedback when the URL is refused. Returns whether the
 * bridge call was issued at all; a `false` return means the caller must take the
 * fallback path synchronously, inside the same user gesture.
 */
export function downloadFileViaBridge(
  url: string,
  fileName: string,
  onResult?: (accepted: boolean) => void,
): boolean {
  if (!isInsideTelegram()) {
    return false;
  }
  const webApp = getWebApp();
  const downloadFile = webApp?.downloadFile;
  if (typeof downloadFile !== 'function') {
    return false;
  }
  let versionOk = false;
  try {
    versionOk = webApp?.isVersionAtLeast?.('8.0') === true;
  } catch {
    versionOk = false;
  }
  if (!versionOk) {
    return false;
  }
  try {
    downloadFile({ url, file_name: fileName }, (accepted) => {
      // Only a literal `true` is a success. A missing/`undefined` verdict is not an
      // acceptance — never synthesise one.
      onResult?.(accepted === true);
    });
    return true;
  } catch {
    return false;
  }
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

/** Stage-2 retry cadence; the whole request (stage 1 + stage 2) is budgeted below. */
const CONTACT_RETRY_MS = 250;
const CONTACT_BUDGET_MS = 8_000;

let requestSeq = 0;

/** A fresh id per attempt: the WebView echoes it and any other id is ignored. */
function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  requestSeq += 1;
  return `rc-${Date.now().toString(36)}-${requestSeq}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Asks the Telegram client for the user's phone number (Bot API `requestContact`).
 *
 * W5-3 — the callback reports `shared: boolean` only; the number arrives through
 * a two-stage protocol. Stage 1 reads every payload shape at once (`responseUnsafe
 * .contact.phone_number`, a bare `phone_number` from older clients, and the
 * `response` query string / raw JSON / quoted JSON). Stage 2 runs only when the
 * share was accepted but the payload is empty: it posts the `getRequestedContact`
 * custom method on the raw WebView bridge and retries it, because the client's own
 * internal 3 s budget expires long before a slow Android round-trip completes.
 * The `contactRequested` event stays a third source. Every path settles exactly
 * once inside the 8 s budget, releases both listeners, and never throws.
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

  const webView = window.Telegram?.WebView;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let budgetTimer: number | undefined;
    let retryTimer: number | undefined;
    // One id per POST, all of them live: the retry fires every 250 ms while the native
    // round-trip can take seconds, so the answer to an *earlier* post must still settle
    // the promise (a single mutable id dropped exactly those answers — the field symptom).
    const pendingReqIds = new Set<string>();

    function clearTimers(): void {
      if (budgetTimer !== undefined) {
        window.clearTimeout(budgetTimer);
        budgetTimer = undefined;
      }
      if (retryTimer !== undefined) {
        window.clearInterval(retryTimer);
        retryTimer = undefined;
      }
    }

    function finish(raw: string | null): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      pendingReqIds.clear();
      try {
        webView?.offEvent?.('custom_method_invoked', onCustomMethod);
      } catch {
        // The listener dies with the promise either way.
      }
      try {
        webApp?.offEvent?.('contactRequested', onEvent);
      } catch {
        // Same here.
      }
      resolve(raw ? normalizeSharedPhone(raw) : null);
    }

    function onEvent(payload?: unknown): void {
      const event = (payload ?? {}) as TelegramContactRequestedEvent;
      if (event.status === 'cancelled') {
        finish(null);
        return;
      }
      const phone = readContactPhone(event);
      if (phone) {
        finish(phone);
      }
    }

    function onCustomMethod(_eventType: string, eventData?: unknown): void {
      if (settled) {
        return;
      }
      const envelope = (eventData ?? {}) as TelegramCustomMethodPayload;
      if (!envelope.req_id || !pendingReqIds.has(envelope.req_id)) {
        return;
      }
      if (envelope.error) {
        finish(null);
        return;
      }
      const phone = readCustomMethodPhone(envelope.result);
      if (phone) {
        finish(phone);
      }
    }

    function postCustomMethod(): void {
      if (settled || !webView?.postEvent) {
        return;
      }
      try {
        const reqId = createRequestId();
        pendingReqIds.add(reqId);
        webView.postEvent('web_app_invoke_custom_method', false, {
          req_id: reqId,
          method: 'getRequestedContact',
          params: {},
        });
      } catch {
        finish(null);
      }
    }

    function startCustomMethod(): void {
      if (settled || !webView?.postEvent) {
        return;
      }
      postCustomMethod();
      retryTimer = window.setInterval(postCustomMethod, CONTACT_RETRY_MS);
    }

    budgetTimer = window.setTimeout(() => finish(null), CONTACT_BUDGET_MS);

    try {
      webApp?.onEvent?.('contactRequested', onEvent);
    } catch {
      // Older clients expose no event; the callback path still applies.
    }
    try {
      // Registered before the first postEvent so a fast answer is never missed.
      webView?.onEvent?.('custom_method_invoked', onCustomMethod);
    } catch {
      // No raw bridge: stage 1 and the event remain.
    }

    try {
      requester((shared, payload) => {
        if (!shared) {
          // A decline settles now, and never posts the custom method.
          finish(null);
          return;
        }
        const phone = readContactPhone(payload);
        if (phone) {
          finish(phone);
          return;
        }
        // Accepted, but the number is still travelling: ask the WebView's cache.
        startCustomMethod();
      });
    } catch {
      // A bridge that throws cannot deliver any path.
      finish(null);
    }
  });
}

/**
 * W5-3 — the script's macOS workaround hands the value over with the surrounding
 * double quotes still on it, so decode that first; everything else is trimmed.
 */
function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 1 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(trimmed);
      if (typeof decoded === 'string') {
        return decoded.trim();
      }
    } catch {
      // Not a JSON string literal: drop the quotes by hand below.
    }
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** `{"phone_number":"…"}` — the `contact` member of a web-app response. */
function parsePhoneJson(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as {
      phone_number?: unknown;
      contact?: { phone_number?: unknown };
    };
    const value = parsed.phone_number ?? parsed.contact?.phone_number;
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  } catch {
    // Not JSON: no phone here.
  }
  return null;
}

/**
 * Reads a phone out of the `response` / `result` string: a web-app query string
 * (`contact=%7B…%7D&auth_date=…&hash=…`), the same member left unencoded, a bare
 * JSON object, or any of those with the quotes still around them.
 */
function readResponsePhone(response: unknown): string | null {
  if (typeof response !== 'string') {
    return null;
  }
  const raw = unquote(response);
  if (!raw) {
    return null;
  }

  const candidates: string[] = [];
  const embedded = /contact=(.+)$/.exec(raw);
  if (embedded?.[1]) {
    candidates.push(embedded[1]);
    try {
      candidates.push(decodeURIComponent(embedded[1]));
    } catch {
      // A stray `%` is not a reason to lose the raw candidate.
    }
  }
  const fromQuery = new URLSearchParams(raw).get('contact');
  if (fromQuery) {
    candidates.push(fromQuery);
  }
  candidates.push(raw);

  for (const candidate of candidates) {
    const text = unquote(candidate);
    if (!text.startsWith('{')) {
      continue;
    }
    const phone = parsePhoneJson(text);
    if (phone) {
      return phone;
    }
  }

  return null;
}

/** Stage 1 — every shape the callback / `contactRequested` payload can carry. */
function readContactPhone(source: unknown): string | null {
  if (!source || typeof source !== 'object') {
    return null;
  }
  const payload = source as TelegramContactRequestedEvent;
  const direct = payload.phone_number ?? payload.responseUnsafe?.contact?.phone_number;
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  return readResponsePhone(payload.response);
}

/** Stage 2 — `payload.result` is a string normally, but accept a parsed object. */
function readCustomMethodPhone(result: unknown): string | null {
  if (typeof result === 'string') {
    return readResponsePhone(result);
  }
  return readContactPhone(result);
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
