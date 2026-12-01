import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * DESIGN_SPEC §7 — the bundle ceilings as a reviewable diff.
 *
 * The script is dependency-free Node ESM, so this test reads its source instead of
 * importing it (importing would execute the CLI). The point is not to re-implement
 * the gate: it is to make a ceiling change show up as a *test* diff. Chunk 5 must
 * flip `CSS_MAX` from 9,728 B (migration) to 8,704 B (post-cleanup) in the same
 * change that deletes the legacy CSS — a silent raise/revert is what this forbids.
 */

const SCRIPT_PATH = path.resolve(__dirname, '..', '..', 'scripts', 'check-bundle-budget.mjs');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function constant(name: string): number {
  const match = new RegExp(`export const ${name}\\s*=\\s*([0-9_]+)\\s*;`).exec(SOURCE);
  if (!match?.[1]) throw new Error(`check-bundle-budget.mjs declares no \`export const ${name}\``);
  return Number(match[1].replaceAll('_', ''));
}

/** DESIGN_SPEC §7 quotes kB; the gate counts bytes, so the constants must be exact. */
const KIB = 1024;

describe('DESIGN_SPEC §7 bundle budget constants', () => {
  it('pins the entry ceiling to 125 kB', () => {
    expect(constant('ENTRY_MAX')).toBe(125 * KIB);
    expect(constant('ENTRY_MAX')).toBe(128000);
  });

  it('pins the total-JS ceiling to 285 kB', () => {
    expect(constant('TOTAL_JS_MAX')).toBe(285 * KIB);
    expect(constant('TOTAL_JS_MAX')).toBe(291840);
  });

  it('holds CSS at the 9.5 kB migration ceiling', () => {
    expect(constant('CSS_MAX')).toBe(9.5 * KIB);
    expect(constant('CSS_MAX')).toBe(9728);
  });

  it('keeps the Chunk 5 target one visible edit away (8.5 kB = 8,704 B)', () => {
    // §7: the 9.5 kB ceiling exists only because the legacy v0.2.5 stylesheet still
    // ships. At the end of the rebuild CSS_MAX must be 8,704 B. While the migration
    // is in progress CSS_MAX stays above it, and this test documents the exact flip.
    const chunk5Ceiling = Math.round(8.5 * KIB);
    expect(chunk5Ceiling).toBe(8704);
    expect(constant('CSS_MAX')).toBeGreaterThan(chunk5Ceiling);
    expect(SOURCE).toContain('Chunk 5');
  });

  it('is wired to the `bundle:check` package script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['bundle:check']).toBe('node scripts/check-bundle-budget.mjs');
  });

  it('exits non-zero when a bundle is over budget', () => {
    // The gate must be a real gate: the failure path is textually present and the
    // ceilings are read from the same constants the CLI compares against.
    expect(SOURCE).toMatch(/process\.exit\(1\)/);
    expect(SOURCE).toContain('over its');
    expect(SOURCE).toContain('process.exit(0)');
  });
});
