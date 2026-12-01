#!/usr/bin/env node
/**
 * ui-visual-audit — mobile visual/structural audit harness.
 *
 * Contract: `docs/requests/ui-foundation-step3.md` §4. Produces, for every mode in
 * the fa/en x light/dark matrix, a per-check pass/fail record plus a full-page PNG,
 * then a 2x2 contact sheet. No dependencies are added: Playwright is resolved from
 * the machine (PLAYWRIGHT_MODULE, local install, npx cache, or the nvm global root).
 *
 * Usage:
 *   node scripts/ui-visual-audit.mjs --base-url http://127.0.0.1:5173 --route /auth [--mock-tma]
 *
 * Exit codes: 0 = every mode passed, 1 = at least one check failed, 2 = harness error
 * (bad flags, Playwright missing, navigation failure, timeout).
 *
 * This file only observes the running app: it never imports or modifies `src/`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const USAGE = `Usage:
  node scripts/ui-visual-audit.mjs --base-url <origin> --route <path> [--out-dir <dir>] [--mock-tma]

Flags:
  --base-url <origin>   Required. Origin of a running dev/preview server (no trailing slash).
  --route <path>        Required. App path to audit, e.g. /auth.
  --out-dir <dir>       Optional. Report + PNG destination. Default: /tmp/ui-audit/<slug>.
  --mock-tma            Optional. Inject a fake window.Telegram.WebApp (initData + themeParams).
`;

const VIEWPORT = { width: 375, height: 812 };
const DEVICE_SCALE_FACTOR = 2;
const MODE_TIMEOUT_MS = 60_000;
const NAV_TIMEOUT_MS = 45_000;
const STATE_TIMEOUT_MS = 15_000;
const TOUCH_TARGET_MIN = 44;
const INPUT_FONT_MIN = 16;

/** §4.3 — the four modes, one browser context each. */
const MODES = [
  { name: 'fa-light', lang: 'fa', theme: 'light', dir: 'rtl' },
  { name: 'fa-dark', lang: 'fa', theme: 'dark', dir: 'rtl' },
  { name: 'en-light', lang: 'en', theme: 'light', dir: 'ltr' },
  { name: 'en-dark', lang: 'en', theme: 'dark', dir: 'ltr' },
];

/** §4.4 — these five keys, in this order, always present in `report.json`. */
const CHECK_NAMES = [
  'no-horizontal-scroll',
  'touch-targets',
  'input-font-size',
  'direction-and-images',
  'sticky-header-z-order',
];

/** Interactive controls in scope for the 44x44 touch-target check. */
const TOUCH_SELECTOR = [
  'a[href]',
  'button',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="submit"]',
  'input[type="button"]',
  'select',
  'summary',
  'label[for]',
].join(', ');

/** Header candidates for the sticky z-order probe. */
const HEADER_SELECTOR = 'header, [data-slot="header"]';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function usageError(message) {
  process.stderr.write(`ui-visual-audit: ${message}\n\n${USAGE}`);
  process.exit(2);
}

/* ------------------------------------------------------------------ CLI */

