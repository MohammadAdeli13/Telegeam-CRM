import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0004 §3.2 — typography & numerals contract, post-bridge.
 *
 * A source scan, not a jsdom layout assertion: jsdom does not resolve the Tailwind
 * cascade nor real metrics, so the contract is asserted on the CSS text and on the
 * component source that renders money, counters and order numbers.
 *
 * Chunk 5 moved the four `.type-*` rules out of `src/index.css` into
 * `src/styles/tokens.css` with their legacy metrics (ADR-chunk5 §4.2 L4 step 1),
 * swept their 97 call sites onto the §3 roles (step 2) and then deleted both the
 * legacy classes and the wave-A bridge (step 3). The hierarchy is therefore read
 * from the §3 type roles in the token layer; there is no second typography scale
 * left to drift from it. `tabular-nums` is Tailwind's own utility, so the global
 * helpers in `index.css` are safe-area and reduced-motion only.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');

interface TypeRole {
  role: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: string;
}

/** DESIGN_SPEC §3 — the four roles the ADR-0004 hierarchy maps onto. */
const TYPE_ROLES: TypeRole[] = [
  { role: 'page-title', fontSize: '1.375rem', lineHeight: '1.3', fontWeight: '700' },
  { role: 'section-title', fontSize: '1.125rem', lineHeight: '1.35', fontWeight: '600' },
  { role: 'body', fontSize: '0.875rem', lineHeight: '1.65', fontWeight: '400' },
  { role: 'caption', fontSize: '0.75rem', lineHeight: '1.4', fontWeight: '500' },
];

function walk(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === 'types' || entry.name === 'locales') {
        continue;
      }
      results.push(...walk(fullPath));
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('ADR-0004 §3.2 typographic hierarchy — the §3 roles are the only scale', () => {
  describe.each(TYPE_ROLES)('text-$role', (step: TypeRole) => {
    it('uses the documented size, line-height and weight', () => {
      expect(TOKENS_CSS).toContain(`--text-${step.role}: ${step.fontSize};`);
      expect(TOKENS_CSS).toContain(`--text-${step.role}--line-height: ${step.lineHeight};`);
      expect(TOKENS_CSS).toContain(`--text-${step.role}--font-weight: ${step.fontWeight};`);
    });
  });

  it('declares the roles inside the typography @theme block, not as hand-written classes', () => {
    expect(TOKENS_CSS).toMatch(/@theme inline \{/);
    expect(TOKENS_CSS).not.toMatch(/@layer\s+components\s*\{/);
    for (const step of TYPE_ROLES) {
      expect(TOKENS_CSS).not.toMatch(new RegExp(`\\.${step.role}\\s*\\{`));
    }
  });

  it('carries no legacy .type-* class anywhere in the token layer or the CSS entry', () => {
    for (const css of [TOKENS_CSS, INDEX_CSS]) {
      expect(css).not.toMatch(/\.type-(display|title|body|caption)\s*\{/);
    }
  });

  it('never introduces a weight above 700 (Vazirmatn 800/900 are not loaded)', () => {
    const weights = [...TOKENS_CSS.matchAll(/font-weight:\s*(\d+)/g)].map((match) => Number(match[1]));
    expect(weights.length).toBeGreaterThan(0);
    expect(Math.max(...weights)).toBeLessThanOrEqual(700);
  });

  it('keeps the type roles additive: page-title > section-title > card-title > body', () => {
    const size = (role: string) =>
      Number(/([\d.]+)rem/.exec(new RegExp(`--text-${role}:\\s*([^;]+);`).exec(TOKENS_CSS)?.[1] ?? '')?.[1]);
    expect(size('page-title')).toBeGreaterThan(size('section-title'));
    expect(size('section-title')).toBeGreaterThan(size('card-title'));
    expect(size('card-title')).toBeGreaterThan(size('body'));
    expect(size('body')).toBeGreaterThan(size('caption'));
  });

  it('relies on Tailwind’s core tabular-nums utility instead of a hand-written rule', () => {
    // The v0.2.5 copy in index.css is gone; the core utility (`.tabular-nums` →
    // `--tw-numeric-spacing: tabular-nums`) is what every call site now uses.
    expect(INDEX_CSS).not.toMatch(/\.tabular-nums\s*\{/);
    expect(INDEX_CSS).not.toContain('font-variant-numeric: tabular-nums;');
    expect(INDEX_CSS).toContain('@import "tailwindcss";');
  });

  it('keeps the global focus-visible ring, safe-area and reduced-motion rules', () => {
    expect(INDEX_CSS).toContain('outline: 2px solid var(--ring);');
    expect(INDEX_CSS).toContain('.safe-top');
    expect(INDEX_CSS).toContain('.safe-bottom');
    expect(INDEX_CSS).toContain('.no-scrollbar');
    expect(INDEX_CSS).toContain('prefers-reduced-motion: reduce');
  });
});

describe('ADR-0004 §3.2 numerals on every money/counter/order surface', () => {
  const surfaces = walk(SRC_DIR).filter((file) => {
    const content = fs.readFileSync(file, 'utf8');
    return /from '@\/shared\/lib\/format'/.test(content) && /\b(formatMoney|formatOrderCode)\b/.test(content);
  });

  it('finds the money/order-number surfaces', () => {
    expect(surfaces.length).toBeGreaterThanOrEqual(10);
  });

  it('gives every surface that formats money or order codes the .tabular-nums class', () => {
    const violations = surfaces
      .filter((file) => !fs.readFileSync(file, 'utf8').includes('tabular-nums'))
      .map((file) => path.relative(SRC_DIR, file));

    expect(violations).toEqual([]);
  });
});
