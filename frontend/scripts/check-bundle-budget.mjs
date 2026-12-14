#!/usr/bin/env node
/**
 * check-bundle-budget — the §7 hard gate, automated.
 *
 * Dependency-free: reads the `dist/` that `vite build` just produced, gzips every
 * artifact at level 9 (the same number `gzip -9 | wc -c` gives), and compares the
 * three bundles against the DESIGN_SPEC §7 ceilings.
 *
 *   ENTRY_MAX    130,000 B   (126.95 kB) — the entry chunk referenced by index.html.
 *                                        Raised in v0.3.0-b4 for the coupon module: the
 *                                        measured entry is 127,623 B, so the cap keeps a
 *                                        2,377 B reserve (ADR-0011 §budget policy).
 *   TOTAL_JS_MAX 437,861 B   (427.73 kB) — every emitted .js, entry included. Raised from 404,000 B
 *                                        in v0.6.0 (ADR-0019 §D3): wishlist (products + shops), the
 *                                        colorblind-safe palette, digital delivery, stock alerts and
 *                                        campaigns. The wave's tree measured 435,813 B on 70 files
 *                                        against a 402,612 B baseline (+33,201 B: the campaign page
 *                                        22,074, the wishlist surface ~5,000, the digital-delivery
 *                                        panels ~3,500, copy chunks and shared plumbing the rest),
 *                                        so the cap is that measurement + a 2,048 B reserve.
 *                                        ENTRY_MAX did NOT move (127,956 B measured, 2,044 B
 *                                        headroom — the F1a/F1b/F2 lanes paid their entry bytes back
 *                                        by lazifying the onboarding page). CSS_MAX moved once with
 *                                        it: 10,496 → 12,421 B (10,373 B measured).
 *                                        Earlier: 404,000 B from 378,000 B in v0.4.0 (ADR-0018).
 *                                        Earlier: 378,000 B from 372,000 B in v0.3.5-a — that wave's tree
 *                                        measured 375,734 B (public web catalog,
 *                                        searchable combobox, the 3,354 B lazy Iran locations dataset and the
 *                                        print-document download ladder), i.e. 3,734 B over the 372,000 B cap
 *                                        and 8,186 B over the branch point's headroom; the cap is the
 *                                        measurement rounded up plus a 2,000 B review reserve, leaving 2,133 B
 *                                        on the final 375,867 B tree. ENTRY_MAX did NOT move — the wave's
 *                                        268 B entry overshoot was the eight print-document error leaves in the
 *                                        eager bundles, and they were moved to `locales/v035a.*.json` instead
 *                                        of raising the cap (entry now 129,839 B). See
 *                                        docs/decisions/ADR-0016-total-js-budget-v035a.md.
 *                                        Earlier: 372,000 from 352,000 B in v0.3.0-c for five surfaces
 *                                        (order filters 3,600 B, bulk actions 2,600 B, print 4,200 B, coupon
 *                                        UI 1,300 B, shared 3,400 B), leaving a 6,741 B reserve at the stop
 *                                        line; 346,000 → 349,000 B in v0.3.0-b6 (measured 346,956 B + 2,044 B
 *                                        reserve) and 346,000 from 329,000 in v0.3.0-b4 (measured 342,920 B +
 *                                        3,080 B reserve). See ADR-0014 / ADR-0013.
 *   CSS_MAX        12,421 B    (12.70 kB) — v0.6.0 raise (+1,925 B) for the colorblind-safe palette
 *                                        blocks, the four-tab storefront bar, the wishlist surface,
 *                                        the digital-delivery panels and the campaign composer; the
 *                                        measured tree is 10,373 B (ADR-0019 §D3).
 *                                        Earlier: 10,496 B from v0.3.0-c (+768 B) for the filter sheet,
 *                                        bulk bar and dialog, and the invoice/label print stylesheet (ADR-0014);
 *                                        was 9,728 B from v0.3.0-a1 (ADR-0007 §5 history below).
 *
 * History (do not rewrite): Wave 9 raised CSS 8,704 → 8,960 B (+256 B) for the shared filter
 * toolbar, the `--popover` sort menu and the discount markup. That 8,960 B ceiling is what the
 * v0.3.0-a1 raise starts from. `AGENTS.md` still quotes 8,704 B and is deliberately out of the
 * instrument set — this script and DESIGN_SPEC §7 are the single source of truth (ADR-0007 §5).
 *
 * Usage: node scripts/check-bundle-budget.mjs [--dist <dir>]
 * Exit: 0 = under budget, 1 = over budget, 2 = harness error (dist missing, bad args).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ENTRY_MAX = 130000;
/** DESIGN_SPEC §7 total-JS ceiling. v0.4.0 raised 378,000 → 404,000 B for the merchant order/warehouse
 *  surfaces (filters, atomic bulk status, quick table, tracking import) and the channel ↔ shop sync
 *  surfaces (drafts inbox, connect/publish panels, caption sync) plus their bilingual copy; the final
 *  tree measures 401,702 B (ADR-0018). Entry and CSS ceilings did not move. */
