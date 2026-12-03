import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * DESIGN_SPEC v1 §2/§3/§4 — `src/styles/tokens.css` contract.
 *
 * A source scan, not a jsdom layout assertion. Chunk 5 deleted the v0.2.5
 * `:root`/`.dark`/`@theme inline` blocks from `src/index.css` (ADR-chunk5 §5.3),
 * so `tokens.css` is now the only stylesheet that declares custom properties and
 * these rows are the ones every screen resolves. The wave-A bridge (eight legacy
 * names, seven legacy colour mappings, `--radius-lg` and the four `.type-*`
 * classes) is deleted: `design-token-aliases.test.ts` asserts its absence.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');

function declarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    const name = match[1];
    const value = match[2];
    if (name && value) result.set(name, value.trim());
  }
  return result;
}

function blockAfter(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(CSS);
  if (!match?.[1]) throw new Error(`tokens.css has no \`${selector}\` block`);
  return match[1];
}

const LIGHT = declarations(blockAfter(':root'));
const DARK = declarations(blockAfter('.dark'));

interface TokenRow {
  token: string;
  light: string;
  dark: string;
}

/**
 * DESIGN_SPEC §2 — every row, with the literal hex per mode. D-C5-10 removed the
 * Telegram fallback form: the WebView may not repaint the shell, so these are
 * the values a manual light/dark toggle must produce on any client.
 */
const TOKENS: TokenRow[] = [
  { token: 'background', light: '#F6F6F7', dark: '#111113' },
  { token: 'foreground', light: '#141416', dark: '#F4F4F5' },
  { token: 'card', light: '#FFFFFF', dark: '#1A1A1E' },
  { token: 'card-foreground', light: '#141416', dark: '#F4F4F5' },
  { token: 'muted', light: '#F1F2F4', dark: '#242429' },
  { token: 'muted-foreground', light: '#59606E', dark: '#A1A1AA' },
  { token: 'primary', light: '#1A73E8', dark: '#257AFD' },
  { token: 'primary-foreground', light: '#FFFFFF', dark: '#FFFFFF' },
  { token: 'primary-soft', light: '#E3F0FF', dark: '#1C2E4A' },
  { token: 'primary-soft-foreground', light: '#1558B0', dark: '#93C5FD' },
  { token: 'border', light: '#E4E5E9', dark: '#2D2D33' },
  { token: 'input', light: '#7E8694', dark: '#6B6D78' },
  { token: 'ring', light: '#1A73E8', dark: '#3B82F6' },
  { token: 'success-soft', light: '#DCFCE7', dark: '#14532D' },
  { token: 'success-foreground', light: '#15803D', dark: '#86EFAC' },
  { token: 'warning-soft', light: '#FEF3C7', dark: '#451A03' },
  { token: 'warning-foreground', light: '#B45309', dark: '#FCD34D' },
  { token: 'destructive', light: '#DC2626', dark: '#DC2626' },
  { token: 'destructive-soft', light: '#FEE2E2', dark: '#450A0A' },
  { token: 'destructive-soft-foreground', light: '#B91C1C', dark: '#FCA5A5' },
  { token: 'destructive-foreground', light: '#FFFFFF', dark: '#FFFFFF' },
];

const MODES = [
  ['light', LIGHT],
  ['dark', DARK],
] as const;

/** The Telegram prefix, assembled so this file never contains the literal binding. */
const TG_VAR = ['--tg', 'theme-'].join('');

