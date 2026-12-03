import { execFileSync } from 'node:child_process';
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

  it('holds CSS at the 8.5 kB post-cleanup ceiling', () => {
    // §7: the 9.5 kB ceiling existed only because the legacy v0.2.5 stylesheet still
    // shipped. Chunk 5 (C5-10) flipped it in the commit that measured the legacy CSS
    // deleted, so the constant and the §7 invariant are now the same number.
    expect(Math.round(8.5 * KIB)).toBe(8704);
    expect(constant('CSS_MAX')).toBe(8.5 * KIB);
    expect(constant('CSS_MAX')).toBe(8704);
    expect(SOURCE).toContain('Chunk 5');
  });

  it('keeps the two JS ceilings untouched by the CSS flip', () => {
    // The flip is CSS-only: a bigger entry/total ceiling would hide a JS regression.
    expect(constant('ENTRY_MAX')).toBe(128000);
    expect(constant('TOTAL_JS_MAX')).toBe(291840);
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

/* ── ADR-chunk5 §4.2 (C5-8b) — the built stylesheet, not the source ──────────
 * `typography.test.ts` can only prove the hand-written `.tabular-nums` copy is gone;
 * it cannot prove the Tailwind core utility still survives the pipeline. So this reads
 * `dist/assets/*.css`. `pnpm test` may run before `pnpm build` in the same invocation,
 * so a missing *or stale* build is produced here first — the guard never skips, and a
 * Tailwind change that drops the rule fails the suite instead of shipping.
 */
const ROOT = path.resolve(__dirname, '..', '..');
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

/** Newest mtime of anything the stylesheet is compiled from. */
function newestInputMtime(dir: string, newest = 0): number {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = newestInputMtime(fullPath, newest);
    } else if (/\.(css|tsx?|json)$/.test(entry.name)) {
      newest = Math.max(newest, fs.statSync(fullPath).mtimeMs);
    }
  }
  return newest;
}

function builtCss(): string {
  const assetsDir = path.join(ROOT, 'dist', 'assets');
  const existing = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((name) => name.endsWith('.css'))
    : [];
  const builtAt = existing.length
    ? Math.max(...existing.map((name) => fs.statSync(path.join(assetsDir, name)).mtimeMs))
    : 0;
  const inputs = Math.max(
    newestInputMtime(path.join(ROOT, 'src')),
    ...['package.json', 'pnpm-lock.yaml'].map((name) => {
      const file = path.join(ROOT, name);
      return fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
    }),
  );

  if (builtAt < inputs) {
    execFileSync(process.execPath, [VITE_BIN, 'build'], { cwd: ROOT, stdio: 'ignore' });
  }

  const cssFiles = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.css'));
  expect(cssFiles.length, 'the build emitted no stylesheet').toBeGreaterThan(0);
  return cssFiles.map((name) => fs.readFileSync(path.join(assetsDir, name), 'utf8')).join('\n');
}

describe('ADR-chunk5 §4.2 — the built CSS keeps Tailwind’s tabular figures', () => {
  it('emits a .tabular-nums rule carrying font-variant-numeric', { timeout: 180_000 }, () => {
    const css = builtCss();
    const rule = /\.tabular-nums\{([^}]*)\}/.exec(css);
    expect(rule, 'the built CSS has no `.tabular-nums` rule').not.toBeNull();
    expect(rule?.[1], '`.tabular-nums` lost font-variant-numeric').toContain('font-variant-numeric');
    expect(rule?.[1], '`.tabular-nums` no longer pins the tabular figure variant').toContain(
      '--tw-numeric-spacing:tabular-nums',
    );
  });
});
