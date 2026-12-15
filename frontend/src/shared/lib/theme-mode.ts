/**
 * v0.4.1 §B (supersedes ADR-0020 Decision 2) — one theme preference, two modes.
 *
 * `light | dark` is a single value, not a scheme plus a boolean palette switch.
 * Everything downstream derives from it:
 *
 *  - `<html data-theme="…">` is the only selector the stylesheet keys on;
 *  - the `.dark` class stays because Tailwind's `dark:` variant and the `.dark`
 *    token block are keyed on it, but it is a *projection* of the mode, written
 *    here in one place (dark ⇒ class present, light ⇒ absent);
 *  - `contrast` is RETIRED as a user-reachable mode. The stylesheet layer
 *    (`tokens.css`, `[data-theme='contrast']`) and the engine's skip list
 *    (`CONTRAST_OWNED_TOKENS`) are parked, not deleted — `tokens-v2.test.ts`
 *    still measures them — but nothing in the app can set the mode: it is not in
 *    `ThemeMode`, `isThemeMode` rejects it, and `applyThemeMode` refuses it.
 *
 * Persistence rules (the app-wide no-storage invariant, AGENTS.md:27):
 *  - an automatic mount writes NOTHING. `bootstrapThemeMode` and
 *    `readInitialThemeMode` create no key, so "no key" === "follow the client";
 *  - one key, `theme_mode`, is written on an explicit pick only. Its *presence*
 *    is what distinguishes an explicit `light` from "follow the client";
 *  - a retired or pre-merge value is REPAIRED on read (v0.4.1 §B.3), because it
 *    can no longer be applied: a stored `contrast` and the v0.6.0
 *    `a11y_palette=colorblind` flag both normalize to `dark` and the canonical
 *    key is rewritten, so the value is stable across boots and repeated reads.
 *    This is the one write the automatic path performs, and only to repair a
 *    value the app can no longer honour — never to invent a preference.
 *  - a pre-merge manual pair (`telegram-crm:theme` + `-theme-manual='1'`) is
 *    still readable and is migrated by `writeStoredThemeMode` on the next pick.
 */
export type ThemeMode = 'light' | 'dark';

export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark'];

/** The only theme token values `data-theme` may ever carry (v0.4.1 §B.1). */
export const THEME_ATTRIBUTE = 'data-theme';

/** The single stored key. Presence === an explicit, user-made choice. */
export const THEME_KEY = 'theme_mode';

/**
 * The retired third mode. No longer part of `ThemeMode`, still recognized so a
 * browser that persisted it before v0.4.1 can be migrated instead of ignored.
 */
const RETIRED_CONTRAST_MODE = 'contrast';

/** Pre-merge keys, read-only outside a pick or the one repaired value above. */
const LEGACY_THEME_KEY = 'telegram-crm:theme';
const LEGACY_MANUAL_KEY = 'telegram-crm:theme-manual';
const LEGACY_MANUAL_VALUE = '1';
const LEGACY_PALETTE_KEY = 'a11y_palette';
const LEGACY_PALETTE_VALUE = 'colorblind';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark';
}

/** The scheme the engine should resolve for a mode. */
export function baseScheme(mode: ThemeMode): 'light' | 'dark' {
  return mode === 'light' ? 'light' : 'dark';
}

/**
 * PARKED (v0.4.1 §B.4; removed in v0.4.2) — every token `tokens.css` re-declares
 * for `[data-theme='contrast']`, i.e. exactly the 26 DESIGN_SPEC §2 rows the
 * engine writes. While that attribute is set the stylesheet is the single source
 * of colour, so `applyTheme` removes these inline properties instead of writing
 * them (an inline custom property always beats a stylesheet rule, so "skip" has
 * to mean `removeProperty`). Nothing in the UI sets the attribute any more; the
 * list and the CSS layer stay so the parked measurements keep their gate.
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

/**
 * The explicit choice, including the two pre-merge spellings.
 *
 * A value the app can no longer apply (`contrast`, `a11y_palette=colorblind`) is
 * repaired in place — rewritten as `dark` under the canonical key — instead of
 * being dropped, so the user is not silently flipped to the client scheme on the
 * next boot either. Repeated calls return the same answer; nothing throws.
 */
export function readStoredThemeMode(): ThemeMode | null {
  const stored = safeGet(THEME_KEY);
  if (isThemeMode(stored)) {
    return stored;
  }
  if (stored === RETIRED_CONTRAST_MODE) {
    writeStoredThemeMode('dark');
    return 'dark';
  }
  if (safeGet(LEGACY_MANUAL_KEY) === LEGACY_MANUAL_VALUE) {
    const legacy = safeGet(LEGACY_THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') {
      return legacy;
    }
  }
  if (safeGet(LEGACY_PALETTE_KEY) === LEGACY_PALETTE_VALUE) {
    // The v0.6.0 colorblind flag used to mean "contrast"; that mode is gone, so
    // the closest honest reading of the intent is the dark base it built on.
    writeStoredThemeMode('dark');
    return 'dark';
  }
  return null;
}

/**
 * The canonical writer. `null` means "no explicit choice" — nothing is stored, so
 * an automatic session can never leave a key behind. Legacy keys are cleared here
 * so the old pair cannot outlive the new one.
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
 *
 * The runtime guard is the second half of §B.1: even a caller that reaches this
 * with a retired value (an untyped JSON fixture, an old persisted payload) cannot
 * write `data-theme='contrast'`; the document keeps whatever mode it had.
 */
export function applyThemeMode(mode: ThemeMode): void {
  const element = root();
  if (!element) return;
  if (!isThemeMode(mode)) return;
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
 * dark → light switch flash-free. Creates no key; the only write it can reach is
 * the §B.3 repair of a retired `contrast` value (see `readStoredThemeMode`).
 */
export function bootstrapThemeMode(): ThemeMode {
  const { mode } = readInitialThemeMode();
  applyThemeMode(mode);
  return mode;
}

/** The tokens the stylesheet owns for the mode currently in force. */
export function themeOwnedTokens(target?: HTMLElement | null): readonly string[] {
  const element = target ?? root();
  return element?.dataset.theme === RETIRED_CONTRAST_MODE ? CONTRAST_OWNED_TOKENS : [];
}