describe('DESIGN_SPEC v1 §2 colour tokens', () => {
  it('declares all 21 rows in both :root and .dark', () => {
    expect(TOKENS).toHaveLength(21);
    for (const [mode, block] of MODES) {
      for (const row of TOKENS) {
        expect(block.has(row.token), `${mode} is missing --${row.token}`).toBe(true);
      }
    }
  });

  it.each(TOKENS.map((row) => [row.token, row] as const))(
    '--%s is the literal spec hex in both modes (D-C5-10 palette sovereignty)',
    (token, row) => {
      expect(LIGHT.get(token), `light --${token}`).toBe(row.light);
      expect(DARK.get(token), `dark --${token}`).toBe(row.dark);
      expect(LIGHT.get(token) ?? '').not.toContain(TG_VAR);
      expect(DARK.get(token) ?? '').not.toContain(TG_VAR);
    },
  );

  it('keeps no Telegram theme variable anywhere in tokens.css', () => {
    // Source half of the D-C5-10 guard: the built-CSS half lives in
    // bundle-budget.test.ts, so a re-introduced binding cannot reach a build.
    expect(CSS.includes(TG_VAR), 'tokens.css re-introduced a Telegram theme binding').toBe(false);
  });

  it('leaves no legacy --radius behind (the role is the only radius scale)', () => {
    // Chunk 5 deleted the v0.2.5 `--radius` literal and the wave-A alias block.
    // D-C5-7 removed the last bridge: every `rounded-lg` call site now says
    // `rounded-control` (same 0.75rem), so `--radius-lg` must be absent.
    expect(LIGHT.has('radius')).toBe(false);
    expect(DARK.has('radius')).toBe(false);
    expect(CSS).not.toMatch(/--radius-lg\s*:/);
    expect(CSS).toContain('--radius-card: 1rem;');
    expect(CSS).toContain('--radius-control: 0.75rem;');
    expect(CSS).toContain('--radius-badge: 0.5rem;');
  });
});

describe('DESIGN_SPEC v1 §4 radius + §3 typography roles', () => {
  it('declares the four radius roles', () => {
    expect(CSS).toContain('--radius-card: 1rem;');
    expect(CSS).toContain('--radius-control: 0.75rem;');
    expect(CSS).toContain('--radius-badge: 0.5rem;');
    expect(CSS).toContain('--radius-full: 9999px;');
  });

  const TYPE_ROLES: Array<[string, string, string, string]> = [
    ['page-title', '1.375rem', '1.3', '700'],
    ['section-title', '1.125rem', '1.35', '600'],
    ['card-title', '0.9375rem', '1.4', '600'],
    ['body', '0.875rem', '1.65', '400'],
    ['input', '1rem', '1.5', '400'],
    ['label', '0.8125rem', '1.4', '600'],
    ['caption', '0.75rem', '1.4', '500'],
    ['kpi', '1.5rem', '1.2', '700'],
  ];

  it.each(TYPE_ROLES)('defines text-%s as a full type role', (role, size, lineHeight, weight) => {
    expect(CSS).toContain(`--text-${role}: ${size};`);
    expect(CSS).toContain(`--text-${role}--line-height: ${lineHeight};`);
    expect(CSS).toContain(`--text-${role}--font-weight: ${weight};`);
  });
});

