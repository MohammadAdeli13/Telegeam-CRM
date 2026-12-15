#!/usr/bin/env node
/**
 * ui-audit-v040 — the v0.4.0 audit gate: every `v040-*` fixture × fa|en × light|dark,
 * plus one high-contrast pass on the routes that own a theme surface.
 *
 * Why a wrapper instead of eight hand-typed commands: the seven `audit-fixtures/v040-*.json`
 * scenarios shipped in the v0.4.0 wave with no documented command and no `package.json`
 * script, so the §10 precondition (“`ui:audit` ×4, zero geometric FAILs”) could not be
 * asserted by anyone (QA review 2026-12-14 §B2). This file is that command.
 *
 * What it does, per fixture:
 *   1. finds (or starts) a preview server for the built `dist/`;
 *   2. runs `scripts/ui-visual-audit.mjs` with the fixture's own route and mode matrix;
 *   3. reads the harness' `report.json`, counts FAIL rows and records every offender;
 *   4. writes a per-group contact sheet (PNG) and one top-level contact sheet.
 *
 * The sweep FAILS (exit 1) on any FAIL row in any mode. A geometric exception is only
 * ever accepted through `EXCEPTIONS` below — an explicit, documented rule, never a
 * silent skip.
 *
 * Usage:
 *   pnpm build && pnpm audit:v040                     # starts `vite preview` itself
 *   pnpm audit:v040 -- --base-url http://127.0.0.1:4179
 *   pnpm audit:v040 -- --fixture v040-channel-drafts --no-montage
 *
 * Exit: 0 = 0 FAIL rows, 1 = at least one FAIL row, 2 = harness error (no dist, no
 * server, Playwright missing, fixture missing).
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolvePlaywright } from './lib/audit-playwright.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(HERE, '..');
const AUDIT_SCRIPT = path.join(HERE, 'ui-visual-audit.mjs');
const FIXTURE_DIR = path.join(HERE, 'audit-fixtures');
const DEFAULT_OUT = path.resolve(FRONTEND_ROOT, '..', 'docs', 'evidence', 'v040-audit');
const DEFAULT_PORT = 4179;

/** Every mode the 375 px gate judges. `contrast` is the third theme mode (ADR-0020). */
const BASE_MODES = ['fa-light', 'fa-dark', 'en-light', 'en-dark'];
const CONTRAST_MODES = ['fa-contrast', 'en-contrast'];

/**
 * Fixture → route → page group.
 *
 * A fixture file carries the session/api scenario and the readback anchor, never the
 * route (the harness takes `--route` on the command line), so the mapping lives here.
 * `contrast: true` adds the fa/en `contrast` pass — the routes whose palette the owner
 * reviewed by hand: shop settings (the theme picker renders in the chrome toolbar on
 * this route, so the contrast frames include it) and the PDP.
 */
const FIXTURES = [
  { file: 'v040-settings-channel.json', route: '/merchant/settings', group: 'merchant-channel', contrast: true },
  { file: 'v040-channel-drafts.json', route: '/merchant/channel/drafts', group: 'merchant-channel' },
  { file: 'v040-channel-draft-review.json', route: '/merchant/channel/drafts', group: 'merchant-channel' },
  { file: 'v040-prepared-post.json', route: '/merchant/products', group: 'merchant-channel' },
  { file: 'v040-orders-quick-table.json', route: '/merchant/orders', group: 'merchant-orders' },
  { file: 'v040-orders-print-label.json', route: '/merchant/orders', group: 'merchant-orders' },
  { file: 'v040-cart-clear-confirm.json', route: '/s/noor-gallery/cart', group: 'storefront' },
  {
    file: 'v040-pdp-out-of-stock.json',
    route: '/s/noor-gallery/products/33333333-3333-4333-8333-333333333333',
    group: 'storefront',
    contrast: true,
  },
];

/**
 * Documented exceptions — the ONLY way a measured control may stay below 44 px.
 *
 * Rule applied (DESIGN_SPEC §4): the 44 px minimum is a *hit-target* rule. A control
 * that is a text or badge target painted inside a row whose own clickable surface is
 * already ≥ 44 px tall, and whose smallest side is short only because the target is a
 * word or a pill, is accepted here with the measurement recorded — never skipped.
 *
 * Shape: { fixture, check, selector, reason }. `selector` is a substring of the
 * harness' `shortPath()` label; `check` is the failing check name. A row that matches
 * nothing is reported as STALE so an exception cannot outlive its offender.
 */
