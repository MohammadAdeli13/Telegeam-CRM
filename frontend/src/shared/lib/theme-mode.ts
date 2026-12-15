/**
 * v0.4.0 QA sweep §2.1 (ADR-0020 Decision 2) — one theme preference, three modes.
 *
 * `light | dark | contrast` is a single value, not a scheme plus a boolean
 * palette switch. Everything downstream derives from it:
 *
 *  - `<html data-theme="…">` is the only selector the stylesheet keys on
 *    (`tokens.css` declares the `contrast` layer for `[data-theme='contrast']`);
 *  - the `.dark` class stays because Tailwind's `dark:` variant and the `.dark`
 *    token block are keyed on it, but it is a *projection* of the mode, written
 *    here in one place (dark ⇒ class present, light/contrast ⇒ absent);
 *  - the engine (`telegram-theme-engine`) resolves the inherited palette for the
 *    base scheme (`baseScheme`) and then leaves every token the contrast layer
 *    declares untouched — see `themeOwnedTokens`, which is what `applyTheme`
 *    skips (by *removing* the inline property, so the stylesheet wins).
 *
 * Persistence rules (the app-wide no-storage invariant, AGENTS.md:27):
 *  - an automatic mount writes NOTHING. `bootstrapThemeMode` and
 *    `readInitialThemeMode` only ever read;
 *  - one key, `theme_mode`, is written on an explicit pick only. Its *presence*
 *    is what distinguishes an explicit `light` from "follow the client";
 *  - a pre-merge user (the old `telegram-crm:theme` + `-theme-manual` pair, or
 *    the v0.6.0 `a11y_palette=colorblind` flag) is migrated *on read*: their
 *    choice still applies, and the new key is written only when they pick again.
 */
export type ThemeMode = 'light' | 'dark' | 'contrast';

export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'contrast'];

/** The single stored key. Presence === an explicit, user-made choice. */
export const THEME_KEY = 'theme_mode';

/** Pre-merge keys, read-only: never rewritten by this module outside a pick. */
const LEGACY_THEME_KEY = 'telegram-crm:theme';
const LEGACY_MANUAL_KEY = 'telegram-crm:theme-manual';
const LEGACY_MANUAL_VALUE = '1';
const LEGACY_PALETTE_KEY = 'a11y_palette';
const LEGACY_PALETTE_VALUE = 'colorblind';

/** The one attribute the stylesheet keys on. */
export const THEME_ATTRIBUTE = 'data-theme';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'contrast';
}

/**
 * The scheme the engine should resolve for a mode. `contrast` is a *dark*-base
 * high-contrast layer (pure black canvas, white ink), so a high-contrast pick
 * keeps the app's default polarity instead of flipping a dark-mode user into a
 * white screen. It resolves the dark ramp and then discards every row it owns, so
 * the stylesheet stays the single source of colour.
 */
export function baseScheme(mode: ThemeMode): 'light' | 'dark' {
  return mode === 'light' ? 'light' : 'dark';
}

/**
 * Every token `tokens.css` re-declares for `[data-theme='contrast']` — exactly the
 * 26 DESIGN_SPEC §2 rows the engine writes. While contrast is active the
 * stylesheet is the single source of colour, so `applyTheme` removes these inline
 * properties instead of writing them (an inline custom property always beats a
 * stylesheet rule, so "skip" has to mean `removeProperty`).
 */
export const CONTRAST_OWNED_TOKENS: readonly string[] = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'muted',
  'muted-foreground',
  'border',
  'input',
  'ring',
  'primary',
  'primary-foreground',
  'primary-text',
  'primary-soft',
  'primary-soft-foreground',
  'success-foreground',
  'success-soft',
  'warning-foreground',
  'warning-soft',
  'info-foreground',
  'info-soft',
  'destructive',
  'destructive-foreground',
  'destructive-soft',
  'destructive-soft-foreground',
];

function root(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.documentElement;
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Storage can throw inside the WebView (private mode, quota, disabled storage).
    return null;
  }
}

