import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  applyTheme,
  readTelegramThemeInput,
  resolveTheme,
  subscribeThemeChanged,
} from '@/lib/telegram-theme-engine';
import {
  readA11yPalette,
  setA11yPalette as applyA11yPalette,
  subscribeA11yPalette,
  type A11yPalette,
} from './a11y-palette';
import { syncTelegramChromeColors } from './telegram';
import { ThemeContext, type ThemeMode } from './theme-context';

/**
 * Wave 9 §1.2 — the provider owns the guarded-inheritance lifecycle.
 *
 * Colour is inherited from the client through `telegram-theme-engine` and
 * applied as inline custom properties; font, type scale, spacing, radius and
 * shadows never leave `tokens.css`. Automatic mode re-resolves on
 * `themeChanged`; a manual toggle resolves the same Telegram accent hue against
 * a neutral surface ramp in the requested mode.
 *
 * L-4 persistence is unchanged: the manual override survives app close/reopen
 * in `localStorage`, guarded because storage can throw in the Telegram WebView
 * (private mode, quota, disabled storage).
 *
 * Precedence on mount, in one direction only:
 *   1. a valid stored theme *with* the manual flag  → that theme, manual mode;
 *   2. otherwise Telegram's `colorScheme`           → that scheme, automatic mode.
 * A `theme_changed` event can never outvote (1): manual mode never subscribes.
 *
 * Automatic mode writes NOTHING. The app-wide no-storage invariant (the
 * storefront e2e asserts `localStorage.length === 0`) depends on it, and an
 * eager write would also resurrect a scheme the client has since changed.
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
  // A themeChanged event can keep the same mode while the palette changes (a new
  // accent on the same scheme), so a revision counter forces the resolve effect.
  const [revision, setRevision] = useState(0);
  // v0.6.0 §2 — the colorblind palette is *attribute-first*: `main.tsx` sets it
  // before paint, `setA11yPalette` (lazy surfaces) flips it, and this state only
  // mirrors what the stylesheet already knows. A change bumps `revision`, so the
  // resolve effect re-applies the engine surfaces while `applyTheme` skips the
  // semantic roles the colorblind block owns.
  const [a11yPalette, setA11yPaletteState] = useState<A11yPalette>(readA11yPalette);

  useEffect(() => subscribeA11yPalette((next) => {
    setA11yPaletteState(next);
    setRevision((current) => current + 1);
  }), []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    // Resolve, apply, then sync: `syncTelegramChromeColors` reads the resolved
    // `--card`/`--background` that were just written, not the static map.
    const resolved = resolveTheme(
      readTelegramThemeInput(),
      manualOverride ? { mode: theme } : undefined,
    );
    applyTheme(resolved, root);
    syncTelegramChromeColors(theme);
  }, [theme, manualOverride, revision]);

  /**
   * L-4 persistence — written **only** while the choice is the user's own.
   * Clearing the pair in automatic mode keeps it atomic, so a stored theme can
   * never outlive its flag.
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
    return subscribeThemeChanged((input) => {
      setThemeState(resolveTheme(input).mode);
      setRevision((current) => current + 1);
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
      // The palette is a client-only preference: it is persisted by the helper, never
      // by the server, and it never touches the stored theme/manual pair.
      a11yPalette,
      setA11yPalette: applyA11yPalette,
    }),
    [theme, a11yPalette],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