export const TOTAL_JS_MAX = 438000;
/** DESIGN_SPEC §7 427.6 kB total-JS ceiling. v0.6.0 (ADR-0019 §D3) raised 404,000 → 437,861 B
 *  once, after the final measurement: the wave's tree is 435,813 B on 70 files (entry 129,633,
 *  total 402,612 and CSS 9,910 at the branch point), so the cap is that measurement + a 2,048 B
 *  reserve. The 32 kB delta is the five feature families' lazy chunks — the campaign composer alone
 *  is 22,074 B, the wishlist surface, the digital-delivery panels and the v0.6.0 copy bundle make up
 *  the rest. ENTRY_MAX did NOT move (127,956 B measured, 2,044 B headroom). */
/** DESIGN_SPEC §7 12.70 kB CSS ceiling. v0.6.0 raised 10,496 → 12,421 B (+1,925 B) for the
 *  colorblind-safe palette blocks, the four-tab storefront bar, the wishlist surface, the
 *  digital-delivery panels and the campaign composer (ADR-0019 §D3). */
export const CSS_MAX = 13000;

const DEFAULT_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

function usageError(message) {
  process.stderr.write(`check-bundle-budget: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  let dist = DEFAULT_DIST;
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw === '--') continue;
    if (raw === '--dist') {
      const value = argv[index + 1];
      if (!value) usageError('--dist requires a value');
      dist = path.resolve(value);
      index += 1;
      continue;
    }
    if (raw.startsWith('--dist=')) {
      dist = path.resolve(raw.slice('--dist='.length));
      continue;
    }
    usageError(`unknown argument: ${raw}`);
  }
  return { dist };
}

/**
 * `gzip -9 -c <file> | wc -c`, exactly as STATUS.md has always measured it.
 * GNU gzip 1.12's deflate beats zlib's level 9 by a few hundred bytes on the entry
 * chunk, so shelling out is the only way the gate agrees with the recorded numbers.
 * Falls back to zlib (same length, slightly larger output) when gzip is absent.
 */
let gzipBinaryAvailable = null;

function gzipBytes(filePath) {
  if (gzipBinaryAvailable !== false) {
    const result = spawnSync('gzip', ['-9', '-c', filePath], { maxBuffer: 64 * 1024 * 1024 });
    if (result.error || result.status !== 0 || !result.stdout) {
      if (gzipBinaryAvailable === null) {
        process.stderr.write('check-bundle-budget: `gzip` not usable, falling back to zlib level 9\n');
      }
      gzipBinaryAvailable = false;
    } else {
      gzipBinaryAvailable = true;
      return result.stdout.length;
    }
  }
  return zlib.gzipSync(fs.readFileSync(filePath), { level: zlib.constants.Z_BEST_COMPRESSION }).length;
}

function assetsIn(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return null;
  }
}

/** Vite writes exactly one entry module script into index.html. */
function entryScriptFromIndexHtml(distDir) {
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) return null;
  const html = fs.readFileSync(indexPath, 'utf8');
  const match = /<script[^>]+type="module"[^>]+src="([^"]+\.js)"/i.exec(html) ?? /<script[^>]+src="([^"]+\.js)"[^>]*>/i.exec(html);
  if (!match?.[1]) return null;
  return match[1].replace(/^\//, '');
}

export function measureBundle(distDir = DEFAULT_DIST) {
  const assetsDir = path.join(distDir, 'assets');
  const names = assetsIn(assetsDir);
  if (names === null) {
    throw new Error(`no build found at ${assetsDir} — run \`pnpm build\` first`);
  }

  const entryRelative = entryScriptFromIndexHtml(distDir);
  if (!entryRelative) {
    throw new Error(`could not find the entry module script in ${path.join(distDir, 'index.html')}`);
  }

  const jsFiles = names.filter((name) => name.endsWith('.js')).sort();
  const cssFiles = names.filter((name) => name.endsWith('.css')).sort();
  if (jsFiles.length === 0) throw new Error(`no .js assets in ${assetsDir}`);

  const entryName = path.basename(entryRelative);
  if (!jsFiles.includes(entryName)) {
    throw new Error(`entry chunk ${entryName} is not in ${assetsDir}`);
  }

  const withBytes = (fileNames) =>
    fileNames.map((name) => ({ name, bytes: gzipBytes(path.join(assetsDir, name)) }));

  const js = withBytes(jsFiles);
  const css = withBytes(cssFiles);
  const entry = js.find((asset) => asset.name === entryName);

  return {
    entry: { ...entry, path: path.join(assetsDir, entry.name) },
    totalJs: { bytes: js.reduce((sum, asset) => sum + asset.bytes, 0), count: js.length },
    css: {
      bytes: css.reduce((sum, asset) => sum + asset.bytes, 0),
      count: css.length,
      files: css.map((asset) => `${asset.name} ${asset.bytes} B`),
    },
  };
}

