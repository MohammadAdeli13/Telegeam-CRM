#!/usr/bin/env node
/**
 * check-bundle-budget — the §7 hard gate, automated.
 *
 * Dependency-free: reads the `dist/` that `vite build` just produced, gzips every
 * artifact at level 9 (the same number `gzip -9 | wc -c` gives), and compares the
 * three bundles against the DESIGN_SPEC §7 ceilings.
 *
 *   ENTRY_MAX    128,000 B   (125 kB)  — the entry chunk referenced by index.html
 *   TOTAL_JS_MAX 307,200 B   (300 kB)  — every emitted .js, entry included. Raised
 *                                        from 291,840 B (285 kB) in Wave 7 with the
 *                                        owner's explicit approval; see
 *                                        docs/decisions/ADR-0006-total-js-ceiling-300kib.md
 *   CSS_MAX        8,960 B     (8.75 kB) — Wave 9 raise (+256 B), owner-approved:
 *                                 the shared filter toolbar / sort popover / discount
 *                                 markup needed 48 B over the old 8,704 B and the
 *                                 ceiling was lifted by the minimum amount that keeps
 *                                 a real margin (the design system stays under 9 kB;
 *                                 the owner's hard cap was 9,472 B).
 *
 * Usage: node scripts/check-bundle-budget.mjs [--dist <dir>]
 * Exit: 0 = under budget, 1 = over budget, 2 = harness error (dist missing, bad args).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ENTRY_MAX = 128000;
export const TOTAL_JS_MAX = 307200;
/** DESIGN_SPEC §7 8.5 kB CSS ceiling. Chunk 5 (C5-10) flipped this from the 9,728 B
 *  migration ceiling in the commit that measured the legacy CSS deleted (8,645 B). */
export const CSS_MAX = 8960;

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