const EXCEPTIONS = [];

function displayPath(target) {
  const relative = path.relative(FRONTEND_ROOT, target);
  return relative.startsWith('..') ? target : relative;
}

function usageError(message) {
  process.stderr.write(`ui-audit-v040: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = { baseUrl: null, outDir: DEFAULT_OUT, fixture: null, montage: true, serve: true, port: DEFAULT_PORT };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw === '--') continue;
    if (raw === '--no-montage') {
      options.montage = false;
      continue;
    }
    if (raw === '--no-serve') {
      options.serve = false;
      continue;
    }
    const equalsAt = raw.indexOf('=');
    const name = equalsAt === -1 ? raw.slice(2) : raw.slice(2, equalsAt);
    const value = equalsAt === -1 ? argv[(index += 1)] : raw.slice(equalsAt + 1);
    if (!['base-url', 'out-dir', 'fixture', 'port'].includes(name)) usageError(`unknown flag: ${raw}`);
    if (typeof value !== 'string' || value.length === 0) usageError(`--${name} requires a value`);
    if (name === 'base-url') options.baseUrl = value.replace(/\/+$/, '');
    else if (name === 'out-dir') options.outDir = path.resolve(value);
    else if (name === 'fixture') options.fixture = value;
    else options.port = Number(value);
  }
  if (!Number.isInteger(options.port) || options.port <= 0) usageError(`--port must be a positive integer`);
  return options;
}

/* ------------------------------------------------------------- server */

async function reachable(origin) {
  try {
    const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(2_000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function findServer(options) {
  if (options.baseUrl) {
    if (!(await reachable(options.baseUrl))) {
      usageError(`no server answering at ${options.baseUrl} — build and preview first, or drop --base-url to let this script start one`);
    }
    return { origin: options.baseUrl, child: null };
  }

  for (const candidate of [`http://127.0.0.1:${options.port}`, `http://localhost:${options.port}`]) {
    if (await reachable(candidate)) return { origin: candidate, child: null };
  }
  if (!options.serve) usageError(`no server answering on port ${options.port} and --no-serve was given`);

  const viteBin = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) usageError('node_modules/vite is missing — run `pnpm install` first');
  if (!fs.existsSync(path.join(FRONTEND_ROOT, 'dist', 'index.html'))) {
    usageError('dist/index.html is missing — run `pnpm build` first');
  }

  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(options.port), '--strictPort'],
    { cwd: FRONTEND_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const origin = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await reachable(origin)) return { origin, child };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill('SIGTERM');
  usageError(`\`vite preview\` did not answer on ${origin} within 30s`);
}

/* ------------------------------------------------------------ audit */

function modesFor(fixture) {
  return fixture.contrast ? [...BASE_MODES, ...CONTRAST_MODES] : [...BASE_MODES];
}

function runFixture(fixture, index, total, options, origin) {
  const slug = path.basename(fixture.file, '.json');
  const outDir = path.join(options.outDir, fixture.group, slug);
  fs.mkdirSync(outDir, { recursive: true });

  const modes = modesFor(fixture);
  const args = [
    AUDIT_SCRIPT,
    '--base-url', origin,
    '--route', fixture.route,
    '--mock-tma',
    '--fixtures', path.join(FIXTURE_DIR, fixture.file),
    '--out-dir', outDir,
    '--modes', modes.join(','),
  ];

  process.stdout.write(`\n[${index + 1}/${total}] ${slug} — ${fixture.route} (${modes.length} modes)\n`);
  const result = spawnSync(process.execPath, args, { cwd: FRONTEND_ROOT, encoding: 'utf8' });
  if (result.status === 2) {
    process.stderr.write(result.stderr ?? '');
    usageError(`the audit harness failed on ${slug} (exit 2) — see the message above`);
  }

  const reportPath = path.join(outDir, 'report.json');
  if (!fs.existsSync(reportPath)) usageError(`the harness wrote no report.json for ${slug}`);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

  const modesReport = Object.entries(report.modes).map(([mode, entry]) => ({
    mode,
    pass: entry.pass === true,
    failures: entry.failures ?? [],
    touchDetail: entry.checks?.['touch-targets']?.detail ?? null,
  }));

  return {
    ...fixture,
    slug,
    outDir,
    modes: modes.map((mode) => ({ mode })),
    modesReport,
    failures: modesReport.flatMap((entry) => entry.failures.map((failure) => ({ ...failure, mode: entry.mode }))),
  };
}

