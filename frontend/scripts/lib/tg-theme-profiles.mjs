/**
 * tg-theme-profiles — the real Telegram client palettes the audit seeds into
 * `window.Telegram.WebApp`.
 *
 * Moved verbatim out of `scripts/ui-visual-audit.mjs` (Wave 10 / ui-light-mode)
 * so the table can be imported — and asserted — without launching a browser.
 * Names, values and declaration order are unchanged; the harness imports it and
 * re-exports it so nothing that imported the harness sees a difference.
 */

/**
 * Wave 9 — real Telegram client palettes. `themeParams` is what the client hands
 * `Telegram.WebApp`; the app resolves and guards it at runtime, so the audit
 * judges the *resolved* tokens (contrast/hue/surface) rather than fixed literals.
 *
 *  - green-amoled: an Android AMOLED client with a green accent and one flat
 *    black surface for canvas + cards (the level-separation guard must derive a
 *    visible card and popover, and `success` must move off the green accent).
 *  - white-blue: the default light client; `info` collides with the accent.
 *  - hostile: every value is a mid-grey — text is unreadable and all hues collide.
 */
export const THEME_PROFILES = {
  'green-amoled': {
    name: 'green-amoled',
    scheme: 'dark',
    canvasPolicy: 'inherit',
    themeParams: {
      bg_color: '#000000',
      secondary_bg_color: '#000000',
      section_bg_color: '#000000',
      text_color: '#FFFFFF',
      hint_color: '#708499',
      subtitle_text_color: '#708499',
      link_color: '#62B15C',
      button_color: '#76C442',
      button_text_color: '#FFFFFF',
      accent_text_color: '#76C442',
      destructive_text_color: '#FF6B6B',
    },
  },
  'white-blue': {
    name: 'white-blue',
    scheme: 'light',
    // A pure-white canvas cannot host a LIGHTER card, so the engine caps the
    // canvas just below the card level (P1-2). Same light side, same hue.
    canvasPolicy: 'adjust',
    themeParams: {
      bg_color: '#FFFFFF',
      secondary_bg_color: '#F1F5F9',
      section_bg_color: '#F1F5F9',
      text_color: '#000000',
      hint_color: '#707579',
      subtitle_text_color: '#707579',
      link_color: '#2481CC',
      button_color: '#2AABEE',
      button_text_color: '#FFFFFF',
      accent_text_color: '#2AABEE',
      destructive_text_color: '#E53935',
    },
  },
  'light-green': {
    name: 'light-green',
    scheme: 'light',
    // The owner's reported client palette: a tinted green light theme whose
    // section colour sits on the wrong side of its canvas. ui-light-mode §2.1
    // walks the day canvas to the Luminance acceptance band (`#E4F2E5` ->
    // `#EDF5EE`) while keeping the client hue (<=12°) and capping chroma, because
    // the old dull canvas was exactly the reported bug — so the engine may move
    // lightness only, and the audit proves hue/chroma fidelity plus the band.
    canvasPolicy: 'adjust',
    themeParams: {
      bg_color: '#E4F2E5',
      secondary_bg_color: '#D6EBD8',
      section_bg_color: '#D6EBD8',
      text_color: '#132015',
      hint_color: '#5A6B5C',
      subtitle_text_color: '#5A6B5C',
      link_color: '#2E7D32',
      button_color: '#43A047',
      button_text_color: '#FFFFFF',
      accent_text_color: '#2E7D32',
      destructive_text_color: '#C62828',
    },
  },
  hostile: {
    name: 'hostile',
    scheme: 'dark',
    // Every surface is mid-grey: no 4.5:1 pair exists, so the engine repairs the
    // canvas instead of inheriting it. The check expects the repair, not equality.
    canvasPolicy: 'repair',
    themeParams: {
      bg_color: '#777777',
      secondary_bg_color: '#7A7A7A',
      section_bg_color: '#7A7A7A',
      text_color: '#7C7C7C',
      hint_color: '#808080',
      subtitle_text_color: '#808080',
      link_color: '#8A8A8A',
      button_color: '#888888',
      button_text_color: '#8C8C8C',
      accent_text_color: '#8A8A8A',
      destructive_text_color: '#8C8C8C',
    },
  },
};
