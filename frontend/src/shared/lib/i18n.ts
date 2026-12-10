import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';

export type AppLanguage = 'fa' | 'en';
export type TextDirection = 'rtl' | 'ltr';

/**
 * L-4 mirror — an explicit language choice survives app close/reopen.
 *
 * The toggle used to write `sessionStorage`, which died with the WebView, so a
 * merchant who picked English was back to Persian on the next launch. The one
 * key now lives in `localStorage`, and it is written **only** by an explicit
 * choice (the `ToolbarControls` toggle). The shop's `defaultLanguage`
 * (`AuthProvider` / `StorefrontLayout`) is a memory-only suggestion and writes
 * nothing — the storefront e2e asserts `localStorage.length === 0` on mount.
 * Every access is guarded because storage can throw in the Telegram WebView.
 */
const LANGUAGE_KEY = 'telegram-crm:lang';

function isAppLanguage(value: unknown): value is AppLanguage {
  return value === 'fa' || value === 'en';
}

/**
 * Read-only resolution: `localStorage` is the store; a legacy
 * `sessionStorage['telegram-crm:lang']` is a fallback for sessions written
 * before this change. It is never written (or migrated) again.
 */
function readStoredLanguage(): AppLanguage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const saved = window.localStorage.getItem(LANGUAGE_KEY);
    if (isAppLanguage(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted WebViews.
  }
  try {
    const legacy = window.sessionStorage.getItem(LANGUAGE_KEY);
    if (isAppLanguage(legacy)) {
      return legacy;
    }
  } catch {
    // Ignore storage access errors in restricted WebViews.
  }
  return null;
}

export function normalizeLanguage(raw?: string | null): AppLanguage {
  if (raw && raw.toLowerCase().startsWith('en')) {
    return 'en';
  }
  return 'fa';
}

export function getDirection(lang: AppLanguage): TextDirection {
  return lang === 'fa' ? 'rtl' : 'ltr';
}

export function applyDocumentDirection(lang: AppLanguage): void {
  if (typeof document === 'undefined') {
    return;
  }
  const dir = getDirection(lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = dir;
  // The static index.html title is Persian (the default locale); keep the tab
  // label in step when the user picks English.
  document.title = lang === 'en' ? 'JARAS' : 'جرس';
}

export function hasExplicitLanguagePreference(): boolean {
  return readStoredLanguage() !== null;
}

function readInitialLanguage(): AppLanguage {
  return readStoredLanguage() ?? 'fa';
}

// Module init is read-only: nothing is written on mount.
const initialLanguage = typeof window !== 'undefined' ? readInitialLanguage() : 'fa';

void i18n.use(initReactI18next).init({
  resources: {
    fa: { translation: fa },
    en: { translation: en },
  },
  lng: initialLanguage,
  fallbackLng: 'fa',
  interpolation: {
    escapeValue: false,
  },
});

applyDocumentDirection(initialLanguage);

/**
 * `explicit` defaults to `true` because the only caller with a choice in hand is
 * the toolbar toggle. Passing `{ explicit: false }` (a shop default) changes the
 * live language and writes nothing at all.
 */
export function setAppLanguage(lang: AppLanguage, options?: { explicit?: boolean }): void {
  const explicit = options?.explicit ?? true;
  void i18n.changeLanguage(lang);
  applyDocumentDirection(lang);
  if (!explicit || typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // Storage is unavailable in this WebView; the in-memory language still applies.
  }
}

export default i18n;
