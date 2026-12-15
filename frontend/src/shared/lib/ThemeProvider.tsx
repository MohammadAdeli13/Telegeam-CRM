import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  applyTheme,
  readTelegramThemeInput,
  resolveTheme,
  subscribeThemeChanged,
} from '@/lib/telegram-theme-engine';
import {
  applyThemeMode,
  baseScheme,
  readInitialThemeMode,
  writeStoredThemeMode,
  type ThemeMode,
} from './theme-mode';
import { syncTelegramChromeColors } from './telegram';
import { ThemeContext } from './theme-context';

/**
 * Wave 9 §1.2 / ADR-0020 §2 / v0.4.1 §B — the provider owns the guarded-inheritance
 * lifecycle.
 *
 * Colour is inherited from the client through `telegram-theme-engine` and applied
 * as inline custom properties; font, type scale, spacing, radius and shadows never
 * leave `tokens.css`. Automatic mode re-resolves on `themeChanged`; an explicit
 * choice resolves the same accent hue against a neutral ramp in the requested
 * mode. Two modes ship (v0.4.1 §B.1): `light` and `dark`. The retired `contrast`
 * mode's stylesheet layer stays parked in `tokens.css` and is still skipped by
 * `applyTheme` if its attribute is ever present, but no provider state can reach
 * it.
 *
 * Precedence on mount, in one direction only (`readInitialThemeMode`):
 *   1. a stored explicit mode      → that mode, manual;
 *   2. otherwise Telegram's scheme → that scheme, automatic;
 *   3. otherwise `dark`.
 * A `theme_changed` event can never outvote (1): manual mode never subscribes.
 *
 * Storage: an automatic mount creates NO key (the app-wide no-storage invariant —
 * the storefront e2e asserts `localStorage.length === 0`). One key, `theme_mode`,
 * is written when the user picks, and only then; the sole other write is the
 * §B.3 repair of a persisted retired value, which happens on read.
 */
export function ThemeProvider({
  initialTheme,
  children,
}: {
  initialTheme?: ThemeMode | null;
  children: ReactNode;
}) {
  // One lazy snapshot, read once: the mode and its "was this explicit?" flag must
  // agree with each other.
  const [initial] = useState(() => readInitialThemeMode(initialTheme));
  const [theme, setThemeState] = useState<ThemeMode>(initial.mode);
  const [manualOverride, setManualOverride] = useState<boolean>(initial.manual);
  // A themeChanged event can keep the same mode while the palette changes (a new
  // accent on the same scheme), so a revision counter forces the resolve effect.
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const root = document.documentElement;
    // Attribute first: `applyTheme` reads `data-theme` to decide which tokens the
    // stylesheet owns, and the `.dark` projection has to be in place before the
    // first resolved surface is written.
    applyThemeMode(theme);
    // Resolve, apply, then sync: `syncTelegramChromeColors` reads the resolved
    // `--primary`/`--background` that were just written, not the static map.
    const resolved = resolveTheme(
      readTelegramThemeInput(),
      manualOverride ? { mode: baseScheme(theme) } : undefined,
    );
    applyTheme(resolved, root);
    syncTelegramChromeColors(theme);
  }, [theme, manualOverride, revision]);

  /**
   * L-4 persistence — written **only** while the choice is the user's own. An
   * automatic session never touches storage (not even to clean a stale key), which
   * is what the no-storage invariant pins.
   */
  useEffect(() => {
    if (!manualOverride) return;
    writeStoredThemeMode(theme);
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
    }),
    [theme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
