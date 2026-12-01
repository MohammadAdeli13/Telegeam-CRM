import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0004 §3.1.1 / §3.1.2 — the palette contract, after the Chunk 1 token-cascade repair.
 *
 * `src/index.css` used to import `styles/tokens.css` and then re-declare `:root` / `.dark`
 * later in the same file, so the v0.2.5 values won for ten names and the v1 palette never
 * shipped. Those ten declarations (and their `@theme inline` mappings) are gone: the
 * colliding rows are now DESIGN_SPEC v1 rows and are asserted against `styles/tokens.css`,
 * while the legacy-exclusive rows are still asserted against `src/index.css`. Both halves
 * keep the original intent — exact declaration form, *measured* fallbacks, no drift back
 * into hand-picked hexes. `tokens-v2.test.ts` owns the full 21-row v1 table; this file owns
 * the cascade boundary (what wins, and from where).
 */

const SRC_DIR = path.resolve(__dirname, '..');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
const TOKENS_CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');

type Mode = 'light' | 'dark';

function extractBlock(css: string, selector: ':root' | '.dark'): string {
  const pattern = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`);
  const match = pattern.exec(css);
  if (!match?.[1]) {
    throw new Error(`stylesheet has no \`${selector}\` block`);
  }
  return match[1];
}

function declarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    const name = match[1];
    const value = match[2];
    if (name && value) {
      result.set(name, value.trim());
    }
  }
  return result;
}

const ROOT = declarations(extractBlock(INDEX_CSS, ':root'));
const DARK = declarations(extractBlock(INDEX_CSS, '.dark'));
const SPEC_ROOT = declarations(extractBlock(TOKENS_CSS, ':root'));
const SPEC_DARK = declarations(extractBlock(TOKENS_CSS, '.dark'));

interface TokenSpec {
  /** CSS custom property name without the leading `--`. */
  token: string;
  /** Telegram theme parameter, without the `--tg-theme-` prefix. */
  tg: string;
  light: string;
  dark: string;
}

/** The ten names that used to collide. They must no longer be declared in index.css. */
const COLLIDING_TOKENS = [
  'background',
  'foreground',
  'muted',
  'muted-foreground',
  'primary',
  'primary-foreground',
  'border',
  'ring',
  'destructive',
  'destructive-foreground',
] as const;

/** ADR-0004 rows that still live in `src/index.css`, with a Telegram source. */
const LEGACY_TELEGRAM_TOKENS: TokenSpec[] = [
  { token: 'surface', tg: 'secondary-bg-color', light: '#ffffff', dark: '#111827' },
  { token: 'surface-elevated', tg: 'section-bg-color', light: '#f1f5f9', dark: '#1e293b' },
];

/** Colliding rows — now DESIGN_SPEC v1 §2 values, declared only in `styles/tokens.css`. */
const SPEC_TELEGRAM_TOKENS: TokenSpec[] = [
  { token: 'background', tg: 'bg-color', light: '#F6F6F7', dark: '#111113' },
  { token: 'foreground', tg: 'text-color', light: '#141416', dark: '#F4F4F5' },
  { token: 'muted', tg: 'section-bg-color', light: '#F1F2F4', dark: '#242429' },
  { token: 'muted-foreground', tg: 'hint-color', light: '#59606E', dark: '#A1A1AA' },
  { token: 'primary', tg: 'button-color', light: '#1A73E8', dark: '#257AFD' },
  { token: 'primary-foreground', tg: 'button-text-color', light: '#FFFFFF', dark: '#FFFFFF' },
  { token: 'border', tg: 'section-separator-color', light: '#E4E5E9', dark: '#2D2D33' },
  { token: 'ring', tg: 'link-color', light: '#1A73E8', dark: '#3B82F6' },
  { token: 'destructive', tg: 'destructive-text-color', light: '#DC2626', dark: '#DC2626' },
];