function parseArgs(argv) {
  const options = { mockTma: false, outDir: null, baseUrl: null, route: null };
  const known = new Set(['base-url', 'route', 'out-dir', 'mock-tma']);

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    // A lone `--` is the npm/pnpm argument separator; npm strips it, pnpm forwards it.
    if (raw === '--') {
      continue;
    }
    if (typeof raw !== 'string' || !raw.startsWith('--')) {
      usageError(`unexpected argument: ${raw}`);
    }
    const equalsAt = raw.indexOf('=');
    const name = equalsAt === -1 ? raw.slice(2) : raw.slice(2, equalsAt);
    const inlineValue = equalsAt === -1 ? undefined : raw.slice(equalsAt + 1);

    if (!known.has(name)) {
      usageError(`unknown flag: --${name}`);
    }

    if (name === 'mock-tma') {
      if (inlineValue !== undefined) {
        usageError('--mock-tma does not take a value');
      }
      options.mockTma = true;
      continue;
    }

    const value = inlineValue ?? argv[index + 1];
    if (inlineValue === undefined) {
      index += 1;
    }
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
      usageError(`--${name} requires a value`);
    }

    if (name === 'base-url') options.baseUrl = value;
    else if (name === 'route') options.route = value;
    else options.outDir = value;
  }

  if (!options.baseUrl) usageError('--base-url is required');
  if (!options.route) usageError('--route is required');

  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(baseUrl)) {
    usageError(`--base-url must be an http(s) origin, got: ${options.baseUrl}`);
  }

  const route = options.route.startsWith('/') ? options.route : `/${options.route}`;

  return {
    baseUrl,
    route,
    outDir: options.outDir ? path.resolve(options.outDir) : path.join('/tmp', 'ui-audit', slugForRoute(route)),
    mockTma: options.mockTma,
  };
}

/** §4.1 — `/auth` -> `auth`, `/s/noor-gallery` -> `s-noor-gallery`, `/` -> `root`. */
function slugForRoute(route) {
  const slug = route
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'root';
}

/* ------------------------------------------------- Playwright resolution */

function listDirectory(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function playwrightProbes() {
  const probes = [];
  const envModule = process.env.PLAYWRIGHT_MODULE;
  if (envModule) {
    const resolved =
      fs.existsSync(envModule) && fs.statSync(envModule).isDirectory() ? path.join(envModule, 'index.mjs') : envModule;
    probes.push({
      label: `PLAYWRIGHT_MODULE -> ${resolved}`,
      load: () => import(pathToFileURL(resolved).href),
    });
  }

  probes.push({ label: "bare 'playwright'", load: () => import('playwright') });

  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  const npxCandidates = listDirectory(npxRoot)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(npxRoot, entry.name, 'node_modules', 'playwright', 'index.mjs'))
    .filter((file) => fs.existsSync(file))
    .sort();
  for (const file of npxCandidates) {
    probes.push({ label: file, load: () => import(pathToFileURL(file).href) });
  }

  const nvmRoot = '/usr/local/nvm/versions/node';
  const nvmCandidates = listDirectory(nvmRoot)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(nvmRoot, entry.name, 'lib', 'node_modules', 'playwright', 'index.mjs'))
    .filter((file) => fs.existsSync(file))
    .sort();
  for (const file of nvmCandidates) {
    probes.push({ label: file, load: () => import(pathToFileURL(file).href) });
  }

  return probes;
}

