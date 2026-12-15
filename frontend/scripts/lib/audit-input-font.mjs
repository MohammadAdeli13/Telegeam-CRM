/**
 * audit-input-font — the pure half of the ≥16px input-font ruler.
 *
 * `§4.4(c)` exists for one reason: iOS Safari zooms the whole page when a
 * *text-entry* control is focused below 16px. A checkbox, radio, range, file or
 * button input renders no editable text, so its computed font-size has no
 * zoom consequence — measuring it only produces false FAILs on native-sized
 * checkboxes (`<input class="peer size-5">` in the channel-draft rows is the
 * canonical case: 20x20 by design, 12px inherited `text-caption`).
 *
 * The ruler therefore measures value-carrying controls only. Kept DOM-free so
 * it is unit-testable with plain objects.
 */

/** Input types that never show editable text, hence never trigger the iOS zoom. */
export const NON_TEXT_INPUT_TYPES = [
  'checkbox',
  'radio',
  'range',
  'color',
  'file',
  'submit',
  'button',
  'reset',
  'image',
  'hidden',
];

const NON_TEXT = new Set(NON_TEXT_INPUT_TYPES);

/**
 * True when the field is a text-entry control whose font-size must clear the
 * minimum. `type` is read case-insensitively; a missing type is `text`.
 *
 * @param {{ tagName: string, type?: string | null }} field
 */
export function isTextEntryField({ tagName, type }) {
  const tag = String(tagName ?? '').toLowerCase();
  if (tag === 'select' || tag === 'textarea') return true;
  if (tag !== 'input') return false;
  const kind = String(type ?? 'text').trim().toLowerCase() || 'text';
  return !NON_TEXT.has(kind);
}
