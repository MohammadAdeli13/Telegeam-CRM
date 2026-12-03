import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { subscribeTelegramThemeChange, syncTelegramChromeColors } from './telegram';
import { ThemeContext, type ThemeMode } from './theme-context';

/**
 * L-4 — the manual override survives app close/reopen.
 *
 * `sessionStorage` died with the WebView, so a merchant who picked dark was
 * flipped back to the client's scheme on the next launch. The theme and the
 * manual flag therefore live in `localStorage` (the owner-ratified exception to
 * the "do not change the localStorage write policy" rule — no other key is
 * added or removed) and every access is guarded, because storage can throw in
 * the Telegram WebView (private mode, quota, disabled storage).
 *
 * Precedence on mount, in one direction only:
 *   1. a valid stored theme *with* the manual flag  → that theme, manual mode;
 *   2. otherwise Telegram's `colorScheme` (the `preferred` prop, else the live
 *      `Telegram.WebApp.colorScheme`)                → that scheme, automatic mode.
 * A `theme_changed` event can never outvote (1): manual mode never subscribes.
 */
const THEME_KEY = 'telegram-crm:theme';
const MANUAL_KEY = 'telegram-crm:theme-manual';
const MANUAL_VALUE = '1';

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light';
}

/** Every storage read is guarded: a throw must degrade, never break mount. */
function readStoredTheme(): ThemeMode | null {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isThemeMode(saved) ? saved : null;
  } catch {
    return null;
  }
}

function readManualFlag(): boolean {
  try {
    return window.localStorage.getItem(MANUAL_KEY) === MANUAL_VALUE;
  } catch {
    return false;
  }
}

/** `null` removes the key (used to clear the flag when the mode is automatic). */
function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Storage is unavailable in this WebView; the in-memory theme still applies.
  }
}

interface InitialThemeState {
  theme: ThemeMode;
  manual: boolean;
}

function readInitialTheme(preferred?: ThemeMode | null): InitialThemeState {
  const stored = readStoredTheme();
  if (stored && readManualFlag()) {
    return { theme: stored, manual: true };
  }

  const telegramScheme = window.Telegram?.WebApp?.colorScheme;
  const scheme = isThemeMode(preferred)
    ? preferred
    : isThemeMode(telegramScheme)
      ? telegramScheme
      : (stored ?? 'dark');

  return { theme: scheme, manual: false };
}

export function ThemeProvider({
  initialTheme,
  children,
}: {
  initialTheme?: ThemeMode | null;
  children: ReactNode;
}) {
  // One lazy snapshot, read once: theme and manual flag must agree with each other.
  const [initial] = useState(() => readInitialTheme(initialTheme));
  const [theme, setThemeState] = useState<ThemeMode>(initial.theme);
  const [manualOverride, setManualOverride] = useState<boolean>(initial.manual);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    syncTelegramChromeColors(theme);
  }, [theme]);

  /**
   * L-4 persistence — written **only** while the choice is the user's own.
   *
   * An automatic-mode mount must leave `localStorage` untouched: the app has an
   * existing no-storage-policy invariant (the storefront e2e asserts
   * `localStorage.length === 0`), and an eager write would also resurrect a
   * scheme the client has changed since. Clearing on automatic mode keeps the
   * pair atomic, so a stored theme can never outlive its flag.
   */
  useEffect(() => {
    if (manualOverride) {
      writeStorage(THEME_KEY, theme);
      writeStorage(MANUAL_KEY, MANUAL_VALUE);
      return;
    }
    writeStorage(THEME_KEY, null);
    writeStorage(MANUAL_KEY, null);
  }, [theme, manualOverride]);

  useEffect(() => {
    if (manualOverride) {
      return;
    }
    return subscribeTelegramThemeChange((scheme) => {
      setThemeState(scheme);
    });
  }, [manualOverride]);

  const value = useMemo(
    () => ({
      theme,
      setTheme: (next: ThemeMode) => {
        setManualOverride(true);
        setThemeState(next);
      },
      toggleTheme: () => {
        setManualOverride(true);
        setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
      },
    }),
    [theme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