describe('DESIGN_SPEC v1 §2/§5 wiring', () => {
  it('maps every colour token into a Tailwind theme utility (except --input, see below)', () => {
    for (const row of TOKENS) {
      // `--color-input` is deliberately ABSENT: it would shadow the §3
      // `text-input` type role (B1). `border-input` is an explicit utility.
      if (row.token === 'input') continue;
      expect(CSS, `@theme is missing --color-${row.token}`).toMatch(
        new RegExp(`--color-${row.token}:\\s*var\\(--${row.token}\\);`),
      );
    }
  });

  it('never declares --color-input, so text-input stays the 16px type role', () => {
    expect(CSS).not.toMatch(/--color-input\s*:/);
    expect(CSS).toContain('@utility border-input');
    expect(CSS).toContain('border-color: var(--input);');
  });

  it('has no name declared as both --text-<x> and --color-<x>', () => {
    const themeBlocks: string[] = [];
    const pattern = /@theme[^{]*\{([\s\S]*?)\n\}/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(CSS)) !== null) {
      if (match[1]) themeBlocks.push(match[1]);
    }

    // `--text-x--line-height` / `--font-weight` are sub-keys, not utility names.
    const baseKeys = new Set(
      themeBlocks.flatMap((block) => [...declarations(block).keys()]).filter((key) => !key.includes('--')),
    );
    const textRoles = [...baseKeys].filter((key) => key.startsWith('text-')).map((key) => key.slice(5));
    const colourNames = [...baseKeys].filter((key) => key.startsWith('color-')).map((key) => key.slice(6));

    // Non-vacuous: both sides must actually have been parsed.
    expect(textRoles).toHaveLength(8);
    expect(colourNames.length).toBeGreaterThan(15);
    expect(textRoles.filter((role) => colourNames.includes(role))).toEqual([]);
  });

  it('declares the class-based dark variant', () => {
    expect(CSS).toContain('@custom-variant dark (&:where(.dark, .dark *));');
  });

  it('is imported by index.css, which owns no token declarations', () => {
    // Chunk 5 deleted the legacy `:root`/`.dark`/`@theme inline` blocks, so the
    // import no longer has a cascade battle to lose: `index.css` is the shell
    // (Tailwind, @source excludes, @layer base, global helpers) and nothing else.
    const importIndex = INDEX_CSS.indexOf("@import './styles/tokens.css';");
    expect(importIndex).toBeGreaterThan(-1);
    expect(INDEX_CSS.split('\n')[0]).toBe('@import "tailwindcss";');
    expect(INDEX_CSS).not.toMatch(/^:root\s*\{/m);
    expect(INDEX_CSS).not.toMatch(/@theme/);
  });

  it('ships the accordion keyframes', () => {
    expect(CSS).toContain('@keyframes ui-accordion-in');
    expect(CSS).toContain('.ui-accordion-in');
  });

  it('keeps every colour literal on its §2 spec row in both modes', () => {
    const rows = new Map(TOKENS.map((row) => [row.token, row]));

    for (const [mode, block] of MODES) {
      // 1. No stray declarations: the mode blocks are exactly the spec table.
      expect([...block.keys()].sort(), `${mode} declares a token outside §2`).toEqual(
        TOKENS.map((row) => row.token).sort(),
      );

      // 2. Every hex that IS present must be the spec hex for that row + mode,
      //    whether it sits bare or inside a `var(--tg-…, #hex)` fallback.
      for (const [name, raw] of block) {
        const found = /#[0-9A-Fa-f]{3,8}\b/.exec(raw);
        if (!found) continue;
        const row = rows.get(name);
        expect(row, `${mode} --${name} carries ${found[0]} but is not a §2 row`).toBeDefined();
        const expected = mode === 'light' ? row?.light : row?.dark;
        expect(found[0].toUpperCase(), `${mode} --${name}`).toBe(expected?.toUpperCase());
      }
    }
  });
});

/**
 * Measured WCAG 2.x contrast — DESIGN_SPEC §2 "Contrast Invariant" and
 * docs/requests/ui-foundation-step3.md §3 (the numbers are the contract).
 *
 * Asserted on the *fallback literals*, never on computed styles: `--muted-foreground`,
 * `--destructive` and the surface tokens carry `var(--tg-theme-*, …)` fallbacks, so a real
 * Telegram WebView may resolve different colours. Same convention as the ADR-0004 contract
 * in `tokens.test.ts`.
 */