/** Applies EXCEPTIONS; returns the rows that still count as failures. */
function applyExceptions(rows, fixtureSlug, used) {
  const remaining = [];
  for (const row of rows) {
    const exception = EXCEPTIONS.find(
      (candidate) =>
        candidate.fixture === fixtureSlug &&
        candidate.check === row.check &&
        (row.selector ?? '').includes(candidate.selector),
    );
    if (exception) {
      used.add(exception);
      continue;
    }
    remaining.push(row);
  }
  return remaining;
}

/* -------------------------------------------------------- montage */

function dataUri(file) {
  return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
}

/**
 * One PNG grid. Playwright is already a dependency of the audit harness (resolved from
 * the machine, not the project), so the montage reuses the same resolver.
 */
async function buildSheet(chromium, { title, cells, outFile, columns, width }) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1200 } });
    const page = await context.newPage();
    const figures = cells
      .map(
        (cell) => `
      <figure>
        <figcaption>${cell.label}</figcaption>
        <img src="${dataUri(cell.file)}" alt="${cell.label}" />
      </figure>`,
      )
      .join('');

    await page.setContent(
      `<!doctype html>
<html><head><meta charset="utf-8" /><style>
  html, body { margin: 0; background: #fff; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; padding: 16px; color: #111; }
  h1 { font-size: 16px; margin: 0 0 12px; }
  main { display: grid; grid-template-columns: repeat(${columns}, ${width}px); gap: 12px; align-items: start; }
  figure { margin: 0; padding: 6px; border: 1px solid #9ca3af; border-radius: 6px; background: #fff; }
  figcaption { font-size: 11px; font-weight: 600; padding: 0 0 6px; word-break: break-word; }
  img { display: block; width: ${width}px; height: auto; border: 1px solid #e5e7eb; }
</style></head>
<body><h1>${title}</h1><main>${figures}</main></body></html>`,
      { waitUntil: 'load' },
    );
    await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0), undefined, {
      timeout: 30_000,
    });
    await page.screenshot({ path: outFile, fullPage: true });
  } finally {
    await browser.close();
  }
}

async function writeMontages(results, options) {
  const chromium = await resolvePlaywright();
  if (!chromium) usageError('no Playwright module found — cannot build the contact sheets');

  const groups = [...new Set(results.map((result) => result.group))];
  const written = [];

  for (const group of groups) {
    const cells = results
      .filter((result) => result.group === group)
      .flatMap((result) =>
        result.modes.map(({ mode }) => ({
          label: `${result.slug} · ${mode}`,
          file: path.join(result.outDir, `${mode}.png`),
        })),
      )
      .filter((cell) => fs.existsSync(cell.file));
    const outFile = path.join(options.outDir, group, 'contact-sheet.png');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    await buildSheet(chromium, { title: `${group} — ${cells.length} modes, 375 px`, cells, outFile, columns: 4, width: 320 });
    written.push(outFile);
  }

  const topFile = path.join(options.outDir, 'contact-sheet.png');
  await buildSheet(chromium, {
    title: `v0.4.0 audit — ${results.length} fixtures, ${groups.length} groups`,
    cells: groups.map((group) => ({ label: group, file: path.join(options.outDir, group, 'contact-sheet.png') })),
    outFile: topFile,
    columns: 1,
    width: 1400,
  });
  written.push(topFile);
  return written;
}