/** ADR-0004 §3.1.2, "*(static)*" rows that remain legacy-exclusive in `src/index.css`. */
const STATIC_TOKENS: Record<string, { light: string; dark: string }> = {
  secondary: { light: '#e2e8f0', dark: '#1e293b' },
  'secondary-foreground': { light: '#0f172a', dark: '#e2e8f0' },
  'border-strong': { light: '#64748b', dark: '#7c8ba1' },
  success: { light: '#166534', dark: '#4ade80' },
  warning: { light: '#92400e', dark: '#fbbf24' },
};

function blockFor(mode: Mode): Map<string, string> {
  return mode === 'light' ? ROOT : DARK;
}

function specBlockFor(mode: Mode): Map<string, string> {
  return mode === 'light' ? SPEC_ROOT : SPEC_DARK;
}

const TG_VAR_PATTERN = /^var\(\s*--tg-theme-([a-z-]+)\s*,\s*(#[0-9a-fA-F]{3,8})\s*\)$/;

describe('ADR-0004 §3.1 token map', () => {
  describe('cascade boundary (Chunk 1 Part A)', () => {
    it.each(COLLIDING_TOKENS)('does not re-declare --%s in index.css', (token) => {
      // A later declaration here wins over the tokens.css import; that was the bug.
      expect(ROOT.has(token), `index.css :root re-declares --${token}`).toBe(false);
      expect(DARK.has(token), `index.css .dark re-declares --${token}`).toBe(false);
    });

    it.each(COLLIDING_TOKENS.filter((token) => token !== 'destructive-foreground'))(
      'is declared by tokens.css in both modes: --%s',
      (token) => {
        expect(SPEC_ROOT.has(token), `tokens.css :root is missing --${token}`).toBe(true);
        expect(SPEC_DARK.has(token), `tokens.css .dark is missing --${token}`).toBe(true);
      },
    );

    it('leaves the legacy-exclusive names in index.css', () => {
      for (const name of [
        'surface',
        'surface-elevated',
        'secondary',
        'secondary-foreground',
        'border-strong',
        'success',
        'warning',
        'radius',
      ]) {
        expect(ROOT.has(name), `index.css :root lost --${name}`).toBe(true);
      }
      for (const name of [...Object.keys(STATIC_TOKENS), 'surface', 'surface-elevated']) {
        expect(DARK.has(name), `index.css .dark lost --${name}`).toBe(true);
      }
    });
  });

  describe.each(LEGACY_TELEGRAM_TOKENS)('--$token (legacy-exclusive, index.css)', (spec) => {
    it('is declared as var(--tg-theme-*, <fallback>) in :root', () => {
      const value = ROOT.get(spec.token);
      expect(value, `:root is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `:root --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.light);
    });

    it('is declared as var(--tg-theme-*, <fallback>) in .dark', () => {
      const value = DARK.get(spec.token);
      expect(value, `.dark is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `.dark --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.dark);
    });
  });

  describe.each(SPEC_TELEGRAM_TOKENS)('--$token (v1, tokens.css)', (spec) => {
    it('is declared as var(--tg-theme-*, <v1 fallback>) in :root', () => {
      const value = SPEC_ROOT.get(spec.token);
      expect(value, `tokens.css :root is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `tokens.css :root --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.light);
    });

    it('is declared as var(--tg-theme-*, <v1 fallback>) in .dark', () => {
      const value = SPEC_DARK.get(spec.token);
      expect(value, `tokens.css .dark is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `tokens.css .dark --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.dark);
    });
  });

  describe.each(Object.entries(STATIC_TOKENS))('--%s', (token, hexes) => {
    it.each<Mode>(['light', 'dark'])('keeps the documented %s hex', (mode) => {
      const value = blockFor(mode).get(token);
      expect(value, `--${token} is missing in ${mode}`).toBeDefined();
      expect(value).toBe(mode === 'light' ? hexes.light : hexes.dark);
      expect(value?.includes('var('), `--${token} has no Telegram equivalent and must stay static`).toBe(false);
    });
  });

  it('keeps --destructive-foreground static #FFFFFF in tokens.css (both modes)', () => {
    // It collided with the legacy static row (#450a0a in dark); v1 uses white in both modes.
    expect(SPEC_ROOT.get('destructive-foreground')).toBe('#FFFFFF');
    expect(SPEC_DARK.get('destructive-foreground')).toBe('#FFFFFF');
    expect(ROOT.has('destructive-foreground')).toBe(false);
    expect(DARK.has('destructive-foreground')).toBe(false);
  });

  it('declares --radius exactly once, in :root', () => {
    expect(ROOT.get('radius')).toBe('0.75rem');
    expect(DARK.has('radius')).toBe(false);
    expect(SPEC_ROOT.has('radius')).toBe(false);
    expect(SPEC_DARK.has('radius')).toBe(false);
  });

  it('keeps Telegram-sourced values limited to the documented rows', () => {
    // Legacy half: exactly the two rows above take their value from Telegram.
    for (const mode of ['light', 'dark'] as const) {
      const sourced = [...blockFor(mode).entries()]
        .filter(([, value]) => value.includes('--tg-theme-'))
        .map(([token]) => token)
        .sort();
      expect(sourced).toEqual(LEGACY_TELEGRAM_TOKENS.map((spec) => spec.token).sort());
    }

    // v1 half: the colliding rows are Telegram-sourced, the static ones are not.
    for (const mode of ['light', 'dark'] as const) {
      const block = specBlockFor(mode);
      for (const spec of SPEC_TELEGRAM_TOKENS) {
        expect(block.get(spec.token), `tokens.css ${mode} --${spec.token} lost its Telegram source`).toContain(
          '--tg-theme-',
        );
      }
      expect(block.get('destructive-foreground'), '--destructive-foreground must stay static').not.toContain(
        '--tg-theme-',
      );
    }

    // The only separator-sourced token is --border, the documented < 3:1 exception.
    const separatorSourced = SPEC_TELEGRAM_TOKENS.filter((spec) => spec.tg === 'section-separator-color');
    expect(separatorSourced.map((spec) => spec.token)).toEqual(['border']);
  });

  it('maps the surviving legacy tokens into the index.css @theme inline block', () => {
    expect(INDEX_CSS).toMatch(/@theme\s+inline\s*\{([^}]*)\}/);
    const theme = /@theme\s+inline\s*\{([^}]*)\}/.exec(INDEX_CSS)?.[1] ?? '';

    expect(theme).toContain('--color-surface: var(--surface);');
    expect(theme).toContain('--color-surface-elevated: var(--surface-elevated);');
    expect(theme).toContain('--color-border-strong: var(--border-strong);');
    expect(theme).toContain('--radius-lg: var(--radius);');

    for (const token of [...Object.keys(STATIC_TOKENS).filter((name) => name !== 'border-strong')]) {
      expect(theme, `@theme inline is missing --color-${token}`).toContain(`--color-${token}: var(--${token});`);
    }

    // …and stops mapping the names tokens.css now owns (a re-add re-opens the cascade bug).
    for (const token of COLLIDING_TOKENS) {
      expect(theme, `index.css @theme inline re-maps --color-${token}`).not.toMatch(
        new RegExp(`--color-${token}:\\s*var\\(--${token}\\);`),
      );
    }
  });

  it('maps every v1 colour token into the tokens.css @theme inline block', () => {
    const theme = /@theme\s+inline\s*\{([^}]*)\}/.exec(TOKENS_CSS)?.[1] ?? '';
    for (const spec of SPEC_TELEGRAM_TOKENS) {
      expect(theme, `tokens.css @theme inline is missing --color-${spec.token}`).toMatch(
        new RegExp(`--color-${spec.token}:\\s*var\\(--${spec.token}\\);`),
      );
    }
    expect(theme).toMatch(/--color-destructive-foreground:\s*var\(--destructive-foreground\);/);
  });

  it('keeps the global base rules that components rely on', () => {
    expect(INDEX_CSS).toContain('border-color: var(--border);');
    expect(INDEX_CSS).toContain('outline: 2px solid var(--ring);');
    expect(INDEX_CSS).toContain('--muted-foreground');
    expect(TOKENS_CSS).toContain('--muted-foreground');
  });
});