/** The explicit choice, including the two pre-merge spellings. Read-only. */
export function readStoredThemeMode(): ThemeMode | null {
  const stored = safeGet(THEME_KEY);
  if (isThemeMode(stored)) {
    return stored;
  }
  // Migration, read-only: an old manual pair or the v0.6.0 colorblind flag still
  // describes the user's intent. It is applied but never rewritten on mount.
  if (safeGet(LEGACY_MANUAL_KEY) === LEGACY_MANUAL_VALUE) {
    const legacy = safeGet(LEGACY_THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') {
      return legacy;
    }
  }
  if (safeGet(LEGACY_PALETTE_KEY) === LEGACY_PALETTE_VALUE) {
    return 'contrast';
  }
  return null;
}

/**
 * The only writer. `null` means "no explicit choice" — nothing is stored, so an
 * automatic session can never leave a key behind. Legacy keys are cleared here
 * (an explicit pick) so the old pair cannot outlive the new one.
 */
export function writeStoredThemeMode(mode: ThemeMode | null): void {
  try {
    if (mode === null) {
      if (window.localStorage.getItem(THEME_KEY) !== null) {
        window.localStorage.removeItem(THEME_KEY);
      }
      return;
    }
    window.localStorage.setItem(THEME_KEY, mode);
    for (const legacy of [LEGACY_THEME_KEY, LEGACY_MANUAL_KEY, LEGACY_PALETTE_KEY]) {
      if (window.localStorage.getItem(legacy) !== null) {
        window.localStorage.removeItem(legacy);
      }
    }
  } catch {
    // A lost write only costs the next boot; the in-memory mode still applies.
  }
}

/** The mode in force right now — read from the attribute, so CSS is the truth. */
export function readThemeMode(): ThemeMode {
  const value = root()?.dataset.theme;
  return isThemeMode(value) ? value : 'dark';
}

/**
 * Applies the mode to the document: the attribute plus the `.dark` projection.
 * Idempotent, storage-free — the provider and the pre-paint bootstrap share it.
 */
export function applyThemeMode(mode: ThemeMode): void {
  const element = root();
  if (!element) return;
  element.dataset.theme = mode;
  if (mode === 'dark') {
    element.classList.add('dark');
  } else {
    element.classList.remove('dark');
  }
}

interface InitialThemeState {
  mode: ThemeMode;
  /** True only for a stored choice: automatic mode never subscribes. */
  manual: boolean;
}

/**
 * Precedence, in one direction only:
 *   1. a stored explicit choice        → that mode, manual;
 *   2. else the Telegram `colorScheme`  → that scheme, automatic;
 *   3. else an explicit `initialTheme` prop (tests/storybook);
 *   4. else `dark` — the pre-merge default, so nothing flashes.
 */
export function readInitialThemeMode(preferred?: ThemeMode | null): InitialThemeState {
  const stored = readStoredThemeMode();
  if (stored) {
    return { mode: stored, manual: true };
  }
  const scheme = window.Telegram?.WebApp?.colorScheme;
  if (scheme === 'light' || scheme === 'dark') {
    return { mode: scheme, manual: false };
  }
  if (isThemeMode(preferred)) {
    return { mode: preferred, manual: false };
  }
  return { mode: 'dark', manual: false };
}

/**
 * Pre-paint bootstrap. Production CSP forbids an inline script in `index.html`,
 * so this runs as the first statement of `main.tsx`: the attribute (and the
 * `.dark` projection) are correct before React paints, which is what makes the
 * dark → light switch flash-free. Reads storage; never writes it.
 */
export function bootstrapThemeMode(): ThemeMode {
  const { mode } = readInitialThemeMode();
  applyThemeMode(mode);
  return mode;
}

/** The tokens the stylesheet owns for the mode currently in force. */
export function themeOwnedTokens(target?: HTMLElement | null): readonly string[] {
  const element = target ?? root();
  return element?.dataset.theme === 'contrast' ? CONTRAST_OWNED_TOKENS : [];
}
