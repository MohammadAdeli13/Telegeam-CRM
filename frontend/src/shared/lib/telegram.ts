import {
  backButton,
  init,
  isTMA,
  miniApp,
  retrieveLaunchParams,
  retrieveRawInitData,
  themeParams,
} from '@tma.js/sdk-react';

interface TelegramHapticBridge {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

interface TelegramContact {
  phone_number?: string;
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
  colorScheme?: 'dark' | 'light';
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openTelegramLink?: (url: string) => void;
  openLink?: (url: string) => void;
  requestContact?: (callback: (shared: boolean, contact?: TelegramContact) => void) => void;
  HapticFeedback?: TelegramHapticBridge;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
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

function refreshTelegramBackButton(): void {
  try {
    if (activeBackOff) {
      activeBackOff();
      activeBackOff = null;
    }

    if (!backButton.isSupported()) {
      return;
    }

    if (!backButton.isMounted() && backButton.mount.isAvailable()) {
      backButton.mount();
    }

    const top = backStack[backStack.length - 1];
    if (top) {
      if (backButton.show.isAvailable()) {
        backButton.show();
      }
      if (backButton.onClick.isAvailable()) {
        activeBackOff = backButton.onClick(top.handler);
      }
    } else if (backButton.hide.isAvailable()) {
      backButton.hide();
    }
  } catch {
    // Ignore outside Telegram WebView.
  }
}

/**
 * Safely bootstraps the Telegram Mini App SDK when running inside Telegram WebView,
 * expands the viewport to full height, and degrades gracefully in standard browsers.
 */
export function initTelegramEnvironment(): TelegramEnvironment {
  let inTelegram = false;
  let initDataRaw: string | null = null;
  let startParam: string | null = null;
  let colorScheme: 'dark' | 'light' | null = null;
  let userLanguageCode: string | null = null;

  try {
    inTelegram = isTMA();
  } catch {
    inTelegram = false;
  }

  if (inTelegram && !initialized) {
    try {
      init();
      initialized = true;
    } catch {
      // Non-fatal: continue with best-effort fallback.
    }

    try {
      if (miniApp.mount.isAvailable()) {
        miniApp.mount();
      }
      if (miniApp.ready.isAvailable()) {
        miniApp.ready();
      }
    } catch {
      // Non-fatal outside full Telegram bridge.
    }

    try {
      if (themeParams.mount.isAvailable()) {
        themeParams.mount();
      }
      // D-C5-10 palette sovereignty: no `themeParams.bindCssVars()`. It used to
      // write `--tg-theme-*` onto the root, which let the client repaint the
      // shell and defeat the manual theme toggle. The tokens own the palette now.
    } catch {
      // Non-fatal.
    }
  }

  if (typeof window !== 'undefined') {
    try {
      window.Telegram?.WebApp?.ready?.();
      window.Telegram?.WebApp?.expand?.();
    } catch {
      // Non-fatal.
    }
  }

  try {
    const raw = retrieveRawInitData();
    if (typeof raw === 'string' && raw.trim().length > 0) {
      initDataRaw = raw;
      inTelegram = true;
    }
  } catch {
    // Fallback to window.Telegram below.
  }

  if (!initDataRaw && typeof window !== 'undefined') {
    const legacyRaw = window.Telegram?.WebApp?.initData;
    if (typeof legacyRaw === 'string' && legacyRaw.trim().length > 0) {
      initDataRaw = legacyRaw;
      inTelegram = true;
    }
  }

  try {
    const params = retrieveLaunchParams();
    if (typeof params.tgWebAppThemeParams?.bg_color === 'string') {
      colorScheme = isDarkHex(params.tgWebAppThemeParams.bg_color) ? 'dark' : 'light';
    }
  } catch {
    // Ignore outside Telegram.
  }

  startParam = readStartParam();

  if (!colorScheme && typeof window !== 'undefined') {
    const scheme = window.Telegram?.WebApp?.colorScheme;
    if (scheme === 'dark' || scheme === 'light') {
      colorScheme = scheme;
    }
  }

  if (typeof window !== 'undefined') {
    const lang = window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
    if (typeof lang === 'string' && lang.trim().length > 0) {
      userLanguageCode = lang.trim();
    }
  }

  return { inTelegram, initDataRaw, startParam, colorScheme, userLanguageCode };
}

export type StartParamTarget =
  | { kind: 'merchant' }
  | { kind: 'storefront'; slug: string }
  | { kind: 'product'; slug: string; productToken: string };

/**
 * ADR-0003 §3.2: `shop_` prefix is case-insensitive, slug is lower-cased, the
 * product token is case-sensitive and exactly 22 base64url characters.
 */
const START_PARAM_PATTERN = /^shop_([a-z0-9-]{3,40})(?:__p_([A-Za-z0-9_-]{22}))?$/i;

/** Product deep links are only honoured for slugs that fit Telegram's 64-char budget. */
const PRODUCT_LINK_MAX_SLUG_LENGTH = 32;

export function isInsideTelegram(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  const legacyRaw = window.Telegram?.WebApp?.initData;
  if (typeof legacyRaw === 'string' && legacyRaw.trim().length > 0) {
    return true;
  }

  try {
    const raw = retrieveRawInitData();
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return true;
    }
  } catch {
    // Outside Telegram the SDK throws; that simply means "not inside".
  }

  return false;
}

/**
 * Reads the launch `start_param` with the frozen precedence (ADR-0003 §3.2):
 * `initDataUnsafe.start_param` → `tgWebAppStartParam` query → `?startapp=`.
 */
export function readStartParam(): string | null {
  if (typeof window !== 'undefined') {
    const unsafeParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param;
    if (typeof unsafeParam === 'string' && unsafeParam.trim().length > 0) {
      return unsafeParam.trim();
    }
  }

  try {
    const params = retrieveLaunchParams();
    if (
      typeof params.tgWebAppStartParam === 'string' &&
      params.tgWebAppStartParam.trim().length > 0
    ) {
      return params.tgWebAppStartParam.trim();
    }
  } catch {
    // Ignore outside Telegram.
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

  if (slug.length > PRODUCT_LINK_MAX_SLUG_LENGTH) {
    return { kind: 'storefront', slug };
  }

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

/** True only inside Telegram with a client that exposes the contact-request API. */
export function canRequestContact(): boolean {
  if (!isInsideTelegram()) {
    return false;
  }
  return typeof window !== 'undefined' && typeof window.Telegram?.WebApp?.requestContact === 'function';
}

/**
 * Asks the Telegram client for the user's phone number (Bot API `requestContact`).
 * Resolves `null` when the API is unavailable or the user declines — never throws.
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
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), 60_000);

    try {
      requester((shared, contact) => {
        window.clearTimeout(timer);
        const phone = contact?.phone_number;
        finish(shared && typeof phone === 'string' && phone.trim() ? phone.trim() : null);
      });
    } catch {
      window.clearTimeout(timer);
      finish(null);
    }
  });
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