/** §4.2 — first hit wins; returns `chromium` or null. */
async function resolvePlaywright() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(os.homedir(), '.cache', 'ms-playwright');

  const errors = [];
  const probes = playwrightProbes();
  for (const probe of probes) {
    try {
      const module = await probe.load();
      const chromium = module.chromium ?? module.default?.chromium;
      if (chromium) {
        process.stdout.write(`Playwright: ${probe.label}\n`);
        return chromium;
      }
      errors.push(`${probe.label}: module loaded without a chromium export`);
    } catch (error) {
      errors.push(`${probe.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  process.stderr.write(
    [
      'ui-visual-audit: no Playwright module found. Probed, in order:',
      "  1. $PLAYWRIGHT_MODULE (path to the module dir or its index.mjs)",
      "  2. bare 'playwright'",
      '  3. ~/.npm/_npx/*/node_modules/playwright/index.mjs',
      '  4. /usr/local/nvm/versions/node/*/lib/node_modules/playwright/index.mjs',
      ...errors.map((entry) => `  - ${entry}`),
      '',
    ].join('\n'),
  );
  return null;
}

/* ------------------------------------------------------------- helpers */

function withTimeout(promise, milliseconds, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${milliseconds}ms`)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Page-side helpers installed once per document. They live in the browser only and are
 * used by every check, so each `page.evaluate` stays a single expression.
 */
function installDomHelpers() {
  const TRANSPARENT_BACKGROUND = /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*(?:,\s*0\s*)?\)$/i;

  function shortPath(element) {
    if (!element || !element.tagName) return 'unknown';
    const tag = element.tagName.toLowerCase();
    const classes = (element.getAttribute('class') ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3);
    return classes.length > 0 ? `${tag}.${classes.join('.')}` : tag;
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (element.hasAttribute('hidden')) return false;
    if (getComputedStyle(element).visibility === 'hidden') return false;
    if (element.closest('[aria-hidden="true"]')) return false;
    return true;
  }

  function isTransparentColour(value) {
    if (!value) return true;
    const normalised = value.replace(/\s+/g, '');
    return normalised === 'transparent' || TRANSPARENT_BACKGROUND.test(normalised);
  }

  /** §4.4(b) exclusion — inline text links only: display:inline, no fill, no borders. */
  function isInlineTextLink(element) {
    if (element.tagName.toLowerCase() !== 'a' || !element.hasAttribute('href')) return false;
    const style = getComputedStyle(element);
    if (style.display !== 'inline') return false;
    if (!isTransparentColour(style.backgroundColor)) return false;
    const borderWidths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
    return borderWidths.every((width) => width === '0px' || width === '');
  }

  function findStickyHeader() {
    const candidates = [...document.querySelectorAll('header, [data-slot="header"]')];
    return candidates.find((element) => {
      const style = getComputedStyle(element);
      const positioned = style.position === 'sticky' || style.position === 'fixed';
      return positioned && (style.top === '0px' || style.top === '0');
    });
  }

  window.__uiAudit = { shortPath, isVisible, isInlineTextLink, findStickyHeader };
}

async function nextFrame(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
}

/* -------------------------------------------------------------- checks */

/** (a) No horizontal overflow at 375 and 360 CSS px. */
async function checkNoHorizontalScroll(page) {
  const failures = [];
  const parts = [];
  let pass = true;

  for (const width of [VIEWPORT.width, 360]) {
    await page.setViewportSize({ width, height: VIEWPORT.height });
    await nextFrame(page);

    const result = await page.evaluate(() => {
      const helpers = window.__uiAudit;
      const offenders = [];
      for (const element of document.querySelectorAll('*')) {
        const rect = element.getBoundingClientRect();
        if (rect.right > window.innerWidth + 1 && offenders.length < 5) {
          offenders.push({ selector: helpers.shortPath(element), right: Math.round(rect.right * 10) / 10 });
        }
      }
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        offenders,
      };
    });

    const ok = result.scrollWidth <= result.innerWidth + 1;
    if (!ok) {
      pass = false;
      const offenderText =
        result.offenders.length > 0
          ? `; offenders: ${result.offenders.map((offender) => `${offender.selector} (right ${offender.right})`).join(', ')}`
          : '; no offending element identified';
      parts.push(`${width}px: scrollWidth ${result.scrollWidth} > ${result.innerWidth}${offenderText}`);
      for (const offender of result.offenders) {
        failures.push({
          check: 'no-horizontal-scroll',
          selector: offender.selector,
          detail: `right ${offender.right} > ${width}`,
        });
      }
    } else {
      parts.push(`${width}px: scrollWidth ${result.scrollWidth} <= ${result.innerWidth}`);
    }
  }

  await page.setViewportSize({ width: VIEWPORT.width, height: VIEWPORT.height });
  await nextFrame(page);

  return { pass, detail: parts.join('; '), failures };
}