/* ── ADR-0004 §3.1.2 — measured contrast contract (V-1) ───────────────────
 * Every ratio is recomputed from the *winning* declaration after the cascade
 * repair: the legacy block when it still declares the name, otherwise
 * `styles/tokens.css`. A hex edit that quietly drops a label below 4.5:1 (or an
 * interactive boundary below 3:1) fails here instead of shipping. `--border`
 * stays the single allow-listed exception, plus the one recorded v1 debt below.
 */

function parseHex(hex: string): [number, number, number] {
  const value = hex.trim().replace('#', '');
  const expanded = value.length === 3 ? value.split('').map((c) => `${c}${c}`).join('') : value;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`not a 6-digit hex colour: ${hex}`);
  }
  return [
    Number.parseInt(expanded.slice(0, 2), 16),
    Number.parseInt(expanded.slice(2, 4), 16),
    Number.parseInt(expanded.slice(4, 6), 16),
  ];
}

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB relative luminance, WCAG 2.1 §relative-luminance. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

/** WCAG 2.1 contrast ratio — (L1 + 0.05) / (L2 + 0.05), lightest first. */
function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** `bg-<token>/10` — the alert-box tint the ADR measures, blended over a base surface. */
function blendOver(base: string, overlay: string, alpha: number): [number, number, number] {
  const [br, bg, bb] = parseHex(base);
  const [or, og, ob] = parseHex(overlay);
  const mix = (b: number, o: number) => Math.round(o * alpha + b * (1 - alpha));
  return [mix(br, or), mix(bg, og), mix(bb, ob)];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/** The declaration that actually wins for a mode after the cascade repair. */
function winningDeclaration(mode: Mode, token: string): string {
  const legacy = blockFor(mode).get(token);
  if (legacy) return legacy;
  const spec = specBlockFor(mode).get(token);
  if (spec) return spec;
  throw new Error(`neither index.css nor tokens.css declares --${token} in ${mode}`);
}

/** The hex a mode actually falls back to: the second argument of `var(--tg-theme-*, #hex)`, or a static hex. */
function cssFallback(mode: Mode, token: string): string {
  const declaration = winningDeclaration(mode, token);
  const telegram = /var\(\s*--tg-theme-[a-z-]+\s*,\s*(#[0-9a-fA-F]{6})\s*\)/.exec(declaration);
  return telegram?.[1] ?? declaration.trim();
}

interface ContrastPair {
  fg: string;
  bg: string;
  /** ADR §3.1.2 light-mode ratio, or `null` where the recorded figure is stale. */
  light: number | null;
  dark: number | null;
}

/**
 * Normal text pairs (WCAG AA ≥ 4.5:1). Values recomputed for the post-repair
 * cascade: `foreground`, `muted(-foreground)`, `destructive-foreground` now come
 * from tokens.css; `surface` / `surface-elevated` / `secondary` stay legacy.
 */
const TEXT_PAIRS: ContrastPair[] = [
  { fg: 'foreground', bg: 'background', light: 17.04, dark: 17.16 },
  { fg: 'foreground', bg: 'surface', light: 18.4, dark: 16.14 },
  { fg: 'foreground', bg: 'surface-elevated', light: 16.79, dark: 13.31 },
  { fg: 'muted-foreground', bg: 'background', light: 5.85, dark: 7.36 },
  { fg: 'muted-foreground', bg: 'surface', light: 6.32, dark: 6.92 },
  { fg: 'muted-foreground', bg: 'surface-elevated', light: 5.77, dark: 5.71 },
  { fg: 'primary-foreground', bg: 'primary', light: 4.51, dark: 3.98 },
  { fg: 'destructive-foreground', bg: 'destructive', light: 4.83, dark: 4.83 },
  { fg: 'foreground', bg: 'muted', light: 16.42, dark: 14.05 },
  { fg: 'secondary-foreground', bg: 'secondary', light: 14.48, dark: 11.87 },
  { fg: 'success', bg: 'surface', light: 7.13, dark: 10.18 },
  { fg: 'warning', bg: 'surface', light: 7.09, dark: 10.63 },
];

/**
 * Recorded contrast debt in the frozen v1 palette. Keyed by pair label and mode;
 * the value is the measured ratio. Every entry must still be *below* the WCAG
 * floor: if the spec hex changes and the pair clears 4.5:1, this test fails and
 * the entry must be deleted. One entry today (see STATUS.md 2026-12-01T11:16Z).
 */
const TEXT_BELOW_4_5_ALLOWED: Record<string, Partial<Record<Mode, number>>> = {
  '--primary-foreground on --primary': { dark: 3.98 },
};

/**
 * DESIGN_SPEC §2 scopes these tokens as accents / solid fills / icon-and-border
 * strokes — never as error or body text (`--destructive` text uses
 * `--destructive-soft-foreground`; `--primary` text is KPI/record-ID/large-text
 * only). The gate for that role is WCAG 1.4.11 non-text ≥ 3:1.
 */
const ACCENT_PAIRS: ContrastPair[] = [
  { fg: 'primary', bg: 'background', light: 4.17, dark: 4.74 },
  { fg: 'primary', bg: 'surface', light: 4.51, dark: 4.46 },
  { fg: 'destructive', bg: 'background', light: 4.47, dark: 3.91 },
  { fg: 'destructive', bg: 'surface', light: 4.83, dark: 3.67 },
];

/** ADR-0004 §3.1.2 — alert text on a 10 % tint of its own token over `--surface` (also ≥ 4.5:1). */
const TINT_PAIRS: ContrastPair[] = [
  // `--destructive` tint is deliberately absent: v1 made it solid-fill-only and moved
  // error text to `--destructive-soft-foreground` on `--destructive-soft`
  // (5.30:1 light / 8.51:1 dark), already asserted in `tokens-v2.test.ts`.
  { fg: 'success', bg: 'surface', light: 6.14, dark: 8.37 },
  { fg: 'warning', bg: 'surface', light: 6.08, dark: 8.76 },
];

/** ADR-0004 §3.1.2 — non-text boundaries (WCAG 1.4.11 ≥ 3:1). */
const NON_TEXT_PAIRS: ContrastPair[] = [
  { fg: 'border-strong', bg: 'background', light: 4.41, dark: 5.45 },
  { fg: 'border-strong', bg: 'surface', light: 4.76, dark: 5.12 },
  { fg: 'ring', bg: 'background', light: 4.17, dark: 5.13 },
  { fg: 'ring', bg: 'surface', light: 4.51, dark: 4.82 },
];

const MODES: Mode[] = ['light', 'dark'];

describe('ADR-0004 §3.1.2 measured contrast ratios (V-1, post-cascade)', () => {
  it('reproduces the ADR luminance helper on known reference pairs', () => {
    // Sanity anchors: white/black is 21:1 and a pair with itself is 1:1.
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(contrastRatio('#64748b', '#64748b')).toBeCloseTo(1, 5);
  });

  describe.each(TEXT_PAIRS.map((pair) => [`--${pair.fg} on --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 4.5:1 in %s and matches the recorded ratio', (mode) => {
      const ratio = contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg));
      const documented = mode === 'light' ? pair.light : pair.dark;
      const allowed = TEXT_BELOW_4_5_ALLOWED[label]?.[mode];

      expect(documented, `${label} (${mode}) has no documented ratio`).not.toBeNull();
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, the contract records ${documented}`,
      ).toBeLessThanOrEqual(0.01);

      if (allowed !== undefined) {
        expect(allowed, `${label} (${mode}) allow-list entry drifted`).toBeCloseTo(ratio, 2);
        expect(ratio, `${label} (${mode}) now clears 4.5:1 — delete its TEXT_BELOW_4_5_ALLOWED entry`).toBeLessThan(4.5);
        return;
      }
      expect(ratio, `${label} (${mode}) must reach 4.5:1`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it('records exactly one contrast debt, and it is the frozen v1 primary pair', () => {
    expect(Object.keys(TEXT_BELOW_4_5_ALLOWED)).toEqual(['--primary-foreground on --primary']);
    expect(Object.keys(TEXT_BELOW_4_5_ALLOWED['--primary-foreground on --primary'] ?? {})).toEqual(['dark']);
  });

  describe.each(ACCENT_PAIRS.map((pair) => [`--${pair.fg} as accent on --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 3:1 in %s and matches the recorded ratio', (mode) => {
      const ratio = contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg));
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 3:1`).toBeGreaterThanOrEqual(3);
      expect(documented, `${label} (${mode}) has no documented ratio`).not.toBeNull();
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, the contract records ${documented}`,
      ).toBeLessThanOrEqual(0.01);
    });
  });

  describe.each(TINT_PAIRS.map((pair) => [`--${pair.fg} on --${pair.fg}/10 over --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 4.5:1 in %s and matches the recorded ratio', (mode) => {
      const tint = toHex(blendOver(cssFallback(mode, pair.bg), cssFallback(mode, pair.fg), 0.1));
      const ratio = contrastRatio(cssFallback(mode, pair.fg), tint);
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 4.5:1`).toBeGreaterThanOrEqual(4.5);
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, the contract records ${documented}`,
      ).toBeLessThanOrEqual(0.01);
    });
  });

  describe.each(NON_TEXT_PAIRS.map((pair) => [`--${pair.fg} against --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 3:1 in %s and matches the recorded ratio', (mode) => {
      const ratio = contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg));
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 3:1`).toBeGreaterThanOrEqual(3);
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, the contract records ${documented}`,
      ).toBeLessThanOrEqual(0.01);
    });
  });

  it('keeps --border as the single allow-listed contrast exception', () => {
    // The allow list is intentionally a one-element constant: adding a token here
    // is a design decision that must go through the ADR first.
    const ALLOW_LISTED_BELOW_THRESHOLD = ['border'];
    expect(ALLOW_LISTED_BELOW_THRESHOLD).toEqual(['border']);

    for (const mode of MODES) {
      const borderOnBackground = contrastRatio(cssFallback(mode, 'border'), cssFallback(mode, 'background'));
      expect(borderOnBackground, `--border (${mode}) is documented as a decorative <3:1 separator`).toBeLessThan(3);
      expect(
        Math.abs(borderOnBackground - (mode === 'light' ? 1.17 : 1.38)),
        `--border vs --background (${mode}) must stay at the v1 figure`,
      ).toBeLessThanOrEqual(0.01);
    }

    // Nothing outside the allow list (and the one recorded v1 debt) may sit below its WCAG threshold.
    const belowThreshold: string[] = [];
    for (const mode of MODES) {
      for (const pair of TEXT_PAIRS) {
        if (contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg)) < 4.5) {
          const label = `--${pair.fg} on --${pair.bg}`;
          if (TEXT_BELOW_4_5_ALLOWED[label]?.[mode] === undefined) {
            belowThreshold.push(`${label} (${mode})`);
          }
        }
      }
      for (const pair of ACCENT_PAIRS) {
        if (contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg)) < 3) {
          belowThreshold.push(`${pair.fg} accent on ${pair.bg} (${mode})`);
        }
      }
      for (const pair of NON_TEXT_PAIRS) {
        if (contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg)) < 3) {
          belowThreshold.push(`${pair.fg} against ${pair.bg} (${mode})`);
        }
      }
      for (const pair of TINT_PAIRS) {
        const tint = toHex(blendOver(cssFallback(mode, pair.bg), cssFallback(mode, pair.fg), 0.1));
        if (contrastRatio(cssFallback(mode, pair.fg), tint) < 4.5) {
          belowThreshold.push(`${pair.fg} on ${pair.fg}/10 (${mode})`);
        }
      }
    }
    expect(belowThreshold, 'only --border (and the recorded primary dark debt) may fall below threshold').toEqual([]);
  });
});
