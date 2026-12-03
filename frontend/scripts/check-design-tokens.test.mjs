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
  it('matches the Chunk 5 four-folder strict contract exactly', () => {
    // ADR-chunk5 §7 — with the merchant panel migrated the gate collapses from nine
    // folders plus six per-file merchant entries to four folders. Anything else added
    // here is a per-file allow-list creeping back in, so pin the array.
    expect(STRICT_DIRS).toEqual(['src/components/ui', 'src/app', 'src/features', 'src/shared']);
  });

  it('treats every file inside the four strict folders as an error', () => {
    expect(classify('src/components/ui/button.tsx', 'colour')).toBe('error');
    expect(classify('src/components/ui/nested/part.tsx', 'colour')).toBe('error');
    expect(classify('src/app/App.tsx', 'colour')).toBe('error');
    expect(classify('src/app/routes/router.tsx', 'colour')).toBe('error');
    expect(classify('src/features/auth/AuthPage.tsx', 'colour')).toBe('error');
    expect(classify('src/features/merchant/MerchantProductsPage.tsx', 'colour')).toBe('error');
    expect(classify('src/features/storefront/StorefrontCartPage.tsx', 'colour')).toBe('error');
    expect(classify('src/shared/lib/telegram.ts', 'colour')).toBe('error');
    expect(classify('src/shared/api/client.ts', 'colour')).toBe('error');
    expect(classify('src/shared/ui/bottom-sheet.tsx', 'colour')).toBe('error');
  });

  it('still warns for a file the walk scans but the folders do not cover', () => {
    // Root-level entry modules sit in no strict folder; the merchant per-file entries
    // are gone, so the only reason a file here is a warning is that it is outside the
    // four folders — never a per-file exemption.
    expect(classify('src/main.tsx', 'colour')).toBe('warning');
    expect(classify('src/vite-env.d.ts', 'colour')).toBe('warning');
  });

  it('never escalates a direction finding', () => {
    expect(classify('src/components/ui/button.tsx', 'direction')).toBe('warning');
    expect(classify('src/features/merchant/MerchantLayout.tsx', 'direction')).toBe('warning');
  });

  it('does not treat a similarly named directory as strict', () => {
    expect(classify('src/components/ui-legacy/button.tsx', 'colour')).toBe('warning');
    expect(classify('src/features-legacy/page.tsx', 'colour')).toBe('warning');
    expect(classify('src/shared2/lib/x.ts', 'colour')).toBe('warning');
  });
});
