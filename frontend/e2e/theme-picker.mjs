import assert from 'node:assert/strict';

/**
 * v0.4.1 §B — the toolbar theme control is a two-state toggle again.
 *
 * History, because the specs kept changing shape with it: v0.6.0 had a sun/moon
 * button plus a boolean colour-blind switch; ADR-0020 replaced both with a
 * *disclosure* that opened a three-mode `radiogroup` (`light | dark | contrast`);
 * v0.4.1 §B retired the third mode and the panel, so one click on the toggle flips
 * the mode. Nothing to open, nothing to expand, no radio to check.
 *
 * The contract these helpers drive:
 *   - control  `[data-theme-toggle]`, a real `<button>` whose accessible name is the
 *              eager `app.themeToggle` label in both locales, with `aria-pressed`
 *              reporting "dark is in force" (never `aria-expanded`);
 *   - effect   `<html data-theme="light|dark">` plus the `.dark` projection
 *              (dark ⇒ class present, light ⇒ absent);
 *   - storage  one key, `theme_mode`, written by an explicit click only — an
 *              automatic mount writes nothing;
 *   - retired  no `[data-theme-picker-trigger]`, no `radiogroup`, and no way to reach
 *              `data-theme="contrast"` from the UI.
 */
const TOGGLE_LABELS = {
  fa: 'تغییر پوسته روشن/تیره',
  en: 'Toggle light/dark theme',
};

/** The modes the UI can reach, in click order. */
export const REACHABLE_MODES = ['light', 'dark'];

/** Accessible name of the toggle, tolerant of the active locale. */
export function themeToggleLabel(language = 'fa') {
  return TOGGLE_LABELS[language] ?? TOGGLE_LABELS.fa;
}

/** The mode in force, read from the contract attribute (never from storage). */
export function currentThemeMode(page) {
  return page.evaluate(() => document.documentElement.dataset.theme ?? null);
}

/** The toggle itself, located by its contract hook rather than by icon or text. */
export function themeToggle(page) {
  return page.locator('[data-theme-toggle]');
}

/**
 * Puts the page in `mode` by clicking the real toggle. Idempotent: a page already
 * in `mode` costs one evaluate and no click, so a loop over modes does not depend
 * on the state the previous iteration left behind.
 *
 * Two clicks is the hard bound — a control that needs three is not a two-state
 * toggle, and a mode other than light/dark is not reachable at all any more.
 */
export async function selectThemeMode(page, mode, language = 'fa') {
  assert.ok(
    REACHABLE_MODES.includes(mode),
    `"${mode}" is not a reachable theme mode (expected one of ${REACHABLE_MODES.join(', ')})`,
  );
  if ((await currentThemeMode(page)) === mode) return;

  const control = themeToggle(page);
  await control.waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(
    await control.getAttribute('aria-label'),
    themeToggleLabel(language),
    `the toggle must keep the eager app.themeToggle label in "${language}"`,
  );
  assert.equal(
    await control.getAttribute('aria-expanded'),
    null,
    'the control is a toggle, not a disclosure: it must not expose aria-expanded',
  );

  for (let click = 0; click < REACHABLE_MODES.length; click += 1) {
    await control.click();
    if ((await currentThemeMode(page)) === mode) break;
  }

  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    mode,
    { timeout: 10_000 },
  );
  assert.equal(await currentThemeMode(page), mode, `the toggle must put <html> in "${mode}"`);
}

/** The `.dark` projection the stylesheet's `dark:` variant keys on. */
export function hasDarkClass(page) {
  return page.evaluate(() => document.documentElement.classList.contains('dark'));
}

/** `aria-pressed` of the toggle — the state a screen reader hears. */
export async function togglePressed(page) {
  return (await themeToggle(page).getAttribute('aria-pressed')) === 'true';
}
