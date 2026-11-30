import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0004 §3.2 — typography & numerals contract.
 *
 * A source scan, not a jsdom layout assertion: jsdom does not resolve the Tailwind
 * cascade nor real metrics, so the contract is asserted on the CSS text and on the
 * component source that renders money, counters and order numbers.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');

interface TypeStep {
  className: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: string;
}

/** ADR-0004 §3.2 four-step hierarchy. */
const TYPE_STEPS: TypeStep[] = [
  { className: 'type-display', fontSize: '1.75rem', lineHeight: '1.35', fontWeight: '700' },
  { className: 'type-title', fontSize: '1.125rem', lineHeight: '1.45', fontWeight: '700' },
  { className: 'type-body', fontSize: '1rem', lineHeight: '1.7', fontWeight: '400' },
  { className: 'type-caption', fontSize: '0.8125rem', lineHeight: '1.6', fontWeight: '500' },
];

function classBlock(className: string): string {
  const pattern = new RegExp(`\\.${className}\\s*\\{([^}]*)\\}`);
  const match = pattern.exec(CSS);
  if (!match?.[1]) {
    throw new Error(`index.css has no \`.${className}\` rule`);
  }
  return match[1];
}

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

describe('ADR-0004 §3.2 typographic hierarchy', () => {
  it('declares the four .type-* utilities inside @layer components', () => {
    expect(CSS).toMatch(/@layer\s+components\s*\{/);
    const layer = /@layer\s+components\s*\{([\s\S]*)$/.exec(CSS)?.[1] ?? '';
    for (const step of TYPE_STEPS) {
      expect(layer, `.${step.className} must live in @layer components`).toContain(
        `.${step.className}`,
      );
    }
  });

  describe.each(TYPE_STEPS)('.$className', (step: TypeStep) => {
    it('uses the documented size, line-height and weight', () => {
      const block = classBlock(step.className);
      expect(block).toContain(`font-size: ${step.fontSize};`);
      expect(block).toContain(`line-height: ${step.lineHeight};`);
      expect(block).toContain(`font-weight: ${step.fontWeight};`);
    });
  });

  it('never introduces a weight above 700 (Vazirmatn 800/900 are not loaded)', () => {
    const weights = [...CSS.matchAll(/font-weight:\s*(\d+)/g)].map((match) => Number(match[1]));
    expect(weights.length).toBeGreaterThan(0);
    expect(Math.max(...weights)).toBeLessThanOrEqual(700);
  });

  it('keeps the .tabular-nums utility', () => {
    expect(CSS).toMatch(
      /\.tabular-nums\s*\{\s*font-variant-numeric:\s*tabular-nums;\s*\}/,
    );
  });

  it('keeps the global focus-visible ring, safe-area and reduced-motion rules', () => {
    expect(CSS).toContain('outline: 2px solid var(--ring);');
    expect(CSS).toContain('.safe-top');
    expect(CSS).toContain('.safe-bottom');
    expect(CSS).toContain('.no-scrollbar');
    expect(CSS).toContain('prefers-reduced-motion: reduce');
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
