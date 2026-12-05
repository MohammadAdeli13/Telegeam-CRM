import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * ADR-chunk5 §4.2 L4 step 3 / C5-8b — the bridge is gone, and it stays gone.
 *
 * Wave A replaced the deleted v0.2.5 layer with a bridge: eight legacy names
 * declared as `var(<DESIGN_SPEC token>)` aliases, seven `@theme inline` colour
 * mappings, `--radius-lg` and the four `.type-*` classes. Wave B swept their 97
 * call sites onto the v1 names and deleted the bridge, so this file asserts the
 * *absence* of every one of those names — in the token layer, in the theme
 * mappings and in every shipped class string — plus the four §3 type roles that
 * took the `.type-*` call sites over. A re-introduced alias keeps rendering (it
 * resolves through the old chain) and would silently re-open the cascade bug
 * Chunk 1 closed, which is exactly what these assertions refuse.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');

function declarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    if (match[1] && match[2]) result.set(match[1], match[2].trim());
  }
  return result;
}

function blockAfter(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(TOKENS_CSS);
  if (!match?.[1]) throw new Error(`tokens.css has no \`${selector}\` block`);
  return match[1];
}

const LIGHT = declarations(blockAfter(':root'));
const DARK = declarations(blockAfter('.dark'));

/** The eight legacy-exclusive custom properties the wave-A bridge aliased. */
const LEGACY_PROPERTIES = [
  'surface',
  'surface-elevated',
  'secondary',
  'secondary-foreground',
  'border-strong',
  'success',
  'warning',
  'radius',
];

/** The seven legacy `@theme inline` colour mappings. `--radius-lg` is deliberately
 *  NOT here: D-C5-7 deleted it in the same wave that renamed the 49 `rounded-lg`
 *  call sites to `rounded-control`, so its absence is pinned separately below. */
const LEGACY_THEME_KEYS = [
  'color-surface',
  'color-surface-elevated',
  'color-secondary',
  'color-secondary-foreground',
  'color-border-strong',
  'color-success',
  'color-warning',
];

/** Every legacy class token wave B swept, as it appeared in a class string. */
const LEGACY_CLASS_TOKENS = [
  'type-display',
  'type-title',
  'type-body',
  'type-caption',
  'bg-surface-elevated',
  'bg-surface',
  'text-secondary-foreground',
  'bg-secondary',
  'bg-success',
  'bg-warning',
  'text-success',
  'text-warning',
  'border-success',
  'border-warning',
  'border-border-strong',
];

