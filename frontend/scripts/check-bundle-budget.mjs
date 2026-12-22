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
 *   TOTAL_JS_MAX 489,596 B   (478.12 kB) — every emitted .js, entry included. Latest raise:
 *                                        v0.10.0 PR-2 482,132 → 489,596 B (ADR-0028) at
 *                                        488,370 B observed on 86 files; 1,226 B headroom.
 *                                        Entry measures 129,922 B (78 B headroom) and CSS
 *                                        11,184 B (1,816 B headroom); ENTRY_MAX and CSS_MAX
 *                                        did NOT move. Per-chunk gzip -9 bytes can vary by build; the aggregate above ADR-0028 is the synchronized baseline.
 *                                        Prior: v0.9.0 PR-2 474,000 → 482,132 B (ADR-0027) at
 *                                        481,302 B measured on 83 files; the retained ceiling
 *                                        leaves 830 B headroom (within the requested ≤1,500 B).
 *                                        Entry measures 129,357 B (643 B headroom) and CSS
 *                                        11,160 B (1,840 B headroom); ENTRY_MAX and CSS_MAX
 *                                        did NOT move. The variant bulk builder and digital
 *                                        delivery sheet remain lazy chunks.
 *                                        Prior: v0.8.0 PR-2 (RBAC) 459,309 → 472,275 B (ADR-0025) at
 *                                        471,275 B measured on 79 files; cap =
 *                                        `Math.min(474_000, measurement + 1_000)` (owner rule:
 *                                        ≤1,000 B headroom). ENTRY_MAX and CSS_MAX did NOT move in
 *                                        that wave (128,997 B entry / 11,029 B CSS measured).
 *                                        Earlier: 459,309 B from 458,000 B (ADR-0024) — the
 *                                        ui-light-mode sweep; set 458,000 B from 449,000 B
 *                                        (ADR-0023, v0.7.0 PR-2) at 457,309 B measured on 76
 *                                        files.
 *                                        Earlier: 449,000 B from 438,000 B
 *                                        in the v0.4.0 QA sweep (ADR-0021): the five merged frontend
 *                                        lanes left 447,391 B on 74 files and consolidation measures
 *                                        448,153 B, ≈5,016 B of it the four lazy bilingual copy
 *                                        bundles (storefront 968, merchant-a 976, merchant-b 3,072,
 *                                        theme picker inlined) — the price of keeping the new
 *                                        strings out of the frozen entry. Cap = measurement + 847 B
 *                                        (owner rule: ≤1,000 B headroom). Pruning 14 dead/shadowed
 *                                        leaves reclaimed 494 raw B / ≈0 B gzip; the four-loader
 *                                        merge measured −577 B but +2–3 kB per route, rejected.
 *                                        ENTRY_MAX and CSS_MAX did NOT move (128,497 B and 10,849 B).
 *                                        ADR-0021: +11,000 B total-JS allowance for four lazy copy bundles; entry/CSS unchanged.
 *                                        Earlier: 438,000 B from 404,000 B in v0.6.0 (ADR-0019 §D3).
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
 *   CSS_MAX        13,000 B    (12.70 kB) — v0.6.0 raise (+2,504 B) for the colorblind-safe palette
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
/** DESIGN_SPEC §7 total-JS ceiling. One raise per wave, always after the final measured build:
 *  v0.4.0 378,000 → 404,000 B (ADR-0018), v0.6.0 404,000 → 438,000 B (ADR-0019 §D3),
 *  the v0.4.0 QA sweep 438,000 → 449,000 B (ADR-0021), v0.7.0 PR-2 449,000 → 458,000 B
 *  (ADR-0023), the ui-light-mode sweep 458,000 → 459,309 B (ADR-0024), and v0.8.0 PR-2
 *  459,309 → 472,275 B (ADR-0025), v0.8.2 472,275 → 474,000 B (ADR-0026), v0.9.0 PR-2
 *  474,000 → 482,132 B (ADR-0027), and v0.10.0 PR-2 482,132 → 489,596 B (ADR-0028).
 *  The raise before the latest was the ui-light-mode Phase 2 sweep: Phase 1's light-mode engine branch left the
 *  tree at 458,354 B (354 B over 458,000) and the Phase 2 typography/radius/geometry sweep lands
 *  it on 458,309 B — cap = `Math.min(460_000, measurement + 1_000)` = 459,309 B (owner rule:
 *  ≤1,000 B headroom). The engine branch is the irreducible part: every light path has to resolve
 *  its own `--background`/`--card`/`--border` trio at runtime, and it is already branch-coded, so
 *  no chunk can be reshuffled to hide the bytes. ENTRY_MAX did NOT move (127,957 B measured,
 *  2,043 B headroom); CSS did not move either (10,949 B measured; ADR-0019 §D3, ADR-0014 for the
 *  earlier CSS history).
 *  v0.8.0 PR-2 (RBAC): the branch measured 458,326 B at 4be4989 on this toolchain and the final
 *  tree measures 471,275 B on 79 files, so cap = `Math.min(474_000, measurement + 1_000)` =
 *  472,275 B (1,000 B headroom). Every byte is lazy: the three new chunks are `StaffSectionBody`
 *  4,695 B, `i18n-v080-staff` 3,702 B and `InviteAcceptPage` 2,330 B (gzip -9). The entry chunk
 *  moved 127,944 → 128,997 B (+1,053 B, 1,003 B headroom) for the permission hook, the deep-link
 *  branch and the no-access panel, under the unchanged 130,000 B ceiling. CSS did NOT move
 *  (11,029 B measured). An earlier measurement of the same wave (471,187 B total / 129,003 B
 *  entry) predates the owner-only `ownerLocked` review fix in `MerchantSettingsPage`, which
 *  shifted the total by +88 B and the entry by −6 B; the cap was re-derived from the final build
 *  by the same measurement + 1,000 B rule.
 *  v0.8.2 (focused fix pack): the tree measures 473,035 B on 80 files, 760 B over the previous
 *  ceiling, so cap = `Math.min(474_000, measurement + 1_000)` = 474,000 B (the wall binds; 965 B
 *  headroom). The raise is the wave brief's §3 allowance (≤ +2,500 B, measured, after an
 *  optimisation pass). No chunk was reshuffled and no feature was cut: the +1,497 B against the
 *  v0.8.1 tree (471,538 B) is the mandatory behaviour in `ProductImageFrame` (+626 B),
 *  `QuickOrderTable` (+561 B), `cart` (+295 B) and the caption decoder/remaining wiring.
 *  ENTRY_MAX (129,132 B measured, 868 B headroom) and CSS_MAX (11,160 B measured) did NOT move.
 *  v0.10.0 PR-2 (ADR-0028): the observed final production output is 488,370 B on 86 JS files;
 *  the 489,596 B ceiling leaves 1,226 B headroom. Entry measures 129,922 B
 *  (78 B headroom) and CSS 11,184 B (1,816 B headroom); their 130,000 B and 13,000 B
 *  ceilings remain unchanged. Per-chunk gzip -9 bytes vary by build; this aggregate is the baseline.
 *  v0.9.0 PR-2 (ADR-0027): final production output measured 481,302 B on 83 JS files;
 *  the 482,132 B ceiling left 830 B headroom. Entry measured 129,357 B (643 B headroom)
 *  and CSS 11,160 B (1,840 B headroom); their ceilings did not move.
 *  Every raise is its own reviewed diff: ADR-0006 / ADR-0007 / ADR-0011 / ADR-0012 / ADR-0013 /
 *  ADR-0014 / ADR-0016 / ADR-0018 / ADR-0019 / ADR-0021 / ADR-0023 / ADR-0024 / ADR-0025 /
 *  ADR-0026 / ADR-0027 / ADR-0028. */
export const TOTAL_JS_MAX = 489596;
/** DESIGN_SPEC §7 12.70 kB CSS ceiling. v0.6.0 raised 10,496 → 13,000 B (+2,504 B) for the
 *  colorblind-safe palette blocks, the four-tab storefront bar, the wishlist surface, the
 *  digital-delivery panels and the campaign composer (ADR-0019 §D3); measures 10,849 B. */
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