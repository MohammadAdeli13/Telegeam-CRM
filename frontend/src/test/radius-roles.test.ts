import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * L-2 — the §4 radius roles are the only radius vocabulary for control and card
 * surfaces. `rounded-control` (0.75rem) and `rounded-card` (1rem) resolve to the
 * exact pixel values of the legacy 12px / 16px steps, so the sweep that renamed
 * the call sites is a rename with zero pixel drift — and the way to keep it that
 * way is to refuse the legacy names anywhere in the tree.
 *
 * Two layers, because they fail differently:
 *  1. a source scan (a new call site can be typed by hand tomorrow), and
 *  2. the built stylesheet (Tailwind could drop the role utility while the
 *     source still reads correctly — the class is generated, not declared).
 *
 * The legacy tokens are assembled at runtime on purpose: this file must not be
 * the one occurrence it is looking for.
 */

const SRC = path.resolve(__dirname, '..');
const SOURCE_EXT = /\.(?:ts|tsx|css)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist']);

const XL = ['x', 'l'].join('');
const CARD_2XL = ['2', 'x', 'l'].join('');

/** The 12px step, now spelled `rounded-control`. */
const LEGACY_CONTROL = ['rounded', XL].join('-');
/** The 16px step, now spelled `rounded-card`. */
const LEGACY_CARD = ['rounded', CARD_2XL].join('-');

const LEGACY_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: LEGACY_CONTROL, pattern: new RegExp(`\\b${LEGACY_CONTROL}\\b`) },
  { label: LEGACY_CARD, pattern: new RegExp(`\\b${LEGACY_CARD}\\b`) },
  // The directional form (`rounded-t-…`, `rounded-b-…`, `rounded-s-…`).
  { label: `${LEGACY_CARD} (directional)`, pattern: new RegExp(`rounded-[a-z]+-${CARD_2XL}\\b`) },
];

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (SOURCE_EXT.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe('L-2 — radius roles, zero legacy steps in the source tree', () => {
  it('keeps every control/card surface on rounded-control and rounded-card', () => {
    const offenders: string[] = [];
    const files = walk(SRC);

    // Positive floor: an empty walk would make `offenders` empty and pass vacuously.
    expect(files.length, 'the source scan found almost nothing — check SRC/SKIP_DIRS').toBeGreaterThan(
      100,
    );
    expect(
      files.some((file) => file.endsWith(path.join('shared', 'ui', 'button.tsx'))),
      'the walk never reached a known file',
    ).toBe(true);

    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const hit = LEGACY_PATTERNS.find(({ pattern }) => pattern.test(line));
        if (hit) {
          offenders.push(`${path.relative(SRC, file)}:${index + 1} [${hit.label}] ${line.trim()}`);
        }
      });
    }

    expect(offenders, 'the §4 radius sweep left legacy classes behind').toEqual([]);
  });
});

describe('L-2 — the built stylesheet carries the roles and no legacy step', () => {
  it('emits .rounded-control and .rounded-card with the §4 pixel values', { timeout: 180_000 }, () => {
    const css = builtCss();

    expect(css, 'the build emitted no `.rounded-control` utility').toMatch(
      /\.rounded-control\{[^}]*border-radius:\.75rem/,
    );
    expect(css, 'the build emitted no `.rounded-card` utility').toMatch(
      /\.rounded-card\{[^}]*border-radius:1rem/,
    );
  });

  it('ships no legacy control/card rule', { timeout: 180_000 }, () => {
    const css = builtCss();

    for (const name of [LEGACY_CONTROL, LEGACY_CARD]) {
      expect(css, `the build still emits a \`.${name}\` rule`).not.toContain(`.${name}{`);
    }
    // Directional legacy rules (`.rounded-t-…`) use the same 16px step.
    expect(css, 'the build still emits a directional legacy card rule').not.toMatch(
      new RegExp(`\\.rounded-[a-z]+-${CARD_2XL}\\{`),
    );
  });
});