/* ----------------------------------------------------------- main */

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const fixtures = options.fixture ? FIXTURES.filter((entry) => entry.file.includes(options.fixture)) : FIXTURES;
  if (fixtures.length === 0) usageError(`--fixture "${options.fixture}" matches no v040 fixture`);
  for (const fixture of fixtures) {
    if (!fs.existsSync(path.join(FIXTURE_DIR, fixture.file))) usageError(`missing fixture: ${fixture.file}`);
  }

  fs.mkdirSync(options.outDir, { recursive: true });
  const { origin, child } = await findServer(options);
  process.stdout.write(`audit:v040 — ${origin} → ${displayPath(options.outDir)}\n`);

  const results = [];
  try {
    for (const [index, fixture] of fixtures.entries()) {
      results.push(runFixture(fixture, index, fixtures.length, options, origin));
    }
  } finally {
    if (child) child.kill('SIGTERM');
  }

  /* ---- summary ---------------------------------------------------- */
  const rows = [];
  let failingModes = 0;
  let failingRows = 0;
  const usedExceptions = new Set();

  for (const result of results) {
    const remaining = applyExceptions(result.failures, result.slug, usedExceptions);
    const modesFailed = result.modesReport.filter((entry) => !entry.pass).length;
    failingModes += modesFailed;
    failingRows += remaining.length;
    rows.push({ result, remaining, modesFailed });
  }
  const staleExceptions = EXCEPTIONS.filter((candidate) => !usedExceptions.has(candidate)).length;

  const nameWidth = Math.max(...results.map((result) => result.slug.length), 'fixture'.length);
  const routeWidth = Math.max(...results.map((result) => result.route.length), 'route'.length);
  const rule = `${'-'.repeat(nameWidth)}  ${'-'.repeat(routeWidth)}  -----  ----------  ---------  ------`;
  const head = `${'fixture'.padEnd(nameWidth)}  ${'route'.padEnd(routeWidth)}  modes  fail-modes  fail-rows  status`;
  process.stdout.write(`\n${head}\n${rule}\n`);
  for (const { result, remaining, modesFailed } of rows) {
    const status = remaining.length === 0 ? 'PASS' : 'FAIL';
    process.stdout.write(
      `${result.slug.padEnd(nameWidth)}  ${result.route.padEnd(routeWidth)}  ${String(result.modesReport.length).padStart(5)}  ` +
        `${String(modesFailed).padStart(10)}  ${String(remaining.length).padStart(9)}  ${status}\n`,
    );
  }
  const totalModes = results.reduce((sum, result) => sum + result.modesReport.length, 0);
  process.stdout.write(
    `${rule}\n${''.padEnd(nameWidth)}  ${'TOTAL'.padEnd(routeWidth)}  ${String(totalModes).padStart(5)}  ` +
      `${String(failingModes).padStart(10)}  ${String(failingRows).padStart(9)}\n`,
  );

  if (failingRows > 0) {
    process.stdout.write('\nfailures:\n');
    for (const { result, remaining } of rows) {
      for (const row of remaining) {
        process.stdout.write(`  ${result.slug} [${row.mode}] ${row.check}: ${row.selector} — ${row.detail}\n`);
      }
    }
  }
  if (staleExceptions > 0) {
    process.stdout.write(`\nWARNING: ${staleExceptions} documented exception(s) matched no measured control — prune EXCEPTIONS.\n`);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    baseUrl: origin,
    fixtures: results.map((result) => ({
      fixture: result.file,
      route: result.route,
      group: result.group,
      modes: result.modesReport.map((entry) => ({ mode: entry.mode, pass: entry.pass, failures: entry.failures.length })),
      failures: result.failures,
      touchDetail: Object.fromEntries(result.modesReport.map((entry) => [entry.mode, entry.touchDetail])),
    })),
    totals: { modes: results.reduce((sum, result) => sum + result.modesReport.length, 0), failingModes, failingRows },
  };
  fs.writeFileSync(path.join(options.outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  const sheets = options.montage ? await writeMontages(results, options) : [];
  process.stdout.write(`\nsummary: ${displayPath(path.join(options.outDir, 'summary.json'))}\n`);
  for (const sheet of sheets) process.stdout.write(`contact sheet: ${displayPath(sheet)}\n`);

  process.stdout.write(
    failingRows === 0
      ? '\naudit:v040 PASS — 0 FAIL rows across every fixture and mode.\n'
      : `\naudit:v040 FAIL — ${failingRows} FAIL row(s) in ${failingModes} mode(s).\n`,
  );
  process.exitCode = failingRows === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`ui-audit-v040: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(2);
  });
}