function srgbChannel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`relativeLuminance: expected a #RRGGBB literal, got ${hex}`);
  }
  const r = srgbChannel(Number.parseInt(clean.slice(0, 2), 16));
  const g = srgbChannel(Number.parseInt(clean.slice(2, 4), 16));
  const b = srgbChannel(Number.parseInt(clean.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/** [fg, bg, expected2dp, floor, label] — expected is informational; floor is the gate. */
type ContrastCase = [fg: string, bg: string, expected: number, floor: number, label: string];

const CONTRAST_CASES: ContrastCase[] = [
  ['#59606E', '#F6F6F7', 5.85, 4.5, 'muted-foreground L on background'],
  ['#59606E', '#FFFFFF', 6.32, 4.5, 'muted-foreground L on card'],
  ['#59606E', '#F1F2F4', 5.64, 4.5, 'muted-foreground L on muted'],
  ['#A1A1AA', '#111113', 7.36, 4.5, 'muted-foreground D on background'],
  ['#A1A1AA', '#1A1A1E', 6.77, 4.5, 'muted-foreground D on card'],
  ['#A1A1AA', '#242429', 6.03, 4.5, 'muted-foreground D on muted'],
  ['#1558B0', '#E3F0FF', 5.95, 4.5, 'primary-soft-foreground L on primary-soft'],
  ['#93C5FD', '#1C2E4A', 7.57, 4.5, 'primary-soft-foreground D on primary-soft'],
  ['#B91C1C', '#FEE2E2', 5.30, 4.5, 'destructive-soft-foreground L on destructive-soft'],
  ['#FCA5A5', '#450A0A', 8.51, 4.5, 'destructive-soft-foreground D on destructive-soft'],
  ['#FFFFFF', '#DC2626', 4.83, 4.5, 'destructive-foreground on destructive (both themes)'],
  ['#7E8694', '#FFFFFF', 3.67, 3.0, 'input L boundary on card'],
  ['#7E8694', '#F6F6F7', 3.40, 3.0, 'input L boundary on background'],
  ['#6B6D78', '#1A1A1E', 3.37, 3.0, 'input D boundary on card'],
  ['#6B6D78', '#111113', 3.67, 3.0, 'input D boundary on background'],
  ['#DC2626', '#F6F6F7', 4.47, 3.0, 'destructive L icon/border on background'],
  ['#DC2626', '#FFFFFF', 4.83, 3.0, 'destructive L icon/border on card'],
  ['#DC2626', '#111113', 3.91, 3.0, 'destructive D icon/border on background'],
  ['#DC2626', '#1A1A1E', 3.59, 3.0, 'destructive D icon/border on card'],
  ['#DC2626', '#242429', 3.20, 3.0, 'destructive D icon/border on muted'],
  ['#1A73E8', '#F6F6F7', 4.17, 3.0, 'ring L on background'],
  ['#3B82F6', '#111113', 5.13, 3.0, 'ring D on background'],
  // Recovered from the retired `tokens.test.ts` (ADR-0004 §3.1.2). The floors follow this
  // file's existing convention: 4.5:1 for text on a surface, 3.0:1 for the accent /
  // non-text role DESIGN_SPEC §2 scopes `--primary` and `--ring` to. Two rows are the
  // *pinned* exceptions and must be deleted (never widened) if the palette ever clears them.
  ['#FFFFFF', '#1A73E8', 4.51, 4.5, 'primary-foreground L on primary'],
  // Button label on the dark solid fill measures 3.98 — the recorded sub-4.5 debt the
  // retired file carried in `TEXT_BELOW_4_5_ALLOWED`. The floor sits just under that
  // measurement (the ratio is 3.9766) with no rounding slack, so the frozen v1 palette
  // cannot regress at all; unfreezing it means this row moves to 4.5:1 or disappears.
  ['#FFFFFF', '#257AFD', 3.98, 3.9, 'primary-foreground D on primary (recorded 3.98 debt)'],
  ['#1A73E8', '#FFFFFF', 4.51, 3.0, 'primary accent text L on card'],
  ['#257AFD', '#1A1A1E', 4.36, 3.0, 'primary accent text D on card'],
  ['#1A73E8', '#FFFFFF', 4.51, 3.0, 'ring L on card'],
  ['#3B82F6', '#1A1A1E', 4.72, 3.0, 'ring D on card'],
  // The single documented sub-3:1 allow-listed row: `--border` is `section-separator-color`,
  // a decorative separator (WCAG 1.4.11 exempts it), and DESIGN_SPEC §2 ships it at 1.17 / 1.38.
  // Floor 1.0 is a pin, not an accessibility claim: the exact-value assertion fails the moment
  // the separator drifts, so a real boundary fix must come here and delete both rows.
  ['#E4E5E9', '#F6F6F7', 1.17, 1.0, 'border L on background (documented sub-3:1 separator)'],
  ['#2D2D33', '#111113', 1.38, 1.0, 'border D on background (documented sub-3:1 separator)'],
];

describe('DESIGN_SPEC v1 §2 measured WCAG contrast (step-3 contract)', () => {
  it.each(CONTRAST_CASES)('contrast case %#', (fg, bg, expected, floor, label) => {
    const ratio = contrastRatio(fg, bg);
    expect(Number(ratio.toFixed(2)), label).toBe(expected);
    expect(ratio, `${label} must clear the ${floor}:1 floor`).toBeGreaterThanOrEqual(floor);
  });

  it('keeps --foreground at >= 15:1 on background and card in both themes', () => {
    const pairs: Array<[fg: string, bg: string, label: string]> = [
      ['#141416', '#F6F6F7', 'foreground L on background'],
      ['#141416', '#FFFFFF', 'foreground L on card'],
      ['#F4F4F5', '#111113', 'foreground D on background'],
      ['#F4F4F5', '#1A1A1E', 'foreground D on card'],
    ];
    for (const [fg, bg, label] of pairs) {
      expect(contrastRatio(fg, bg), label).toBeGreaterThanOrEqual(15);
    }
  });

  it('pins the literals under test to their §2 rows', () => {
    // Keeps the table honest: every value asserted above must still be the declared hex.
    const byToken = new Map(TOKENS.map((row) => [row.token, row]));
    const light = (token: string) => byToken.get(token)?.light;
    const dark = (token: string) => byToken.get(token)?.dark;

    expect(light('muted-foreground')).toBe('#59606E');
    expect(light('primary-soft-foreground')).toBe('#1558B0');
    expect(light('destructive-soft-foreground')).toBe('#B91C1C');
    expect(dark('destructive-soft-foreground')).toBe('#FCA5A5');
    expect(dark('destructive')).toBe('#DC2626');
    expect(light('input')).toBe('#7E8694');
    expect(dark('input')).toBe('#6B6D78');
  });
});

/* ── D-C5-10 — hostile-injection regression ─────────────────────────────────
 * A Telegram Android client on AMOLED + green used to inject dark surfaces and a
 * green button colour; because every surface token was `var(--tg-theme-*, …)` the
 * manual toggle only moved the soft/badge tokens and the primary/KPI text lost
 * contrast. This models the cascade the browser would apply: jsdom does not
 * resolve stylesheet custom properties, so the resolver below is explicit — a
 * literal value is final, and a `var(name, fallback)` takes a seeded value when
 * one exists, else its fallback. Against the old token layer the hostile seed
 * wins and the assertion fails; against literals it cannot win.
 */
describe('D-C5-10 — a hostile WebView cannot repaint the palette', () => {
  const BY_TOKEN = new Map(TOKENS.map((row) => [row.token, row]));
  const HOSTILE: Record<string, string> = {
    [['--tg', 'theme-bg-color'].join('')]: '#000000',
    [['--tg', 'theme-secondary-bg-color'].join('')]: '#000000',
    [['--tg', 'theme-button-color'].join('')]: '#76c442',
    [['--tg', 'theme-text-color'].join('')]: '#000000',
  };

  function resolve(raw: string, seeded: Record<string, string>): string {
    const match = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]+))?\)$/i.exec(raw.trim());
    if (!match) return raw.trim();
    const name = match[1] ?? '';
    return seeded[name] ?? (match[2]?.trim() ?? '');
  }

  it('resolves the four surface/accent tokens to the DS v2 hexes under the hostile seed', () => {
    for (const [mode, block] of MODES) {
      for (const token of ['background', 'card', 'primary', 'foreground'] as const) {
        const row = BY_TOKEN.get(token);
        expect(row, `--${token} is not a §2 row`).toBeDefined();
        const raw = block.get(token) ?? '';
        const expected = mode === 'light' ? row?.light : row?.dark;
        expect(resolve(raw, HOSTILE), `${mode} --${token} under hostile seed`).toBe(expected);
      }
    }
  });

  it('never reaches the built stylesheet either', { timeout: 180_000 }, () => {
    expect(builtCss().includes(TG_VAR), 'the built CSS still binds a Telegram theme var').toBe(false);
  });
});