function walk(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === 'types' || entry.name === 'locales') continue;
      results.push(...walk(fullPath));
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('the wave-A bridge is deleted (C5-8b)', () => {
  it('declares none of the eight legacy names, in either mode', () => {
    for (const name of LEGACY_PROPERTIES) {
      expect(LIGHT.has(name), `tokens.css :root re-declares --${name}`).toBe(false);
      expect(DARK.has(name), `tokens.css .dark re-declares --${name}`).toBe(false);
    }
  });

  it('has exactly one :root block and one .dark block left', () => {
    expect(TOKENS_CSS.match(/(?:^|\n):root\s*\{/g) ?? []).toHaveLength(1);
    expect(TOKENS_CSS.match(/(?:^|\n)\.dark\s*\{/g) ?? []).toHaveLength(1);
  });

  it('drops the legacy @theme mappings and the .type-* classes', () => {
    for (const key of LEGACY_THEME_KEYS) {
      expect(TOKENS_CSS, `@theme still maps --${key}`).not.toMatch(new RegExp(`--${key}\\s*:`));
    }
    expect(TOKENS_CSS).not.toMatch(/\.type-(display|title|body|caption)\s*\{/);
    expect(TOKENS_CSS).not.toContain('@layer components');
    expect(INDEX_CSS).not.toMatch(/\.type-(display|title|body|caption)\s*\{/);
  });

  it('keeps the DESIGN_SPEC tokens the aliases pointed at', () => {
    // The sweep is only lossless if every alias target still exists.
    for (const token of ['card', 'muted', 'foreground', 'input', 'success-foreground', 'warning-foreground']) {
      expect(LIGHT.has(token), `--${token} disappeared with the bridge`).toBe(true);
    }
    expect(TOKENS_CSS).toContain('--radius-control: 0.75rem;');
    // D-C5-7: the last bridge mapping is gone with the class-name sweep.
    expect(TOKENS_CSS).not.toMatch(/--radius-lg\s*:/);
  });

  it('still emits the two radius utilities the sweep targets', { timeout: 180_000 }, () => {
    const css = builtCss();
    expect(css, 'the build emitted no `.rounded-control` utility').toMatch(
      /\.rounded-control\{[^}]*border-radius:\.75rem/,
    );
    expect(css, 'the build emitted no `.rounded-card` utility').toMatch(
      /\.rounded-card\{[^}]*border-radius:1rem/,
    );
  });

  it('ships no legacy class token in any source file', () => {
    // Class strings only: the sweep rewrote them, so a hit here means an alias had to
    // survive — the one thing that stops the bridge from being dead weight.
    const pattern = new RegExp(
      `(?<![\\w-])(?:${LEGACY_CLASS_TOKENS.map((token) => token.replace(/[-]/g, '\\-')).join('|')})(?![\\w-])`,
    );
    const violations = walk(SRC_DIR)
      .filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_DIR, file));

    expect(violations).toEqual([]);
  });
});

describe('the tokens the sweep now renders keep their WCAG floors', () => {
  // Retired from the bridge file, re-pointed at the successor tokens: the sweep sends
  // every `bg-surface-elevated` call site to `bg-muted`, every `text-success` /
  // `text-warning` to the -foreground tokens, every `bg-success/10` tint to the
  // pre-mixed `-soft` token and every `border-strong` to `--input`. Same floors, the
  // literals the browser actually gets when Telegram supplies no theme param.
  function channel(value: number): number {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  function luminance(hex: string): number {
    const clean = hex.replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) throw new Error(`not a #RRGGBB literal: ${hex}`);
    return (
      0.2126 * channel(Number.parseInt(clean.slice(0, 2), 16)) +
      0.7152 * channel(Number.parseInt(clean.slice(2, 4), 16)) +
      0.0722 * channel(Number.parseInt(clean.slice(4, 6), 16))
    );
  }

  function contrast(a: string, b: string): number {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /**
   * Resolves a declared token to an opaque literal. Opaque rows return their hex;
   * an alpha tint (the dark `-soft` rows) is composited over `--card` — the
   * surface those pills/banners are drawn on — exactly as `tokens-v2.test.ts`
   * does, so a re-tuned alpha still has to clear the floor.
   */
  function literal(mode: 'light' | 'dark', name: string, surface = 'card'): string {
    const value = (mode === 'light' ? LIGHT : DARK).get(name);
    if (!value) throw new Error(`tokens.css declares no --${name}`);
    const hex = /#[0-9a-fA-F]{6}/.exec(value);
    if (hex) return hex[0];

    const tint = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/i.exec(value.trim());
    if (!tint) throw new Error(`--${name} is neither a #RRGGBB literal nor an rgba() tint: ${value}`);
    const base = literal(mode, surface);
    const baseChannel = (index: number) => Number.parseInt(base.slice(1 + index * 2, 3 + index * 2), 16);
    const alpha = Number.parseFloat(tint[4] ?? '');
    const mixed = [1, 2, 3].map((position) =>
      Math.round(
        alpha * Number.parseInt(tint[position] ?? '', 10) + (1 - alpha) * baseChannel(position - 1),
      ),
    );
    return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  }

  const PAIRS: Array<[fg: string, bg: string, floor: number, label: string]> = [
    ['foreground', 'card', 4.5, 'text on bg-card (was bg-surface)'],
    ['foreground', 'muted', 4.5, 'text on bg-muted (was bg-surface-elevated)'],
    ['foreground', 'background', 4.5, 'text on --background'],
    ['success-foreground', 'success-soft', 4.5, 'text-success-foreground on bg-success-soft'],
    ['warning-foreground', 'warning-soft', 4.5, 'text-warning-foreground on bg-warning-soft'],
    ['input', 'card', 3, 'border-input boundary on bg-card'],
    ['input', 'background', 3, 'border-input boundary on --background'],
  ];

  it.each(PAIRS.map((pair) => [pair[3], pair] as const))('%s', (_label, [fg, bg, floor, label]) => {
    for (const mode of ['light', 'dark'] as const) {
      const ratio = contrast(literal(mode, fg), literal(mode, bg));
      expect(ratio, `${label} (${mode}) must clear ${floor}:1`).toBeGreaterThanOrEqual(floor);
    }
  });
});

describe('the four §3 type roles replaced the legacy .type-* classes', () => {
  /** [role, size, line-height, weight] — DESIGN_SPEC §3. */
  const ROLES: Array<[string, string, string, string]> = [
    ['page-title', '1.375rem', '1.3', '700'],
    ['section-title', '1.125rem', '1.35', '600'],
    ['body', '0.875rem', '1.65', '400'],
    ['caption', '0.75rem', '1.4', '500'],
  ];

  it.each(ROLES)('text-%s resolves to %s / %s / %s', (role, size, lineHeight, weight) => {
    expect(TOKENS_CSS).toContain(`--text-${role}: ${size};`);
    expect(TOKENS_CSS).toContain(`--text-${role}--line-height: ${lineHeight};`);
    expect(TOKENS_CSS).toContain(`--text-${role}--font-weight: ${weight};`);
  });

  it('maps the legacy steps onto the roles with the intended metric change', () => {
    // Documented migration deltas: the old `.type-caption` was 0.8125rem/1.6/500 and
    // `.type-body` 1rem/1.7/400, so both shrink by 1/16 rem. The ADR calls this out —
    // asserting it keeps the change from being mistaken for drift.
    expect(TOKENS_CSS).toContain('--text-caption: 0.75rem;');
    expect(TOKENS_CSS).toContain('--text-body: 0.875rem;');
    expect(TOKENS_CSS).not.toContain('--text-caption: 0.8125rem;');
    expect(TOKENS_CSS).not.toContain('--text-body: 1rem;');
  });
});
