import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * DESIGN_SPEC v1 §2/§3/§4 — `src/styles/tokens.css` contract.
 *
 * A source scan, not a jsdom layout assertion: the cascade guarantee is that
 * tokens.css is imported BEFORE the legacy `:root` block in index.css, so the
 * spec values here are the ones the *new* primitives see while v0.2.5 keeps its
 * own wins for shared names (`restore-legacy-tokens.test.ts`/`tokens.test.ts`
 * still pin those).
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
  tg?: string;
  light: string;
  dark: string;
}

/** DESIGN_SPEC §2 — every row, with the Telegram param where one exists. */
const TOKENS: TokenRow[] = [
  { token: 'background', tg: 'bg-color', light: '#F6F6F7', dark: '#111113' },
  { token: 'foreground', tg: 'text-color', light: '#141416', dark: '#F4F4F5' },
  { token: 'card', tg: 'secondary-bg-color', light: '#FFFFFF', dark: '#1A1A1E' },
  { token: 'card-foreground', tg: 'text-color', light: '#141416', dark: '#F4F4F5' },
  { token: 'muted', tg: 'section-bg-color', light: '#F1F2F4', dark: '#242429' },
  { token: 'muted-foreground', tg: 'hint-color', light: '#6B7280', dark: '#A1A1AA' },
  { token: 'primary', tg: 'button-color', light: '#1A73E8', dark: '#257AFD' },
  { token: 'primary-foreground', tg: 'button-text-color', light: '#FFFFFF', dark: '#FFFFFF' },
  { token: 'primary-soft', light: '#E3F0FF', dark: '#1C2E4A' },
  { token: 'primary-soft-foreground', light: '#1A73E8', dark: '#93C5FD' },
  { token: 'border', tg: 'section-separator-color', light: '#E4E5E9', dark: '#2D2D33' },
  { token: 'input', light: '#D4D6DC', dark: '#3A3A42' },
  { token: 'ring', tg: 'link-color', light: '#1A73E8', dark: '#3B82F6' },
  { token: 'success-soft', light: '#DCFCE7', dark: '#14532D' },
  { token: 'success-foreground', light: '#15803D', dark: '#86EFAC' },
  { token: 'warning-soft', light: '#FEF3C7', dark: '#451A03' },
  { token: 'warning-foreground', light: '#B45309', dark: '#FCD34D' },
  { token: 'destructive', tg: 'destructive-text-color', light: '#DC2626', dark: '#EF4444' },
  { token: 'destructive-soft', light: '#FEE2E2', dark: '#450A0A' },
  { token: 'destructive-foreground', light: '#FFFFFF', dark: '#FFFFFF' },
];

const MODES = [
  ['light', LIGHT],
  ['dark', DARK],
] as const;

describe('DESIGN_SPEC v1 §2 colour tokens', () => {
  it('declares all 20 rows in both :root and .dark', () => {
    expect(TOKENS).toHaveLength(20);
    for (const [mode, block] of MODES) {
      for (const row of TOKENS) {
        expect(block.has(row.token), `${mode} is missing --${row.token}`).toBe(true);
      }
    }
  });

  describe.each(TOKENS.filter((row) => row.tg).map((row) => [row.token, row] as const))(
    '--%s (Telegram-sourced)',
    (token, row) => {
      it('keeps the Telegram fallback form with the spec light/dark hex', () => {
        const expected = (hex: string) => new RegExp(`^var\\(\\s*--tg-theme-${row.tg}\\s*,\\s*${hex}\\s*\\)$`, 'i');
        expect(LIGHT.get(token)).toMatch(expected(row.light));
        expect(DARK.get(token)).toMatch(expected(row.dark));
        expect(row.tg).toBeDefined();
      });
    },
  );

  describe.each(TOKENS.filter((row) => !row.tg).map((row) => [row.token, row] as const))('--%s (static)', (token, row) => {
    it('uses the spec hex directly, with no Telegram var', () => {
      expect(LIGHT.get(token)).toBe(row.light);
      expect(DARK.get(token)).toBe(row.dark);
    });
  });

  it('keeps soft/status tokens static in both modes', () => {
    for (const token of [
      'primary-soft',
      'primary-soft-foreground',
      'input',
      'success-soft',
      'success-foreground',
      'warning-soft',
      'warning-foreground',
      'destructive-soft',
    ]) {
      expect(LIGHT.get(token) ?? '').not.toContain('--tg-theme-');
      expect(DARK.get(token) ?? '').not.toContain('--tg-theme-');
    }
  });

  it('does not re-declare the legacy --radius', () => {
    expect(CSS).not.toMatch(/--radius\s*:/);
    expect(CSS).toContain('--radius-card');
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

  it('is imported by index.css before the legacy :root block', () => {
    const importIndex = INDEX_CSS.indexOf("@import './styles/tokens.css';");
    const legacyRoot = INDEX_CSS.indexOf(':root');
    expect(importIndex).toBeGreaterThan(-1);
    expect(legacyRoot).toBeGreaterThan(importIndex);
    expect(INDEX_CSS.split('\n')[0]).toBe('@import "tailwindcss";');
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