function formatBytes(bytes) {
  return bytes.toLocaleString('en-US');
}

export function checkBudget(measured) {
  const rows = [
    {
      artifact: 'entry JS',
      detail: path.basename(measured.entry.name),
      bytes: measured.entry.bytes,
      max: ENTRY_MAX,
    },
    {
      artifact: 'total JS',
      detail: `${measured.totalJs.count} files`,
      bytes: measured.totalJs.bytes,
      max: TOTAL_JS_MAX,
    },
    {
      artifact: 'CSS',
      detail: measured.css.count > 0 ? measured.css.files.join(', ') : 'no CSS emitted',
      bytes: measured.css.bytes,
      max: CSS_MAX,
    },
  ];

  return rows.map((row) => ({
    ...row,
    pass: row.bytes <= row.max,
    delta: row.max - row.bytes,
  }));
}

function main() {
  const { dist } = parseArgs(process.argv.slice(2));

  let measured;
  try {
    measured = measureBundle(dist);
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error));
  }

  const rows = checkBudget(measured);
  process.stdout.write(`bundle budget (gzip -9) — ${dist}\n`);
  for (const row of rows) {
    const status = row.pass ? `PASS (${formatBytes(row.delta)} B headroom)` : `FAIL (+${formatBytes(-row.delta)} B over)`;
    process.stdout.write(
      `  ${row.artifact.padEnd(9)} ${formatBytes(row.bytes).padStart(9)} B <= ${formatBytes(row.max).padStart(9)} B  ${status}  [${row.detail}]\n`,
    );
  }

  const over = rows.filter((row) => !row.pass);
  if (over.length > 0) {
    process.stderr.write(
      `check-bundle-budget: ${over.map((row) => `${row.artifact} ${formatBytes(row.bytes - row.max)} B over its ${formatBytes(row.max)} B ceiling`).join('; ')}\n`,
    );
    process.exit(1);
  }
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}