/** (b) Every visible interactive control is at least 44x44 CSS px. */
async function checkTouchTargets(page) {
  const result = await page.evaluate((selector) => {
    const helpers = window.__uiAudit;
    const controls = [...document.querySelectorAll(selector)];
    const small = [];
    let checked = 0;
    let excluded = 0;

    for (const element of controls) {
      if (!helpers.isVisible(element)) continue;
      if (helpers.isInlineTextLink(element)) {
        excluded += 1;
        continue;
      }
      checked += 1;
      const rect = element.getBoundingClientRect();
      if (rect.width < 44 || rect.height < 44) {
        small.push({
          selector: helpers.shortPath(element),
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        });
      }
    }

    return { checked, excluded, small };
  }, TOUCH_SELECTOR);

  const pass = result.small.length === 0;
  const sample = result.small
    .slice(0, 5)
    .map((item) => `${item.selector} ${item.width}x${item.height}`)
    .join(', ');
  const detail =
    `${result.checked} controls, ${result.excluded} inline links excluded` +
    (pass ? '' : `, ${result.small.length} below 44x44 (${sample}${result.small.length > 5 ? ', …' : ''})`);

  const failures = result.small.map((item) => ({
    check: 'touch-targets',
    selector: item.selector,
    detail: `${item.width}x${item.height} < 44x44`,
  }));

  return { pass, detail, failures };
}

/** (c) Visible form fields use >= 16px type (DESIGN_SPEC §3, iOS auto-zoom). */
async function checkInputFontSize(page) {
  const result = await page.evaluate(() => {
    const helpers = window.__uiAudit;
    const fields = [...document.querySelectorAll('input, select, textarea')].filter(
      (element) => !(element.tagName.toLowerCase() === 'input' && element.getAttribute('type') === 'hidden'),
    );

    const measured = [];
    for (const field of fields) {
      if (!helpers.isVisible(field)) continue;
      const fontSize = Number.parseFloat(getComputedStyle(field).fontSize);
      measured.push({
        selector: helpers.shortPath(field),
        fontSize: Number.isFinite(fontSize) ? Math.round(fontSize * 10) / 10 : 0,
      });
    }

    return measured;
  });

  if (result.length === 0) {
    return { pass: true, detail: 'no visible fields', failures: [] };
  }

  const min = Math.min(...result.map((field) => field.fontSize));
  const tooSmall = result.filter((field) => field.fontSize < INPUT_FONT_MIN);
  const pass = tooSmall.length === 0;

  return {
    pass,
    detail: `${result.length} fields, min ${min}px${pass ? '' : `, ${tooSmall.length} below ${INPUT_FONT_MIN}px`}`,
    failures: tooSmall.map((field) => ({
      check: 'input-font-size',
      selector: field.selector,
      detail: `${field.fontSize}px < ${INPUT_FONT_MIN}px`,
    })),
  };
}

/** (d) Document direction matches the mode and no image is broken. */
async function checkDirectionAndImages(page, mode) {
  const result = await page.evaluate(() => ({
    dir: document.documentElement.getAttribute('dir'),
    broken: [...document.images]
      .filter((image) => image.complete && image.naturalWidth === 0)
      .map((image) => image.currentSrc || image.src || '(inline image)'),
  }));

  const dirOk = result.dir === mode.dir;
  const imagesOk = result.broken.length === 0;
  const failures = [];

  if (!dirOk) {
    failures.push({
      check: 'direction-and-images',
      selector: 'html',
      detail: `dir=${result.dir ?? 'null'}, expected ${mode.dir}`,
    });
  }
  for (const source of result.broken) {
    failures.push({ check: 'direction-and-images', selector: 'img', detail: `broken image: ${source}` });
  }

  return {
    pass: dirOk && imagesOk,
    detail: `dir=${result.dir ?? 'null'} (expected ${mode.dir}), ${result.broken.length} broken images`,
    failures,
  };
}

