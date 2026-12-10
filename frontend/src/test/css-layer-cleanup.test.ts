import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * C5-A2 / C5-A3 — the CSS entry after the v0.2.5 stylesheet was deleted.
 *
 * `src/index.css` is now a shell: Tailwind, the two content-scan exclusions, the
 * token import, `@layer base` element defaults and four global helpers. Every
 * custom property — palette, radius roles, type roles and the eight Chunk 5
 * bridge aliases — lives in `src/styles/tokens.css`. These assertions fail if a
 * later edit re-introduces a declaration here, which is the one failure mode
 * that silently re-opens the cascade bug Chunk 1 fixed.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
const TOKENS_CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');

/** The eight legacy-exclusive names the wave-A bridge declared (C5-8b deletes them). */
const LEGACY_ALIAS_NAMES = [
  'surface',
  'surface-elevated',
  'secondary',
  'secondary-foreground',
  'border-strong',
  'success',
  'warning',
  'radius',
];

describe('index.css carries no token declarations (C5-A2)', () => {
  it('has no legacy :root or .dark block', () => {
    expect(INDEX_CSS).not.toMatch(/(^|\n)\s*:root\s*\{/);
    expect(INDEX_CSS).not.toMatch(/(^|\n)\s*\.dark\s*\{/);
  });

  it('has no @theme block and no .type-* rule', () => {
    expect(INDEX_CSS).not.toMatch(/@theme/);
    expect(INDEX_CSS).not.toMatch(/\.type-(display|title|body|caption)\s*\{/);
    expect(INDEX_CSS).not.toContain('@layer components');
  });

  it('declares no custom property at all', () => {
    expect(INDEX_CSS).not.toMatch(/--[a-z][a-z0-9-]*\s*:\s*(?!var)/);
  });

  it('carries no colour literal', () => {
    expect(INDEX_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(INDEX_CSS).not.toMatch(/\b(rgb|hsl|oklch)\(/);
  });
});

describe('index.css keeps the shell it still owns', () => {
  it('loads Tailwind first, excludes the non-shipped sources and imports the tokens', () => {
    expect(INDEX_CSS.split('\n')[0]).toBe('@import "tailwindcss";');
    expect(INDEX_CSS).toContain('@source not "./test";');
    expect(INDEX_CSS).toContain('@source not "../scripts";');
    expect(INDEX_CSS).toContain("@import './styles/tokens.css';");
  });

  it('keeps the @layer base element defaults components rely on', () => {
    const base = /@layer\s+base\s*\{([\s\S]*?)\n\}/.exec(INDEX_CSS)?.[1] ?? '';
    expect(base).toContain('border-color: var(--border);');
    expect(base).toContain('background-color: var(--background);');
    expect(base).toContain('color: var(--foreground);');
    expect(base).toContain('font-size: 16px;');
    expect(base).toContain('outline: 2px solid var(--ring);');
    expect(base).toContain("html[lang='fa']");
  });

  it('keeps the three global helpers and the reduced-motion reset', () => {
    // `tabular-nums` is Tailwind's core utility now (C5-8b): the hand-written copy
    // here was the last local declaration and is asserted gone above.
    // v0.3.0-b6: the helpers delegate to the `--app-safe-*` tokens; the physical
    // `env()` fallbacks now live once, in `tokens.css` (`telegram-safe-area.test.ts`).
    expect(INDEX_CSS).toContain('.safe-top');
    expect(INDEX_CSS).toContain('padding-top: var(--app-safe-top);');
    expect(INDEX_CSS).toContain('.safe-bottom');
    expect(INDEX_CSS).toContain('padding-bottom: max(0.5rem, var(--app-safe-bottom));');
    expect(INDEX_CSS).toContain('.safe-x');
    expect(INDEX_CSS).toContain('.no-scrollbar');
    expect(INDEX_CSS).toContain('prefers-reduced-motion: reduce');
  });
});

describe('the deleted legacy layer is gone from both stylesheets (C5-8b)', () => {
  it('tokens.css keeps the palette and the two mode blocks', () => {
    expect(TOKENS_CSS).toMatch(/(^|\n):root\s*\{/);
    expect(TOKENS_CSS).toMatch(/(^|\n)\.dark\s*\{/);
    expect(TOKENS_CSS).toContain('--card:');
  });

  it('tokens.css carries no legacy alias (the wave-A bridge is deleted)', () => {
    // One `:root` block only: the second one that held the eight aliases is gone, so a
    // re-introduced alias shows up as an extra block or as one of these names.
    expect(TOKENS_CSS.match(/(?:^|\n):root\s*\{/g) ?? []).toHaveLength(1);
    for (const name of LEGACY_ALIAS_NAMES) {
      expect(TOKENS_CSS, `tokens.css re-declares --${name}`).not.toMatch(
        new RegExp(`(?:^|\\n)\\s*--${name}\\s*:`),
      );
    }
    expect(TOKENS_CSS).not.toMatch(/--color-(surface|surface-elevated|secondary|secondary-foreground|border-strong|success|warning)\s*:/);
    // D-C5-7: the last bridge remnant is gone too — every `rounded-lg` call site now
    // says `rounded-control`, so a `--radius-lg` mapping cannot come back.
    expect(TOKENS_CSS).not.toMatch(/--radius-lg\s*:/);
  });

  it('emits both radius utilities after dropping the --radius-lg bridge', { timeout: 180_000 }, () => {
    // Absence alone pins nothing: this proves the migrated class names are actually
    // generated by the Tailwind pipeline (and resolve to the §4 role tokens).
    expect(TOKENS_CSS).not.toMatch(/--radius-lg\s*:/);
    const css = builtCss();
    expect(css, 'the build emitted no `.rounded-control` utility').toMatch(
      /\.rounded-control\{[^}]*border-radius:\.75rem/,
    );
    expect(css, 'the build emitted no `.rounded-card` utility').toMatch(
      /\.rounded-card\{[^}]*border-radius:1rem/,
    );
  });

  it('index.css carries no .type-* class and no hand-written .tabular-nums rule', () => {
    expect(INDEX_CSS).not.toMatch(/\.type-(display|title|body|caption)\s*\{/);
    expect(INDEX_CSS).not.toContain('@layer components');
    expect(INDEX_CSS).not.toMatch(/\.tabular-nums\s*\{/);
  });

  it('tokens.css is the only stylesheet that may hold colour literals', () => {
    expect(TOKENS_CSS).toMatch(/#[0-9a-fA-F]{6}/);
    expect(INDEX_CSS).not.toMatch(/#[0-9a-fA-F]{6}/);
  });

  it('no route still imports the deleted legacy block by name', () => {
    // Guard against a second entry point re-declaring the v0.2.5 palette.
    const cssFiles = fs
      .readdirSync(SRC_DIR)
      .filter((name) => name.endsWith('.css'))
      .map((name) => ({ name, body: fs.readFileSync(path.join(SRC_DIR, name), 'utf8') }));
    expect(cssFiles.map((file) => file.name)).toEqual(['index.css']);
  });
});
