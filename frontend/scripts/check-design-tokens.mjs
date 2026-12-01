#!/usr/bin/env node
/**
 * Design-token gate — DESIGN_SPEC §1 "no hardcoded colours in components".
 *
 * Dependency-free (node:fs / node:path / node:url only). Adapted from
 * saleor/storefront's `scripts/check-design-tokens.mjs`; see
 * docs/ui-reference/token-gate-notes.md for the rationale.
 *
 * Rules
 *  - Scan `frontend/src` for `.ts` / `.tsx`; skip `node_modules`, `dist`,
 *    `src/types/api.d.ts`, `*.test.*`, `*.spec.*`. CSS is out of scope, so
 *    `src/styles/tokens.css` is the only file allowed to contain hex literals.
 *  - Raw colours: hex, rgb()/rgba()/hsl()/hsla()/oklch(), and the literal
 *    utilities `text-white` / `bg-black` / `text-black` / `bg-white`.
 *  - `src/components/ui` is STRICT: any hit is an ERROR and exits 1. Everywhere
 *    else a hit is a WARNING (adoption is incremental; exit stays 0).
 *  - Physical direction classes in `.tsx` are always WARNINGS (RTL fix is a
 *    separate change from a colour fix — notes §"house rules").
 *  - A line containing `design-tokens-allow` escapes the colour check.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Paths where a colour hit is an ERROR (exit 1). Folder entries only where every
 * file inside is migrated; `src/shared/ui` stays file-precise because the
 * remaining 11 files belong to Chunks 2-3 (EXECUTION_PLAN §5-c).
 */
export const STRICT_DIRS = [
  'src/components/ui', // baseline from step 3
  'src/app', // fully migrated in Chunk 1 (7 files)
  'src/features/auth', // fully migrated in Chunk 1 (4 files)
  'src/shared/lib', // ThemeProvider/i18n/telegram/format — no colour literals allowed
  'src/shared/api', // client/session/uploads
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
  // Chunk 2 — storefront shell, catalog/PDP and the five shared primitives whose
  // first visual use is here (EXECUTION_PLAN §Chunk 2(c), 12 file entries, no
  // folder entry: `src/features/storefront` and `src/shared/ui` still hold
  // Chunk 3-5 files).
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
];

export const ALLOW = 'design-tokens-allow';

export const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/;
export const COLOR_FN = /\b(?:rgb|rgba|hsl|hsla|oklch)\(/;
export const LITERAL = /\b(?:text-white|bg-black|text-black|bg-white)\b/;

/** ml-/mr-/pl-/pr-/left-/right-/text-left|right/rounded-l|r in .tsx only. */
export const PHYSICAL =
  /\b(?:ml|mr|pl|pr|left|right|text-left|text-right|rounded-l|rounded-r)-[A-Za-z0-9[\]()./%_:#-]+/g;

const SCANNED_EXTENSIONS = ['.ts', '.tsx'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const SKIP_FILES = new Set(['src/types/api.d.ts']);

function isSkippedFile(absPath, rootDir) {
  const rel = toPosix(path.relative(rootDir, absPath));
  if (SKIP_FILES.has(rel)) return true;
  const base = path.basename(absPath);
  return /\.(test|spec|stories)\./.test(base) || base.endsWith('.d.ts');
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Classify a finding: strict UI components make colour hits errors, everything
 * else is a warning. Directional findings never fail the gate.
 */
export function classify(relPath, kind) {
  if (kind === 'direction') return 'warning';
  const normalized = toPosix(relPath);
  const strict = STRICT_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`));
  return strict ? 'error' : 'warning';
}

/**
 * Pure line scanner — no filesystem access, exact 1-based line numbers.
 * @param {string} text file contents
 * @param {string} relPath repo-relative path used for classification + output
 * @returns {Array<{file: string, line: number, snippet: string, kind: string, severity: string}>}
 */
export function scanText(text, relPath) {
  const findings = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const hasColour = HEX.test(line) || COLOR_FN.test(line) || LITERAL.test(line);
    if (hasColour && !line.includes(ALLOW)) {
      findings.push({
        file: relPath,
        line: index + 1,
        snippet: trimmed,
        kind: 'colour',
        severity: classify(relPath, 'colour'),
      });
    }

    if (relPath.endsWith('.tsx')) {
      const hits = line.match(PHYSICAL);
      if (hits && !line.includes(ALLOW)) {
        findings.push({
          file: relPath,
          line: index + 1,
          snippet: trimmed,
          kind: 'direction',
          severity: 'warning',
          matches: hits,
        });
      }
    }
  });

  return findings;
}

/** Read one file and scan it. */
export function scanFile(absPath, rootDir) {
  const relPath = toPosix(path.relative(rootDir, absPath));
  const text = fs.readFileSync(absPath, 'utf8');
  return scanText(text, relPath);
}

/** Recursive walk of `<rootDir>/src`. */
export function scanDirectory(rootDir) {
  const srcDir = path.join(rootDir, 'src');
  const findings = [];

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(absPath);
        continue;
      }
      if (!SCANNED_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue;
      if (isSkippedFile(absPath, rootDir)) continue;
      findings.push(...scanFile(absPath, rootDir));
    }
  };

  walk(srcDir);
  return findings;
}

export function formatFinding(finding) {
  process.stdout.write(`[${finding.severity.toUpperCase()}] ${finding.file}:${finding.line}  ${finding.snippet}\n`);
}

function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(scriptDir, '..');

  const findings = scanDirectory(rootDir).sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file),
  );

  const errors = findings.filter((finding) => finding.severity === 'error');
  const warnings = findings.filter((finding) => finding.severity === 'warning');

  for (const finding of findings) {
    formatFinding(finding);
  }

  if (errors.length === 0 && warnings.length === 0) {
    process.stdout.write('✓ design-tokens: every STRICT_DIRS path is token-clean\n');
    process.exit(0);
  }

  process.stdout.write(`\n${errors.length} error(s), ${warnings.length} warning(s)\n`);
  process.exit(errors.length > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