/** (e) The sticky header stays above page content at the top of the viewport. */
async function checkStickyHeaderZOrder(page) {
  const header = await page.evaluate(() => {
    const element = window.__uiAudit.findStickyHeader();
    return element ? { found: true, selector: window.__uiAudit.shortPath(element) } : { found: false };
  });

  if (!header.found) {
    return { pass: true, detail: 'no sticky header on this route', failures: [] };
  }

  const scrollTarget = await page.evaluate(() => Math.min(600, document.documentElement.scrollHeight));
  await page.evaluate((y) => window.scrollTo(0, y), scrollTarget);
  await nextFrame(page);

  const samples = await page.evaluate(() => {
    const helpers = window.__uiAudit;
    const headerElement = helpers.findStickyHeader();
    const x = window.innerWidth / 2;
    return [8, 20, 40].map((y) => {
      const hit = document.elementFromPoint(x, y);
      const inside = Boolean(hit && headerElement && (hit === headerElement || headerElement.contains(hit)));
      return { y, inside, hit: hit ? helpers.shortPath(hit) : 'null' };
    });
  });

  await page.evaluate(() => window.scrollTo(0, 0));
  await nextFrame(page);

  const insideCount = samples.filter((sample) => sample.inside).length;
  const pass = insideCount === samples.length;
  const failures = samples
    .filter((sample) => !sample.inside)
    .map((sample) => ({
      check: 'sticky-header-z-order',
      selector: header.selector,
      detail: `elementFromPoint(x=center, y=${sample.y}) hit ${sample.hit}`,
    }));

  return {
    pass,
    detail: pass
      ? `${insideCount}/${samples.length} points inside header`
      : `${insideCount}/${samples.length} points inside header at scrollY ${scrollTarget}`,
    failures,
  };
}

/* -------------------------------------------------------------- runner */

