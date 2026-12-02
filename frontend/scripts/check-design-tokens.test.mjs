import { describe, expect, it } from 'vitest';
import { classify, scanText, STRICT_DIRS } from './check-design-tokens.mjs';

/**
 * The token gate is a line scanner, so its contract is: exact line numbers,
 * strict-vs-warn classification, and the same-line escape hatch.
 */

describe('scanText — colour patterns', () => {
  it('reports hex literals on their exact 1-based line', () => {
    const source = ['const a = 1;', '', "const colour = '#1A73E8';"].join('\n');
    const findings = scanText(source, 'src/components/ui/bad.tsx');

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ file: 'src/components/ui/bad.tsx', line: 3, kind: 'colour' });
    expect(findings[0].snippet).toBe("const colour = '#1A73E8';");
  });

  it('catches rgb, hsl and oklch functional colours', () => {
    const source = [
      "const a = 'rgb(0 0 0)';",
      "const b = 'hsl(210 40% 96%)';",
      "const c = 'oklch(0.7 0.1 250)';",
      "const d = 'rgba(0,0,0,.5)';",
    ].join('\n');

    expect(scanText(source, 'src/features/page.tsx').map((finding) => finding.line)).toEqual([1, 2, 3, 4]);
  });

  it('catches the literal black/white utilities but not similar words', () => {
    const source = [
      '<div className="text-white" />',
      '<div className="bg-black" />',
      '<div className="bg-white/80" />',
      '<div className="text-foreground" />',
    ].join('\n');

    expect(scanText(source, 'src/features/page.tsx').map((finding) => finding.line)).toEqual([1, 2, 3]);
  });

  it('allows a same-line `design-tokens-allow` escape', () => {
    const source = [
      "const swatch = style({ background: '#fff' }) /* design-tokens-allow: catalog data */",
      "const other = '#000';",
    ].join('\n');

    expect(scanText(source, 'src/features/page.tsx').map((finding) => finding.line)).toEqual([2]);
  });

  it('ignores short tokens that are not valid hex colours', () => {
    expect(scanText("const id = '#12345';", 'src/features/page.tsx')).toEqual([]);
  });
});

describe('scanText — physical direction classes', () => {
  it('warns once per line for .tsx and never for .ts', () => {
    const source = '<div className="ml-2 pr-3 text-right" />';

    const tsx = scanText(source, 'src/features/page.tsx');
    expect(tsx).toHaveLength(1);
    expect(tsx[0]).toMatchObject({ kind: 'direction', severity: 'warning', line: 1 });

    expect(scanText(source, 'src/features/page.ts')).toEqual([]);
  });

  it('does not flag logical utilities', () => {
    expect(scanText('<div className="ms-2 pe-3 text-start rounded-s-card end-0" />', 'src/features/page.tsx')).toEqual(
      [],
    );
  });
});

describe('classify', () => {
  it('matches the cumulative Chunk 3+4 strict contract exactly', () => {
    // EXECUTION_PLAN §Chunk 3(c) — the cart/checkout/order routes and the primitives
    // they use are migrated, so both storefront folders replace the per-file
    // allow-list that Chunk 2 pinned. Chunk 4 (adr-chunk4 §8) appends its five
    // in-scope merchant files as per-file entries; the folder itself stays open
    // for the six Chunk 5 merchant files.
    expect(STRICT_DIRS).toEqual([
      'src/components/ui',
      'src/app',
      'src/features/auth',
      'src/shared/lib',
      'src/shared/api',
      'src/features/storefront',
      'src/shared/ui',
      'src/features/merchant/MerchantLayout.tsx',
      'src/features/merchant/MerchantDashboardPage.tsx',
      'src/features/merchant/MerchantOrdersPage.tsx',
      'src/features/merchant/MerchantCustomersPage.tsx',
      'src/features/merchant/merchant-state.ts',
    ]);
  });

  it('treats strict folders and file entries as errors', () => {
    expect(classify('src/components/ui/button.tsx', 'colour')).toBe('error');
    expect(classify('src/components/ui/nested/part.tsx', 'colour')).toBe('error');
    expect(classify('src/app/App.tsx', 'colour')).toBe('error');
    expect(classify('src/features/auth/AuthPage.tsx', 'colour')).toBe('error');
    expect(classify('src/shared/lib/telegram.ts', 'colour')).toBe('error');
    expect(classify('src/shared/api/client.ts', 'colour')).toBe('error');
    expect(classify('src/shared/ui/button.tsx', 'colour')).toBe('error');
  });

  it('warns outside the strict set', () => {
    // The five Chunk 4 merchant files are strict (error); the rest of the
    // merchant folder stays a warning until Chunk 5 migrates it.
    expect(classify('src/features/merchant/MerchantLayout.tsx', 'colour')).toBe('error');
    expect(classify('src/features/merchant/MerchantOrdersPage.tsx', 'colour')).toBe('error');
    expect(classify('src/features/merchant/merchant-state.ts', 'colour')).toBe('error');
    expect(classify('src/features/merchant/MerchantProductsPage.tsx', 'colour')).toBe('warning');
    expect(classify('src/features/merchant/page.tsx', 'colour')).toBe('warning');
    expect(classify('src/shared/ui/bottom-sheet.tsx', 'colour')).toBe('error');
  });

  it('never escalates a direction finding', () => {
    expect(classify('src/components/ui/button.tsx', 'direction')).toBe('warning');
  });

  it('does not treat a similarly named directory as strict', () => {
    expect(classify('src/components/ui-legacy/button.tsx', 'colour')).toBe('warning');
  });
});
