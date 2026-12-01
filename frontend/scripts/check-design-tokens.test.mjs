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
  it('matches the cumulative Chunk 2 strict contract exactly', () => {
    // EXECUTION_PLAN §Chunk 2(c) — 12 file entries, no folder entry: folder
    // entries only where every file is migrated, and `src/features/storefront` /
    // `src/shared/ui` still hold Chunk 3-5 files.
    expect(STRICT_DIRS).toEqual([
      'src/components/ui',
      'src/app',
      'src/features/auth',
      'src/shared/lib',
      'src/shared/api',
      'src/shared/ui/badge.tsx',
      'src/shared/ui/button.tsx',
      'src/shared/ui/card.tsx',
      'src/shared/ui/dialog.tsx',
      'src/shared/ui/input.tsx',
      'src/shared/ui/label.tsx',
      'src/shared/ui/overlay-behaviour.ts',
      'src/shared/ui/select.tsx',
      'src/shared/ui/skeleton.tsx',
      'src/shared/ui/state-views.tsx',
      'src/shared/ui/toolbar-controls.tsx',
      'src/features/storefront/StorefrontLayout.tsx',
      'src/features/storefront/StorefrontCatalogPage.tsx',
      'src/features/storefront/StorefrontProductDetailPage.tsx',
      'src/features/storefront/ProductCardV2.tsx',
      'src/features/storefront/StorefrontCartProvider.tsx',
      'src/features/storefront/cart-context.ts',
      'src/features/storefront/cart-store.ts',
      'src/shared/ui/filter-chips.tsx',
      'src/shared/ui/lightbox-image.tsx',
      'src/shared/ui/pagination.tsx',
      'src/shared/ui/segmented-control.tsx',
      'src/shared/ui/sticky-action-bar.tsx',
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
    expect(classify('src/features/merchant/page.tsx', 'colour')).toBe('warning');
    // Not migrated yet — C3 owns it.
    expect(classify('src/shared/ui/bottom-sheet.tsx', 'colour')).toBe('warning');
  });

  it('never escalates a direction finding', () => {
    expect(classify('src/components/ui/button.tsx', 'direction')).toBe('warning');
  });

  it('does not treat a similarly named directory as strict', () => {
    expect(classify('src/components/ui-legacy/button.tsx', 'colour')).toBe('warning');
  });
});