async function auditMode(browser, options, mode) {
  const context = await browser.newContext({
    viewport: { ...VIEWPORT },
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(STATE_TIMEOUT_MS);

  try {
    // §4.3 — determinism: the app reads both keys before the first render.
    await context.addInitScript(
      ({ lang, theme, mockTelegram }) => {
        try {
          window.sessionStorage.setItem('telegram-crm:lang', lang);
          window.sessionStorage.setItem('telegram-crm:theme', theme);
        } catch {
          // about:blank / storage disabled — the state wait below will fail loudly.
        }

        if (mockTelegram) {
          window.Telegram = {
            WebApp: {
              initData:
                'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A1%7D&auth_date=1733000000&hash=mock',
              initDataUnsafe: { user: { id: 1, language_code: 'en', username: 'audit_bot' } },
              colorScheme: theme,
              themeParams: {},
              platform: 'android',
              version: '7.0',
              ready() {},
              expand() {},
              close() {},
              setHeaderColor() {},
              setBackgroundColor() {},
              openTelegramLink() {},
              openLink() {},
              requestContact() {},
              HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
              onEvent() {},
              offEvent() {},
            },
          };
        }
      },
      { lang: mode.lang, theme: mode.theme, mockTelegram: options.mockTma },
    );

    const url = `${options.baseUrl}${options.route}`;
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: NAV_TIMEOUT_MS });
    } catch (error) {
      throw new Error(`navigation to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    // §4.3 — wait for the real state, never a fixed sleep.
    await page.waitForFunction(
      ({ lang, theme, dir }) => {
        const root = document.documentElement;
        if (root.getAttribute('lang') !== lang || root.getAttribute('dir') !== dir) return false;
        if (root.classList.contains('dark') !== (theme === 'dark')) return false;
        const mount = document.getElementById('root');
        return Boolean(mount && mount.children.length > 0);
      },
      { lang: mode.lang, theme: mode.theme, dir: mode.dir },
      { timeout: STATE_TIMEOUT_MS },
    );
    await nextFrame(page);
    await page.evaluate(installDomHelpers);

    const checks = {};
    const failures = [];
    const results = [
      ['no-horizontal-scroll', () => checkNoHorizontalScroll(page)],
      ['touch-targets', () => checkTouchTargets(page)],
      ['input-font-size', () => checkInputFontSize(page)],
      ['direction-and-images', () => checkDirectionAndImages(page, mode)],
      ['sticky-header-z-order', () => checkStickyHeaderZOrder(page)],
    ];

    for (const [name, run] of results) {
      const result = await run();
      checks[name] = { pass: result.pass, detail: result.detail };
      failures.push(...result.failures);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    await nextFrame(page);
    await page.screenshot({ path: path.join(options.outDir, `${mode.name}.png`), fullPage: true });

    const pass = CHECK_NAMES.every((name) => checks[name]?.pass === true);
    return { pass, checks, failures };
  } finally {
    await context.close();
  }
}

/** §4.5 — 2x2 contact sheet, built inside Playwright from base64 data URIs. */
async function writeContactSheet(browser, outDir) {
  const context = await browser.newContext({ viewport: { width: 810, height: 1200 } });
  const page = await context.newPage();

  try {
    const cells = MODES.map((mode) => {
      const file = path.join(outDir, `${mode.name}.png`);
      const base64 = fs.readFileSync(file).toString('base64');
      return { label: mode.name, src: `data:image/png;base64,${base64}` };
    });

    const cellMarkup = cells
      .map(
        (cell) => `
        <figure>
          <figcaption>${cell.label}</figcaption>
          <img src="${cell.src}" alt="${cell.label} audit screenshot" />
        </figure>`,
      )
      .join('');

    await page.setContent(
      `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; background: #fff; }
      body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; padding: 16px; }
      main { display: grid; grid-template-columns: repeat(2, max-content); gap: 16px; }
      figure { margin: 0; padding: 8px; border: 1px solid #9ca3af; background: #fff; border-radius: 6px; }
      figcaption { font-size: 13px; font-weight: 600; padding: 2px 2px 8px; color: #111; }
      img { display: block; width: 375px; height: auto; border: 1px solid #e5e7eb; }
    </style>
  </head>
  <body><main>${cellMarkup}</main></body>
</html>`,
      { waitUntil: 'load' },
    );

    await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0), undefined, {
      timeout: STATE_TIMEOUT_MS,
    });
    await page.screenshot({ path: path.join(outDir, 'contact-sheet.png'), fullPage: true });
  } finally {
    await context.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(options.outDir, { recursive: true });

  const chromium = await resolvePlaywright();
  if (!chromium) {
    process.exit(2);
  }

  let browser;
  try {
    try {
      browser = await chromium.launch();
    } catch (error) {
      throw new Error(`could not launch Chromium: ${error instanceof Error ? error.message : String(error)}`);
    }

    const modes = {};
    for (const mode of MODES) {
      const result = await withTimeout(auditMode(browser, options, mode), MODE_TIMEOUT_MS, `mode ${mode.name}`);
      modes[mode.name] = result;
      const failedChecks = CHECK_NAMES.filter((name) => result.checks[name]?.pass !== true);
      const status = result.pass ? 'PASS' : `FAIL (${failedChecks.join(', ')})`;
      process.stdout.write(`${mode.name.padEnd(9)} ${status}\n`);
    }

    const report = {
      baseUrl: options.baseUrl,
      route: options.route,
      outDir: options.outDir,
      generatedAt: new Date().toISOString(),
      modes,
    };
    fs.writeFileSync(path.join(options.outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    await writeContactSheet(browser, options.outDir);

    const allPass = MODES.every((mode) => modes[mode.name].pass === true);
    process.stdout.write(`report: ${path.join(options.outDir, 'report.json')}\n`);
    process.stdout.write(`screenshots: ${MODES.map((mode) => `${mode.name}.png`).join(', ')}, contact-sheet.png\n`);
    process.exitCode = allPass ? 0 : 1;
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

main().catch((error) => {
  fail(`ui-visual-audit: ${error instanceof Error ? error.message : String(error)}`);
});
