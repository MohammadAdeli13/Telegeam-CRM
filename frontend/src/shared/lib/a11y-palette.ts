/**
 * v0.6.0 §2 — the colorblind-safe palette preference.
 *
 * One preference, one key, one attribute. The palette itself lives entirely in
 * `tokens.css` (`:root[data-a11y-palette='colorblind']` and its `.dark` twin), so
 * this module only owns the *switch*: it reads the stored value before first
 * paint, flips `data-a11y-palette` on `<html>`, and tells the theme provider to
 * re-resolve.
 *
 * Why an event instead of provider state: the two surfaces that render the switch
 * (the storefront menu and the merchant settings page) are both lazy routes, so
 * the preference must be changeable without the entry chunk holding a reducer.
 * The provider listens, bumps its existing `revision` counter, and re-applies the
 * engine's surfaces while `applyTheme` skips the roles this preference owns.
 *
 * Persistence rule (the app-wide no-storage invariant): `setA11yPalette` writes
 * only when a user acts. Nothing is written on an automatic mount — a stored
 * `colorblind` value is *read* by `bootstrapA11yPalette`, never re-written.
 */
export type A11yPalette = 'default' | 'colorblind';

export const COLORBLIND_PALETTE = 'colorblind';

/** Independent of the theme keys, so clearing the theme override keeps the palette. */
const STORAGE_KEY = 'a11y_palette';
const CHANGE_EVENT = 'a11y-palette-change';

/** The tokens the colorblind stylesheet block owns; the engine must not inline them. */
export const A11Y_PALETTE_OWNED_TOKENS = [
  'primary',
  'success',
  'warning',
  'info',
  'destructive',
  'ring',
] as const;

function root(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.documentElement;
}

/**
 * Pre-paint bootstrap. Production CSP forbids an inline script in `index.html`,
 * so this runs as the first statement of `main.tsx`: the attribute is set before
 * React paints, which is what makes the switch flash-free.
 */
export function bootstrapA11yPalette(): void {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage can throw inside the WebView (private mode, quota): default palette.
  }
  if (stored === COLORBLIND_PALETTE) {
    const element = root();
    if (element) element.dataset.a11yPalette = COLORBLIND_PALETTE;
  }
}

/** The palette in force right now — read from the attribute, so CSS is the truth. */
export function readA11yPalette(): A11yPalette {
  return root()?.dataset.a11yPalette === COLORBLIND_PALETTE ? COLORBLIND_PALETTE : 'default';
}

/**
 * Applies + persists + broadcasts one palette choice. Idempotent, and the only
 * writer of the key: `default` removes both the attribute and the stored value,
 * so the CSS fallback layer is exactly the pre-v0.6.0 palette again.
 */
export function setA11yPalette(next: A11yPalette): void {
  const element = root();
  if (element) {
    if (next === COLORBLIND_PALETTE) element.dataset.a11yPalette = COLORBLIND_PALETTE;
    else delete element.dataset.a11yPalette;
  }
  try {
    if (next === COLORBLIND_PALETTE) window.localStorage.setItem(STORAGE_KEY, next);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // The attribute already applies; a lost write only costs the next boot.
  }
  window.dispatchEvent(new CustomEvent<A11yPalette>(CHANGE_EVENT, { detail: next }));
}

/** Provider bridge: fires on every `setA11yPalette` call, from any chunk. */
export function subscribeA11yPalette(callback: (next: A11yPalette) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    callback((event as CustomEvent<A11yPalette>).detail ?? 'default');
  };
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}
