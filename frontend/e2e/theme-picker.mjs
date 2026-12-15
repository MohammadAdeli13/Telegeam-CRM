import assert from 'node:assert/strict';

/**
 * ADR-0020 Decision 2 — the sun/moon toggle and the v0.6.0 boolean colour-blind
 * switch are gone: the toolbar control is now a *disclosure* that opens a
 * three-mode `radiogroup` (`light | dark | contrast`). Old specs clicked the
 * trigger and expected the mode to change, which is why they have to go through
 * this helper instead.
 *
 * The contract it drives (all server/UI code already implements it):
 *   - trigger  `[data-theme-picker-trigger]`, `aria-expanded`, keeps the eager
 *              `app.themeToggle` label in both locales;
 *   - panel    `role="radiogroup"`, three `role="radio"` buttons labelled
 *              `theme.mode.<mode>` from the lazy v070 copy bundle;
 *   - effect   `<html data-theme="<mode>">` plus the `.dark` projection
 *              (dark ⇒ class present, light/contrast ⇒ absent);
 *   - storage  only an explicit pick writes `theme_mode`.
 */
const LABELS = {
  fa: { light: 'روشن', dark: 'تیره', contrast: 'کنتراست بالا' },
  en: { light: 'Light', dark: 'Dark', contrast: 'High contrast' },
};

/** Accessible name of a mode option, tolerant of the active locale. */
export function themeModeLabel(mode, language = 'fa') {
  const label = LABELS[language]?.[mode] ?? LABELS.fa[mode];
  assert.ok(label, `unknown theme mode "${mode}"`);
  return label;
}

/** The mode in force, read from the contract attribute (never from storage). */
export function currentThemeMode(page) {
  return page.evaluate(() => document.documentElement.dataset.theme ?? null);
}

/**
 * Picks `mode` through the real picker. Idempotent: a page already in `mode`
 * costs one evaluate and no click, so a loop over modes does not depend on the
 * panel being closed by the previous iteration.
 */
export async function selectThemeMode(page, mode, language = 'fa') {
  if ((await currentThemeMode(page)) === mode) return;

  const trigger = page.locator('[data-theme-picker-trigger]');
  await trigger.waitFor({ state: 'visible', timeout: 15_000 });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click();
  }

  const group = page.getByRole('radiogroup');
  await group.waitFor({ state: 'visible', timeout: 15_000 });

  // The panel is lazy-loaded and its copy bundle arrives with it; accept either
  // locale's option name so a mid-run language switch cannot strand the selector,
  // but click exactly one option (an exact accessible name, never a substring).
  const candidates = [themeModeLabel(mode, language), themeModeLabel(mode, language === 'fa' ? 'en' : 'fa')];
  let clicked = false;
  for (const label of candidates) {
    const option = group.getByRole('radio', { name: label, exact: true });
    if (await option.count()) {
      await option.first().click();
      clicked = true;
      break;
    }
  }
  assert.ok(clicked, `the picker must expose "${mode}" as a radio (tried: ${candidates.join(', ')})`);

  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    mode,
    { timeout: 10_000 },
  );
  assert.equal(await currentThemeMode(page), mode, `the picker must put <html> in "${mode}"`);
}

/** The `.dark` projection the stylesheet's `dark:` variant keys on. */
export function hasDarkClass(page) {
  return page.evaluate(() => document.documentElement.classList.contains('dark'));
}
