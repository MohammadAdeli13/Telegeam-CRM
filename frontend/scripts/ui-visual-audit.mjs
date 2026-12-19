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
import path from 'node:path';
import { resolvePlaywright } from './lib/audit-playwright.mjs';
import { evaluateTouchTarget, hasNoPaintBox, TOUCH_TARGET_MIN } from './lib/audit-touch-target.mjs';
import { NON_TEXT_INPUT_TYPES } from './lib/audit-input-font.mjs';
import {
  CANVAS_HUE_TOLERANCE,
  CANVAS_SATURATION_TOLERANCE,
  evaluateThemeTokens,
  hueOf,
  parseColor,
  relativeLuminance,
  saturationOf,
  THEME_TOKEN_NAMES,
} from './lib/theme-invariants.mjs';
import { THEME_PROFILES } from './lib/tg-theme-profiles.mjs';
import { evaluateGeometry } from './lib/audit-geometry.mjs';

/**
 * The client-palette table now lives in `./lib/tg-theme-profiles.mjs` (pure data,
 * importable without a browser). It is re-exported here so the move stays
 * invisible to anything that imported the harness.
 */
export { THEME_PROFILES };

const USAGE = `Usage:
  node scripts/ui-visual-audit.mjs --base-url <origin> --route <path> [--out-dir <dir>] [--mock-tma]
      [--fixtures <path> | --init-data <raw>] [--expect <selector>] [--expect-min <n>]
      [--modes <list>] [--shot-suffix <s>]
      [--hostile-tg-theme] [--tg-theme <profile>] [--probe <selector>]... [--reach <selector>]...

Flags:
  --base-url <origin>   Required. Origin of a running dev/preview server (no trailing slash).
  --route <path>        Required. App path to audit, e.g. /auth.
  --out-dir <dir>       Optional. Report + PNG destination. Default: /tmp/ui-audit/<slug>.
  --mock-tma            Optional. Inject a fake window.Telegram.WebApp (initData + themeParams).
  --fixtures <path>     Optional. JSON scenario: storage seeding, /api/** stubs, readback gate.
                        Every /api/** request that has no matching stub fails the mode (501).
                        Optional keys: "interact" (role+name steps, "nth" to pick one row),
                        "assets" (globs answered with a placeholder image, e.g. **/files/**).
  --init-data <raw>     Optional. Server-signed initData for a real stack (excludes --fixtures).
  --expect <selector>   Optional. Override the fixture's readback selector.
  --expect-min <n>      Optional. Override the fixture's minimum match count (default 1).
  --modes <list>        Optional. Comma-separated subset of fa-light,fa-dark,en-light,en-dark.
                        Default: all four (two modes x two locales).
  --shot-suffix <s>     Optional. Appended to each screenshot name (<mode><s>.png), e.g. --shot-suffix=-375.
  --tg-theme <profile>  Optional. Seeds a real Telegram client palette (green-amoled | white-blue |
                        light-green | hostile) into window.Telegram.WebApp.themeParams, forces the profile's
                        colorScheme, leaves the app in automatic (inherited) mode, and fails the mode
                        unless the resolved tokens clear the WCAG/hue/surface invariants.
  --tg-theme-force <light|dark>
                        Optional, requires --tg-theme. Seeds theme_mode (and the legacy pair) as an
                        explicit manual preference while the injected client keeps the profile's
                        themeParams/colorScheme — the "manual override on a dark client" path.
  --viewport <WxH>      Optional. CSS viewport for the run. Default: 375x812 (DSF 2 unchanged).
  --geometry            Optional. Adds a "geometry" group (page overflow, control containment,
                        same-row align/overlap, nav single-line, card/border separation) to every
                        mode; any violation fails the run.
  --geometry-baseline <report.json>
                        Optional, requires --geometry. Reads cardVsBackground for the matching
                        route + mode from a previous report and fails when it dropped by > 0.005.
  --hostile-tg-theme    Deprecated alias of --tg-theme hostile.
  --probe <selector>    Optional, repeatable. Record each match's rect top/height plus
                        scrollWidth/clientWidth and its computed colour/opacity fingerprint.
                        A leaf text node that overflows, ellipsizes or wraps fails the mode
                        (D-C5-2); a container node is geometry-only.
  --reach <selector>    Optional, repeatable. Thumb-reach gate: every match must exist and sit
                        fully inside the initial (unscrolled, 375x812-class) viewport, i.e.
                        top >= 0, bottom <= innerHeight, left >= 0, right <= innerWidth.
                        Zero matches, a zero-area (hidden) match, or any match outside the
                        first screen fails the mode with the measured top/bottom/height.
`;

const VIEWPORT = { width: 375, height: 812 };
const DEVICE_SCALE_FACTOR = 2;
const MODE_TIMEOUT_MS = 60_000;
const NAV_TIMEOUT_MS = 45_000;
const STATE_TIMEOUT_MS = 15_000;
const INPUT_FONT_MIN = 16;

/** Official Mini App bootstrap script loaded by `frontend/index.html` (D-W2-5.2). */
const TELEGRAM_BOOTSTRAP_URL = 'https://telegram.org/js/telegram-web-app.js';

/** The unsigned initData every `--mock-tma` run has always injected (byte-identical default). */
const DEFAULT_MOCK_INIT_DATA =
  'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A1%7D&auth_date=1733000000&hash=mock';

/** §4.2(4) — the default readback gate for a fixture-driven run. */
const DEFAULT_FORBID_SELECTORS = ['[role=alert]', '[aria-busy=true]'];

/**
 * ui-light-mode §2.1 — the light canvas band. The upper bound is what keeps
 * `--card`/`--background` separation >= 1.06 (a white card cannot out-light a
 * canvas that is already at 0.95); the lower bound keeps the canvas near-white
 * instead of grey. Only asserted on the `--tg-theme-force light` path, where the
 * resolved canvas is derived rather than inherited from the client seed.
 */
const LIGHT_CANVAS_LUMINANCE = { min: 0.86, max: 0.9406 };

/** §4.2(3) — an unmatched API call must never pass through silently. */
const UNMATCHED_API_STATUS = 501;

/**
 * §4.2(3) — intercept EVERY `/api/**` request, not just `/api/v1/**`, so a
 * future `/api/health`-style call fails loudly instead of reaching the network.
 * Stub matching still keys on the fixture's exact path (all `/api/v1/...`).
 */
const API_ROUTE_GLOB = '**/api/**';

/**
 * Fixture `assets` placeholder — one neutral 640×640 SVG for every glob a fixture
 * declares (product media that `vite preview` cannot serve from a built `dist/`).
 * Any non-zero intrinsic size satisfies the `direction-and-images` check; the audit
 * judges layout, not pixels, so a single grey tile keeps modes byte-identical.
 */
const PLACEHOLDER_MEDIA_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">' +
  '<rect width="640" height="640" fill="#e5e7eb"/>' +
  '<path d="M0 640L640 0" stroke="#d1d5db" stroke-width="28"/></svg>';

/**
 * §4.3 — the theme/locale matrix: the two shipped modes per locale.
 *
 * v0.4.1 §B retired the third mode, so the matrix is back to four entries and there
 * is nothing to opt into with `--modes` beyond them. The seeded key is the canonical
 * `theme_mode`; the retired mode's stylesheet layer stays parked in `tokens.css` and
 * is still measured by unit tests, not by a browser pass.
 */
const THEME_MATRIX = [
  { name: 'fa-light', lang: 'fa', theme: 'light', dir: 'rtl' },
  { name: 'fa-dark', lang: 'fa', theme: 'dark', dir: 'rtl' },
  { name: 'en-light', lang: 'en', theme: 'light', dir: 'ltr' },
  { name: 'en-dark', lang: 'en', theme: 'dark', dir: 'ltr' },
];

/** The matrix is the default: light and dark, both locales. */
const MODES = THEME_MATRIX;

/**
 * Under `--tg-theme` the client palette (not the manual toggle) owns the mode, so
 * the matrix collapses to one mode per language for that palette's scheme.
 * `--tg-theme-force` (the manual-override path) is what the user picked, so the
 * resolved mode follows the FORCED preference, not the client's colorScheme:
 * `--tg-theme green-amoled --tg-theme-force light` audits the two light modes.
 * Otherwise `--modes` selects a subset of the full matrix by name.
 */
function modesFor(options) {
  if (options.tgTheme) {
    const scheme = options.tgThemeForce ?? options.tgTheme.scheme;
    return [
      { name: `fa-${scheme}`, lang: 'fa', theme: scheme, dir: 'rtl' },
      { name: `en-${scheme}`, lang: 'en', theme: scheme, dir: 'ltr' },
    ];
  }
  if (options.modes?.length) {
    return options.modes.map((name) => THEME_MATRIX.find((mode) => mode.name === name));
  }
  return MODES;
}

/** §4.4 — these five keys, in this order, always present in `report.json`. */
const CHECK_NAMES = [
  'no-horizontal-scroll',
  'touch-targets',
  'input-font-size',
  'direction-and-images',
  'sticky-header-z-order',
];

/**
 * Interactive controls in scope for the 44x44 touch-target check.
 *
 * Only elements that actually accept pointer/keyboard activation are measured.
 * A `<label>` is a *caption* for a field (its hit box belongs to the input it
 * labels, which is measured separately) and a visually hidden skip link is 1x1
 * by design — counting either produced false FAILs: `label 309x20` on
 * /onboarding and `a.sr-only 1x1` on `/`. Real visible controls are still held
 * to the full 44x44 (DESIGN_SPEC §4) and the inline-text-link exclusion is
 * unchanged; see `scripts/lib/audit-touch-target.mjs` for the skip rules.
 */
const TOUCH_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[tabindex="0"]',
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
  const options = {
    mockTma: false,
    outDir: null,
    baseUrl: null,
    route: null,
    fixtures: null,
    initData: null,
    expect: null,
    expectMin: null,
    hostileTgTheme: false,
    tgTheme: null,
    tgThemeForce: null,
    viewport: null,
    geometry: false,
    geometryBaseline: null,
    modes: [],
    shotSuffix: '',
    probes: [],
    reach: [],
  };
  const known = new Set([
    'base-url',
    'route',
    'out-dir',
    'mock-tma',
    'fixtures',
    'init-data',
    'expect',
    'expect-min',
    'modes',
    'shot-suffix',
    'hostile-tg-theme',
    'tg-theme',
    'tg-theme-force',
    'viewport',
    'geometry',
    'geometry-baseline',
    'probe',
    'reach',
  ]);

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

    if (name === 'mock-tma' || name === 'hostile-tg-theme' || name === 'geometry') {
      if (inlineValue !== undefined) {
        usageError(`--${name} does not take a value`);
      }
      if (name === 'mock-tma') options.mockTma = true;
      else if (name === 'geometry') options.geometry = true;
      else options.tgTheme = THEME_PROFILES.hostile;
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
    else if (name === 'out-dir') options.outDir = value;
    else if (name === 'fixtures') options.fixtures = value;
    else if (name === 'init-data') options.initData = value;
    else if (name === 'expect') options.expect = value;
    else if (name === 'modes') {
      for (const entry of value.split(',')) {
        const modeName = entry.trim();
        if (!modeName) continue;
        if (!THEME_MATRIX.some((mode) => mode.name === modeName)) {
          usageError(
            `unknown --modes entry: ${modeName} (expected ${THEME_MATRIX.map((mode) => mode.name).join(' | ')})`,
          );
        }
        if (!options.modes.includes(modeName)) options.modes.push(modeName);
      }
      if (options.modes.length === 0) usageError('--modes needs at least one mode name');
    } else if (name === 'shot-suffix') options.shotSuffix = value;
    else if (name === 'probe') options.probes.push(value);
    else if (name === 'reach') options.reach.push(value);
    else if (name === 'tg-theme') {
      const profile = THEME_PROFILES[value];
      if (!profile) {
        usageError(`unknown --tg-theme profile: ${value} (expected ${Object.keys(THEME_PROFILES).join(' | ')})`);
      }
      options.tgTheme = profile;
    } else if (name === 'tg-theme-force') {
      if (value !== 'light' && value !== 'dark') {
        usageError(`--tg-theme-force must be light | dark, got: ${value}`);
      }
      options.tgThemeForce = value;
    } else if (name === 'viewport') {
      const match = /^(\d{2,4})x(\d{2,4})$/i.exec(value);
      if (!match) usageError(`--viewport must be <width>x<height> in CSS px, got: ${value}`);
      options.viewport = { width: Number(match[1]), height: Number(match[2]) };
    } else if (name === 'geometry-baseline') {
      options.geometryBaseline = value;
    } else options.expectMin = value;
  }

  if (!options.baseUrl) usageError('--base-url is required');
  if (!options.route) usageError('--route is required');
  if (options.fixtures && options.initData) {
    usageError('--fixtures and --init-data are mutually exclusive');
  }
  // A forced preference is only meaningful against a real client palette: it is the
  // "manual override on a dark client" path, so the profile must be seeded too.
  if (options.tgThemeForce && !options.tgTheme) {
    usageError('--tg-theme-force requires --tg-theme <profile>');
  }
  if (options.geometryBaseline && !options.geometry) {
    usageError('--geometry-baseline requires --geometry');
  }

  let expectMin = null;
  if (options.expectMin !== null) {
    const parsed = Number(options.expectMin);
    if (!Number.isInteger(parsed) || parsed < 0) {
      usageError(`--expect-min must be a non-negative integer, got: ${options.expectMin}`);
    }
    expectMin = parsed;
  }

  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(baseUrl)) {
    usageError(`--base-url must be an http(s) origin, got: ${options.baseUrl}`);
  }

  const route = options.route.startsWith('/') ? options.route : `/${options.route}`;

  return {
    baseUrl,
    route,
    outDir: options.outDir ? path.resolve(options.outDir) : path.join('/tmp', 'ui-audit', slugForRoute(route)),
    // A signed initData also needs the Telegram shim, otherwise the app never reads it.
    mockTma: options.mockTma || Boolean(options.initData) || Boolean(options.tgTheme),
    initData: options.initData,
    expect: options.expect,
    expectMin,
    fixtures: options.fixtures ? path.resolve(options.fixtures) : null,
    tgTheme: options.tgTheme,
    tgThemeForce: options.tgThemeForce,
    viewport: options.viewport ?? { ...VIEWPORT },
    geometry: options.geometry,
    geometryBaseline: options.geometryBaseline ? path.resolve(options.geometryBaseline) : null,
    modes: options.modes,
    shotSuffix: options.shotSuffix,
    probes: options.probes,
    reach: options.reach,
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

/* ------------------------------------------------------------- fixtures */

/** §4.2 — shape-check the scenario before a browser is even launched. */
function loadFixture(fixturePath) {
  let source;
  try {
    source = fs.readFileSync(fixturePath, 'utf8');
  } catch (error) {
    usageError(`--fixtures could not be read (${fixturePath}): ${error instanceof Error ? error.message : String(error)}`);
  }

  let fixture;
  try {
    fixture = JSON.parse(source);
  } catch (error) {
    usageError(`--fixtures is not valid JSON (${fixturePath}): ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) {
    usageError(`--fixtures must contain a JSON object (${fixturePath})`);
  }
  if (fixture.session !== undefined && fixture.session !== null && typeof fixture.session !== 'object') {
    usageError('--fixtures `session` must be an object or null');
  }
  if (fixture.storage !== undefined) {
    if (!fixture.storage || typeof fixture.storage !== 'object' || Array.isArray(fixture.storage)) {
      usageError('--fixtures `storage` must be an object');
    }
    for (const scope of ['sessionStorage', 'localStorage']) {
      const entries = fixture.storage[scope];
      if (entries !== undefined && (!entries || typeof entries !== 'object' || Array.isArray(entries))) {
        usageError(`--fixtures \`storage.${scope}\` must be an object`);
      }
    }
  }
  if (fixture.api !== undefined && !Array.isArray(fixture.api)) {
    usageError('--fixtures `api` must be an array');
  }
  for (const [index, stub] of (fixture.api ?? []).entries()) {
    if (!stub || typeof stub !== 'object' || typeof stub.path !== 'string' || !stub.path.startsWith('/api/')) {
      usageError(`--fixtures api[${index}] must have a \`path\` starting with /api/`);
    }
  }
  // v0.3.0-b7 §1.1 — every app boot reads the runtime bot identity before anything else, so a
  // scenario written before that endpoint existed would otherwise fail the api-fixtures check for
  // an unrelated reason. The stub is injected only when the fixture does not define one.
  const api = (fixture.api ??= []);
  if (!api.some((stub) => stub.path === '/api/v1/public/config')) {
    api.push({
      method: 'GET',
      path: '/api/v1/public/config',
      status: 200,
      json: {
        botUsername: 'jarasapp_bot',
        miniAppShortName: 'shop',
        miniAppBaseLink: 'https://t.me/jarasapp_bot/shop',
        publicBaseUrl: 'https://shop.example.test',
      },
    });
  }
  if (fixture.expect !== undefined && (!fixture.expect || typeof fixture.expect !== 'object' || Array.isArray(fixture.expect))) {
    usageError('--fixtures `expect` must be an object');
  }
  if (fixture.interact !== undefined && fixture.interact !== null && !Array.isArray(fixture.interact)) {
    usageError('--fixtures `interact` must be an array (`null` means “no interactions”)');
  }
  if (fixture.assets !== undefined) {
    if (!Array.isArray(fixture.assets) || fixture.assets.some((glob) => typeof glob !== 'string' || !glob.startsWith('**/'))) {
      usageError('--fixtures `assets` must be an array of Playwright globs (`**/files/**`)');
    }
  }

  return fixture;
}

/** §4.2(2) — method + pathname + optional query subset. */
function matchStub(stubs, method, url) {
  return stubs.find((stub) => {
    const stubMethod = typeof stub.method === 'string' ? stub.method.toUpperCase() : 'GET';
    if (stubMethod !== method.toUpperCase()) return false;
    if (stub.path !== url.pathname) return false;
    if (!stub.query) return true;
    return Object.entries(stub.query).every(([key, expected]) => url.searchParams.get(key) === String(expected));
  });
}

/** §4.2(4) — CLI overrides win over the fixture's own readback assertion. */
function resolveExpectation(fixture, options) {
  const expected = fixture?.expect ?? {};
  return {
    selector: options.expect ?? (typeof expected.selector === 'string' ? expected.selector : null),
    min: options.expectMin ?? (Number.isInteger(expected.min) ? expected.min : 1),
    url: typeof expected.url === 'string' ? expected.url : null,
    forbid: Array.isArray(expected.forbid) && expected.forbid.length > 0 ? expected.forbid : DEFAULT_FORBID_SELECTORS,
  };
}

/** §4.2(4) — precondition gate. Recorded outside `checks` to keep the 5-check contract. */
async function checkPrecondition(page, expectation) {
  if (typeof expectation.selector !== 'string' || expectation.selector.trim().length === 0) {
    return {
      pass: false,
      selector: null,
      detail: 'no readback selector: fixture `expect.selector` is missing and --expect was not given',
    };
  }

  // Client-side redirects (EntryRedirect, layouts) finish after the readiness wait;
  // give the URL gate the same bounded budget instead of racing the router.
  if (expectation.url) {
    await page
      .waitForURL((candidate) => candidate.toString().endsWith(expectation.url), { timeout: STATE_TIMEOUT_MS })
      .catch(() => undefined);
  }

  const measured = await page.evaluate(
    ({ selector, forbid }) => {
      let nodes;
      try {
        nodes = [...document.querySelectorAll(selector)];
      } catch {
        return { invalidSelector: true };
      }
      // A hidden match proves nothing (§4.2(4)); only rendered nodes count.
      const visible = nodes.filter((node) => window.__uiAudit.isRendered(node)).length;
      const forbidden = forbid.map((candidate) => {
        try {
          return { selector: candidate, count: document.querySelectorAll(candidate).length };
        } catch {
          return { selector: candidate, count: -1 };
        }
      });
      return { matched: nodes.length, visible, forbidden };
    },
    { selector: expectation.selector, forbid: expectation.forbid },
  );

  if (measured.invalidSelector) {
    return { pass: false, selector: expectation.selector, detail: `invalid selector: ${expectation.selector}` };
  }

  const parts = [
    `${expectation.selector} -> ${measured.matched} matched / ${measured.visible} visible (min ${expectation.min})`,
  ];
  // VISIBLE is the gate: a hidden-only match is a FAIL, never a pass.
  let pass = measured.visible >= expectation.min;
  for (const entry of measured.forbidden) {
    if (entry.count !== 0) {
      pass = false;
      parts.push(`forbidden ${entry.selector} -> ${entry.count}`);
    }
  }
  if (expectation.url) {
    const currentUrl = page.url();
    const urlOk = currentUrl.endsWith(expectation.url);
    if (!urlOk) pass = false;
    parts.push(`url ${urlOk ? 'ends with' : 'does NOT end with'} ${expectation.url} (${currentUrl})`);
  }

  return { pass, selector: expectation.selector, detail: parts.join('; ') };
}

/** §4.2(5) — click-by-role with per-language accessible names, then waitFor. */
async function runInteractions(page, fixture, mode) {
  for (const [index, step] of (fixture?.interact ?? []).entries()) {
    if (typeof step?.selector === 'string' && step.selector.length > 0) {
      // Wave 7 — native <details>/<summary> disclosures have no stable ARIA role in
      // every engine, and an order card's toggle carries a computed (row-specific) name,
      // so a step may target a CSS selector instead of a role+name. A bare selector could
      // click anything and silently bypass §4.2(5), so the escape hatch only accepts a
      // real disclosure trigger: a <summary>, or a <button> that owns aria-expanded *and*
      // aria-controls (the card toggler in MerchantOrdersPage).
      const target = page.locator(step.selector).first();
      const trigger = await target.evaluate((node) => ({
        tag: node.tagName,
        expands: node.getAttribute('aria-expanded'),
        controls: node.getAttribute('aria-controls'),
        hasPopup: node.getAttribute('aria-haspopup'),
      }));
      // v0.8.0: a `<button aria-haspopup="dialog">` is the third disclosure shape — it opens
      // a sheet and cannot submit anything, which is exactly the property this guard protects.
      const isDisclosure =
        trigger.tag === 'SUMMARY' ||
        (trigger.tag === 'BUTTON' && trigger.expands !== null && trigger.controls !== null) ||
        (trigger.tag === 'BUTTON' && trigger.hasPopup !== null);
      if (!isDisclosure) {
        throw new Error(
          `interact[${index}] selector "${step.selector}" resolved to <${String(trigger.tag).toLowerCase()}>, but a CSS-selector step may only click a disclosure trigger (<summary>, <button aria-expanded aria-controls>, or <button aria-haspopup>)`,
        );
      }
      await target.click();
      if (typeof step.waitFor === 'string' && step.waitFor.length > 0) {
        await page.waitForSelector(step.waitFor, { state: 'visible', timeout: STATE_TIMEOUT_MS });
      }
      continue;
    }
    const role = typeof step.role === 'string' ? step.role : 'button';
    const name =
      typeof step.name === 'string' ? step.name : (step.name?.[mode.lang] ?? step.name?.en ?? null);
    if (!name) {
      throw new Error(`interact[${index}] has no accessible name for language "${mode.lang}"`);
    }
    // A list route repeats the same row action once per row («بررسی» / "Review"), so a
    // role+name lookup is ambiguous by design. `nth` opts a step into picking one of
    // them explicitly; without it the strict single-match contract stays (a silent
    // `.first()` would hide a genuinely duplicated control).
    const locator =
      typeof step.nth === 'number'
        ? page.getByRole(role, { name }).nth(step.nth)
        : page.getByRole(role, { name });
    await locator.click();
    if (typeof step.waitFor === 'string' && step.waitFor.length > 0) {
      await page.waitForSelector(step.waitFor, { state: 'visible', timeout: STATE_TIMEOUT_MS });
    }
  }
}

/* ------------------------------------------------- Playwright resolution */

/*
 * `resolvePlaywright()` and its probe order now live in
 * `scripts/lib/audit-playwright.mjs`, imported at the top of this file: the v0.4.0
 * sweep wrapper (`scripts/ui-audit-v040.mjs`) builds its contact sheets with the
 * exact same browser, so the probe list must not exist twice. Behaviour unchanged.
 */

/* ------------------------------------------------------------- helpers */

function withTimeout(promise, milliseconds, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${milliseconds}ms`)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * §4.3 — deterministic readiness, replacing the deprecated `networkidle` wait.
 *
 * `load` alone is not enough for this SPA: `/` mounts `EntryRedirect`, which
 * navigates to a lazily-imported `/merchant` tree whose chunks and first API
 * queries all start *after* `load`. The harness therefore counts its own
 * in-flight requests (`page.on('request' | 'requestfinished' | 'requestfailed')`)
 * and waits until the count has stayed at zero for a few consecutive frames.
 *
 * Bounded and non-fatal: if the budget runs out the run continues and the
 * regular gates report the real state, so a slow page is a recorded FAIL rather
 * than a harness error.
 */
const QUIET_FRAMES_REQUIRED = 3;

async function waitForQuiescence(page, inflight, timeoutMs = STATE_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let quietFrames = 0;

  while (Date.now() < deadline) {
    await nextFrame(page);
    if (inflight.count === 0) {
      quietFrames += 1;
      if (quietFrames >= QUIET_FRAMES_REQUIRED) return true;
    } else {
      quietFrames = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return false;
}

/**
 * Page-side helpers installed once per document. They live in the browser only and are
 * used by every check, so each `page.evaluate` stays a single expression.
 */
function installDomHelpers() {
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

  /**
   * §4.2(4) — a readback match only *proves* something when the node is really
   * rendered. A fixture selector satisfied by a `hidden` disclosure proves
   * nothing (that is exactly the "green report, wrong screenshot" failure the
   * precondition gate exists to prevent), so every match must clear all four:
   *   1. it is inside the live document and its box has non-zero area;
   *   2. no `[hidden]` ancestor — `hidden={!open}` on a wrapper renders its
   *      subtree with a 0x0 rect but leaves the child's own attributes alone;
   *   3. computed `visibility` is not hidden/collapse;
   *   4. it has a layout box (`offsetParent !== null`), except for
   *      `position: fixed`, where `offsetParent` is null by specification — for
   *      those a painted, non-zero rect is the proof.
   */
  function isRendered(element) {
    if (!element || element.isConnected !== true) return false;
    if (element.closest('[hidden]')) return false;

    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return false;

    if (element.offsetParent === null && style.position !== 'fixed') return false;

    return true;
  }

  function findStickyHeader() {
    const candidates = [...document.querySelectorAll('header, [data-slot="header"]')];
    return candidates.find((element) => {
      const style = getComputedStyle(element);
      const positioned = style.position === 'sticky' || style.position === 'fixed';
      return positioned && (style.top === '0px' || style.top === '0');
    });
  }

  window.__uiAudit = { shortPath, isVisible, isRendered, findStickyHeader };
}

async function nextFrame(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
}

/* -------------------------------------------------------------- checks */

/** (a) No horizontal overflow at the audited width and 360 CSS px. */
async function checkNoHorizontalScroll(page, viewport) {
  const failures = [];
  const parts = [];
  let pass = true;
  // The narrow-width comparison is part of the contract; with --viewport 360x800
  // the two widths collapse into one measurement instead of running the same pass twice.
  const widths = [...new Set([viewport.width, 360])];

  for (const width of widths) {
    await page.setViewportSize({ width, height: viewport.height });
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

  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await nextFrame(page);

  return { pass, detail: parts.join('; '), failures };
}

/** (b) Every visible interactive control is at least 44x44 CSS px. */
async function checkTouchTargets(page) {
  // Measure here, decide in Node: `evaluateTouchTarget()` is pure, so the ruler
  // itself is unit-tested without a browser (§4.4(b)).
  const measured = await page.evaluate((selector) => {
    const helpers = window.__uiAudit;
    const styleKeys = [
      'display',
      'visibility',
      'position',
      'clip',
      'clipPath',
      'backgroundColor',
      'borderTopWidth',
      'borderRightWidth',
      'borderBottomWidth',
      'borderLeftWidth',
    ];

    const controls = [];
    for (const element of document.querySelectorAll(selector)) {
      if (!helpers.isVisible(element)) continue;
      const rect = element.getBoundingClientRect();
      const computed = getComputedStyle(element);
      const style = {};
      for (const key of styleKeys) {
        style[key] = computed[key] ?? '';
      }
      controls.push({
        label: helpers.shortPath(element),
        tagName: element.tagName.toLowerCase(),
        hasHref: element.hasAttribute('href'),
        rect: {
          width: rect.width,
          height: rect.height,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          left: rect.left,
        },
        style,
      });
    }

    return { controls, viewport: { width: window.innerWidth, height: window.innerHeight } };
  }, TOUCH_SELECTOR);

  const small = [];
  let checked = 0;
  let excluded = 0;
  let hidden = 0;

  for (const control of measured.controls) {
    const verdict = evaluateTouchTarget({
      tagName: control.tagName,
      hasHref: control.hasHref,
      rect: control.rect,
      style: control.style,
      viewport: measured.viewport,
    });

    if (verdict.verdict === 'skipped-no-paint-box') {
      hidden += 1;
      continue;
    }
    if (verdict.verdict === 'skipped-inline-link') {
      excluded += 1;
      continue;
    }

    checked += 1;
    if (verdict.verdict === 'fail') {
      small.push({
        selector: control.label,
        width: Math.round(verdict.width * 10) / 10,
        height: Math.round(verdict.height * 10) / 10,
      });
    }
  }

  const pass = small.length === 0;
  const sample = small
    .slice(0, 5)
    .map((item) => `${item.selector} ${item.width}x${item.height}`)
    .join(', ');
  const detail =
    `${checked} controls, ${excluded} inline links excluded, ${hidden} visually hidden skipped` +
    (pass
      ? ''
      : `, ${small.length} below ${TOUCH_TARGET_MIN}x${TOUCH_TARGET_MIN} (${sample}${small.length > 5 ? ', …' : ''})`);

  const failures = small.map((item) => ({
    check: 'touch-targets',
    selector: item.selector,
    detail: `${item.width}x${item.height} < ${TOUCH_TARGET_MIN}x${TOUCH_TARGET_MIN}`,
  }));

  return { pass, detail, failures };
}

/** (c) Visible form fields use >= 16px type (DESIGN_SPEC §3, iOS auto-zoom). */
async function checkInputFontSize(page, nonTextTypes) {
  const result = await page.evaluate((skipTypes) => {
    const helpers = window.__uiAudit;
    const skip = new Set(skipTypes);
    const fields = [...document.querySelectorAll('input, select, textarea')].map((element) => ({
      element,
      tagName: element.tagName.toLowerCase(),
      type: element.getAttribute('type'),
    }));

    const measured = [];
    for (const field of fields) {
      // §4.4(c) — only text-entry controls can trigger the iOS focus zoom; a
      // native checkbox/radio keeps its 20x20 box and inherits the shell's
      // 12px caption size without ever zooming the page (see lib/audit-input-font).
      if (field.tagName === 'input' && skip.has(String(field.type ?? 'text').trim().toLowerCase() || 'text')) {
        continue;
      }
      if (!helpers.isVisible(field.element)) continue;
      const fontSize = Number.parseFloat(getComputedStyle(field.element).fontSize);
      measured.push({
        selector: helpers.shortPath(field.element),
        fontSize: Number.isFinite(fontSize) ? Math.round(fontSize * 10) / 10 : 0,
      });
    }

    return measured;
  }, NON_TEXT_INPUT_TYPES);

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
    // A full-viewport modal (BottomSheet / ConfirmDialog) legitimately paints over the
    // sticky header, so on a sheet-open fixture the invariant flips instead of being
    // skipped: the overlay must own the top of the viewport and the header must NOT be
    // the topmost hit. That keeps the check biting — a sheet demoted below the header
    // (or page content above it) still fails.
    const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
    let overlayRoot = null;
    if (dialog) {
      overlayRoot = dialog;
      while (overlayRoot.parentElement && overlayRoot.parentElement !== document.body) {
        overlayRoot = overlayRoot.parentElement;
      }
    }
    const points = [8, 20, 40].map((y) => {
      const hit = document.elementFromPoint(x, y);
      const insideHeader = Boolean(
        hit && headerElement && (hit === headerElement || headerElement.contains(hit)),
      );
      const insideOverlay = Boolean(
        hit && overlayRoot && (hit === overlayRoot || overlayRoot.contains(hit)),
      );
      return { y, insideHeader, insideOverlay, hit: hit ? helpers.shortPath(hit) : 'null' };
    });
    return {
      points,
      overlay: overlayRoot ? { present: true, path: helpers.shortPath(overlayRoot) } : { present: false, path: null },
    };
  });

  await page.evaluate(() => window.scrollTo(0, 0));
  await nextFrame(page);

  const overlayOpen = samples.overlay.present;
  const isOk = (sample) =>
    overlayOpen
      ? sample.insideOverlay && !sample.insideHeader
      : sample.insideHeader;
  const okCount = samples.points.filter(isOk).length;
  const pass = okCount === samples.points.length;
  const failures = samples.points
    .filter((sample) => !isOk(sample))
    .map((sample) => ({
      check: 'sticky-header-z-order',
      selector: header.selector,
      detail: overlayOpen
        ? `elementFromPoint(x=center, y=${sample.y}) hit ${sample.hit} while ${samples.overlay.path} is open: expected the modal overlay, not the header`
        : `elementFromPoint(x=center, y=${sample.y}) hit ${sample.hit}`,
    }));

  return {
    pass,
    detail: pass
      ? overlayOpen
        ? `modal overlay ${samples.overlay.path} covers the sticky header (expected while open); ${okCount}/${samples.points.length} points inside the overlay`
        : `${okCount}/${samples.points.length} points inside header`
      : overlayOpen
        ? `${okCount}/${samples.points.length} points inside the modal overlay at scrollY ${scrollTarget}`
        : `${okCount}/${samples.points.length} points inside header at scrollY ${scrollTarget}`,
    failures,
  };
}

/* -------------------------------------------------------------- runner */

/**
 * Wave 9 — the resolved-theme gate.
 *
 * `--tg-theme` seeds a real client palette into `WebApp.themeParams` and leaves
 * the app in automatic mode, so the tokens on `html` are whatever the engine
 * produced. This check asserts the *outcome*, not a fixed literal: the seeded
 * canvas colour must be inherited, every WCAG pair must clear its floor, the
 * elevation ramp must be visible, and no status role may sit within 40° of the
 * accent hue. The maths lives in `scripts/lib/theme-invariants.mjs` (unit tested).
 */
async function checkTelegramTheme(page, profile, force = null) {
  const measured = await page.evaluate((tokenNames) => {
    const style = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const name of tokenNames) {
      tokens[name] = style.getPropertyValue(name).trim();
    }
    const injected = window.Telegram?.WebApp?.themeParams ?? {};
    return { tokens, injected };
  }, THEME_TOKEN_NAMES);

  // With a forced preference the resolved mode (and therefore the invariant ruler)
  // is the user's choice, not the client's colorScheme.
  const effectiveScheme = force ?? profile.scheme;
  const invariants = evaluateThemeTokens(measured.tokens, { mode: effectiveScheme });
  const parts = invariants.checks.map(
    (check) => `${check.name} ${check.actual === null ? '(unresolved)' : check.actual}${check.pass ? '' : ` < ${check.floor}`}`,
  );

  let pass = invariants.pass;
  const normalize = (value) => {
    const hex = (value ?? '').trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(hex)) {
      return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    }
    return hex;
  };

  // Proof the client palette actually reached the page and the engine applied the
  // documented canvas policy:
  //  - `inherit`: the resolved canvas IS the client's bg_color (an untinted or
  //    AMOLED black canvas can host an ascending ramp unchanged);
  //  - `adjust`: the client canvas sat at/above pure white or below the light
  //    band, so the engine moved its lightness only (P1-2) — the resolved canvas
  //    must differ from BOTH the seed and be on the same light/dark side;
  //  - `repair`: the seed cannot carry readable text at all, so a different,
  //    usable canvas is expected.
  const seededBg = normalize(profile.themeParams.bg_color);
  const resolvedBg = normalize(measured.tokens['--background']);
  const seededRgb = parseColor(seededBg);
  const resolvedRgb = parseColor(resolvedBg);
  const policy = profile.canvasPolicy ?? 'inherit';
  // Recorded for every run (not a gate): the §2.1 light band is asserted on the
  // forced path below, while the automatic paths are gated by their own canvas
  // policy. The number still travels in the report so a before/after comparison of
  // the derived canvas is possible without re-running anything.
  const resolvedLuminance = resolvedRgb === null ? null : relativeLuminance(resolvedRgb);
  if (force) {
    // ui-light-mode §2 Path B — a manual preference must be produced by the same
    // resolution path as the client's own light palette: the dark client's canvas
    // (and its near-white ink) may not leak through. The inherited/adjusted/repair
    // policies describe what an AUTOMATIC mode does with the seed, so under an
    // explicit preference the assertion becomes "the resolved canvas is on the
    // forced side and inside the light band" instead.
    if (resolvedLuminance === null) {
      pass = false;
      parts.push(`--background ${resolvedBg || '(unresolved)'} is not a parseable colour`);
    } else if (force === 'light') {
      if (resolvedLuminance <= 0.5) {
        pass = false;
        parts.push(`--background ${resolvedBg} stayed on the dark side of a Light override`);
      } else if (
        resolvedLuminance < LIGHT_CANVAS_LUMINANCE.min ||
        resolvedLuminance > LIGHT_CANVAS_LUMINANCE.max
      ) {
        pass = false;
        parts.push(
          `--background ${resolvedBg} luminance ${resolvedLuminance.toFixed(4)} outside the light band ${LIGHT_CANVAS_LUMINANCE.min}-${LIGHT_CANVAS_LUMINANCE.max}`,
        );
      }
      if (resolvedBg === seededBg) {
        pass = false;
        parts.push(`--background kept the client seed ${seededBg} although Light was forced`);
      }
    } else if (resolvedLuminance > 0.5) {
      pass = false;
      parts.push(`--background ${resolvedBg} stayed on the light side of a Dark override`);
    }
  } else if (policy === 'inherit') {
    if (resolvedBg !== seededBg) {
      pass = false;
      parts.push(`--background ${resolvedBg || '(unresolved)'} != seeded ${seededBg}`);
    }
  } else if (policy === 'adjust') {
    const sameSide =
      seededRgb !== null &&
      resolvedRgb !== null &&
      relativeLuminance(seededRgb) > 0.5 === relativeLuminance(resolvedRgb) > 0.5;
    // The engine may only MOVE lightness: a hue shift means it invented a colour instead of
    // keeping the merchant's client theme, and a saturation shift means the palette drifted.
    const seedHue = hueOf(seededBg);
    const resolvedHue = hueOf(resolvedBg);
    const seedSaturation = saturationOf(seededBg);
    const resolvedSaturation = saturationOf(resolvedBg);
    const hueDrift =
      seedHue === null || resolvedHue === null
        ? null
        : Math.min(Math.abs(seedHue - resolvedHue), 360 - Math.abs(seedHue - resolvedHue));
    const saturationDrift =
      seedSaturation === null || resolvedSaturation === null
        ? null
        : Math.abs(seedSaturation - resolvedSaturation);
    if (resolvedBg === seededBg) {
      pass = false;
      parts.push(`--background kept ${seededBg} although it cannot host an ascending ramp`);
    } else if (!sameSide) {
      pass = false;
      parts.push(`--background ${resolvedBg} flipped the light/dark side of the seed ${seededBg}`);
    } else if (
      relativeLuminance(resolvedRgb) > 0.5 &&
      (relativeLuminance(resolvedRgb) < LIGHT_CANVAS_LUMINANCE.min ||
        relativeLuminance(resolvedRgb) > LIGHT_CANVAS_LUMINANCE.max)
    ) {
      // ui-light-mode §2.1 — a derived day canvas must land inside the acceptance
      // band, otherwise "adjust" could legally walk back to the dull #EDEDED.
      pass = false;
      parts.push(
        `--background ${resolvedBg} luminance ${relativeLuminance(resolvedRgb).toFixed(4)} outside the light band ${LIGHT_CANVAS_LUMINANCE.min}-${LIGHT_CANVAS_LUMINANCE.max}`,
      );
    } else if (hueDrift !== null && hueDrift > CANVAS_HUE_TOLERANCE) {
      pass = false;
      parts.push(`--background ${resolvedBg} moved the hue ${hueDrift.toFixed(1)}° away from ${seededBg}`);
    } else if (saturationDrift !== null && saturationDrift > CANVAS_SATURATION_TOLERANCE) {
      pass = false;
      parts.push(
        `--background ${resolvedBg} changed saturation by ${saturationDrift.toFixed(2)} from ${seededBg}`,
      );
    }
  } else if (resolvedBg === seededBg) {
    pass = false;
    parts.push(`--background kept the unusable ${seededBg} instead of repairing it`);
  }
  const injectedBg = normalize(measured.injected.bg_color);
  if (injectedBg !== seededBg) {
    pass = false;
    parts.push(`themeParams.bg_color ${injectedBg || '(missing)'} was not injected`);
  }

  return {
    pass,
    profile: profile.name,
    scheme: effectiveScheme,
    forced: force ?? null,
    canvasLuminance: resolvedLuminance === null ? null : Number(resolvedLuminance.toFixed(4)),
    detail: parts.join('; '),
    tokens: measured.tokens,
    checks: invariants.checks,
  };
}

/**
 * D-C5-2 / D-C5-11 — rect geometry plus the one-line clipping proof.
 *
 * Every item reports its viewport rect (`top`, `height`) so vertical rhythm can be
 * compared across routes. The clipping assertion only applies to leaf text nodes: an
 * element with element children (or no text of its own) is a layout container whose
 * height legitimately spans several lines, so its geometry is recorded without a
 * fail.
 */

/**
 * Wave 9 §3.5 — the PDP gallery geometry, asserted as one unit.
 *
 * A mirrored RTL grid can pass any single ratio test while the main square is
 * squeezed into the thumbnail column: measure first, then demand all three
 * properties together — the main square dominates (>= 2x the side column), it is
 * square within 4 px, and the side column matches its height within 2 px.
 */
async function checkGalleryGeometry(page) {
  const measured = await page.evaluate(() => {
    const main = document.querySelector('[data-testid="product-gallery-track"]');
    const side = document.querySelector('[data-testid="product-gallery-thumbnails"]');
    if (!main || !side) return null;
    const m = main.getBoundingClientRect();
    const s = side.getBoundingClientRect();
    return { mainWidth: m.width, mainHeight: m.height, sideWidth: s.width, sideHeight: s.height };
  });
  if (!measured) {
    return { present: false, pass: true, detail: 'route has no gallery' };
  }
  const round = (value) => Math.round(value);
  const problems = [];
  if (!(measured.mainWidth >= measured.sideWidth * 2)) {
    problems.push(`main ${round(measured.mainWidth)}px is not >= 2x side ${round(measured.sideWidth)}px`);
  }
  if (Math.abs(measured.mainWidth - measured.mainHeight) > 4) {
    problems.push(`main is not square (${round(measured.mainWidth)}x${round(measured.mainHeight)})`);
  }
  if (Math.abs(measured.sideHeight - measured.mainHeight) > 2) {
    problems.push(`side height ${round(measured.sideHeight)} != main height ${round(measured.mainHeight)}`);
  }
  const size = `main ${round(measured.mainWidth)}x${round(measured.mainHeight)}, side ${round(measured.sideWidth)}x${round(measured.sideHeight)}`;
  return {
    present: true,
    pass: problems.length === 0,
    detail: problems.length === 0 ? size : `${size} — ${problems.join('; ')}`,
    measurements: measured,
  };
}

/**
 * Wave 10 A-3 — the sort popover must never leave the viewport.
 *
 * `absolute end-0` anchored the menu to the wrapper's *end* edge, which in RTL is
 * the physical left edge of a control that already sits at the far right of the
 * toolbar — so the popover painted off the right side of the screen. The fix is
 * one logical anchor (`start-0`), and this gate measures the result instead of
 * trusting it: a rect that starts before 0 or ends past `innerWidth` /
 * `innerHeight` (both axes, 1 px tolerance for sub-pixel rounding) fails the
 * mode. A route with no open menu — every mode that does not open it — passes
 * with `present: false`, exactly like the gallery gate.
 */
async function checkSortMenuContainment(page) {
  const measured = await page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) return null;
    const style = window.getComputedStyle(menu);
    const rect = menu.getBoundingClientRect();
    // A rendered-but-hidden popover would measure 0x0 at the origin and slip through
    // the viewport test, so a non-positive box or a hidden/`display:none` menu counts
    // as "not open" rather than "inside".
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      rect.width < 1 ||
      rect.height < 1
    ) {
      return { hidden: true, display: style.display, visibility: style.visibility, width: rect.width, height: rect.height };
    }
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });

  if (!measured) {
    return { present: false, pass: true, detail: 'no open menu', measurements: null };
  }

  if (measured.hidden) {
    return {
      present: false,
      pass: true,
      detail: `menu is rendered but hidden (${measured.display}/${measured.visibility}, ${measured.width}x${measured.height})`,
      measurements: measured,
    };
  }

  const TOLERANCE = 1;
  const round = (value) => Math.round(value * 10) / 10;
  const rectText = `rect ${round(measured.left)},${round(measured.top)} → ${round(measured.right)},${round(measured.bottom)} (${round(measured.width)}x${round(measured.height)}) in ${measured.viewportWidth}x${measured.viewportHeight}`;
  const problems = [];
  if (measured.left < -TOLERANCE) {
    problems.push(`left ${round(measured.left)}px is outside the viewport`);
  }
  if (measured.right > measured.viewportWidth + TOLERANCE) {
    problems.push(`right ${round(measured.right)}px exceeds the ${measured.viewportWidth}px viewport`);
  }
  if (measured.top < -TOLERANCE) {
    problems.push(`top ${round(measured.top)}px is outside the viewport`);
  }
  if (measured.bottom > measured.viewportHeight + TOLERANCE) {
    problems.push(`bottom ${round(measured.bottom)}px exceeds the ${measured.viewportHeight}px viewport`);
  }

  return {
    present: true,
    pass: problems.length === 0,
    detail: problems.length === 0 ? rectText : `${rectText} — ${problems.join('; ')}`,
    measurements: measured,
  };
}

async function checkProbe(page, selector) {
  const measured = await page.evaluate((probeSelector) => {
    const nodes = [...document.querySelectorAll(probeSelector)];
    return nodes.map((node) => {
      const style = getComputedStyle(node);
      const lineHeight = Number.parseFloat(style.lineHeight) || 0;
      const rect = node.getBoundingClientRect();
      return {
        node: node.tagName.toLowerCase(),
        text: (node.textContent ?? '').trim(),
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        top: Math.round(rect.top * 10) / 10,
        right: Math.round(rect.right * 10) / 10,
        bottom: Math.round(rect.bottom * 10) / 10,
        left: Math.round(rect.left * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
        lines: lineHeight > 0 ? Math.round(rect.height / lineHeight) : 1,
        container: node.children.length > 0 || (node.textContent ?? '').trim() === '',
        // Colour fingerprint — the evidence a reviewer needs to judge "is the icon
        // grey?" or "is the badge amber?" without eyeballing the PNG. Purely
        // additive: it never changes the pass/fail rule above.
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderColor: style.borderColor,
        opacity: style.opacity,
        visibility: style.visibility,
        fill: style.fill,
      };
    });
  }, selector);

  const failures = measured.filter(
    (item) =>
      !item.container &&
      (item.scrollWidth > item.clientWidth || item.textOverflow === 'ellipsis' || item.lines > 1),
  );
  const sample = failures
    .slice(0, 5)
    .map(
      (item) =>
        `${JSON.stringify(item.text)} ${item.scrollWidth}/${item.clientWidth} lines=${item.lines} overflow=${item.textOverflow}`,
    )
    .join(', ');
  const pass = measured.length > 0 && failures.length === 0;

  return {
    selector,
    pass,
    count: measured.length,
    items: measured,
    detail:
      measured.length === 0
        ? `no element matched ${selector}`
        : `${measured.length} matched, ${failures.length} clipped${
            failures.length > 0 ? ` (${sample})` : ''
          }; rects ${measured
            .map((item) => `${item.node}@${item.top}+${item.height}`)
            .join(', ')}`,
  };
}

/* ------------------------------------------------------------- reach */

/**
 * `--reach` — the thumb-reach gate (v0.8.0 PR-2).
 *
 * `--probe` answers "does this text fit?"; this answers "can a thumb get to this
 * control without scrolling?". Every match must be rendered and sit fully inside the
 * FIRST screen, so the two gates together catch a control that is present, legible
 * and still off the bottom of the phone.
 *
 * Measured after `window.scrollTo(0, 0)` (see the call site) so the rects describe
 * the initial viewport rather than wherever an `interact` step left the scroll
 * offset. Zero matches fail (a missing control is never "in reach") and a zero-area
 * match fails too: an unrendered control is not reachable, and a 0x0 rect would
 * otherwise trivially satisfy the containment test.
 */
async function checkReach(page, selector) {
  const measured = await page.evaluate((reachSelector) => {
    const nodes = [...document.querySelectorAll(reachSelector)];
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      scrollY: window.scrollY,
      items: nodes.map((node, index) => {
        const rect = node.getBoundingClientRect();
        return {
          index,
          node: node.tagName.toLowerCase(),
          text: (node.textContent ?? '').trim().slice(0, 48),
          top: Math.round(rect.top * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          bottom: Math.round(rect.bottom * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        };
      }),
    };
  }, selector);

  const rects = measured.items
    .map((item) => `#${item.index} ${item.node} top=${item.top} bottom=${item.bottom} height=${item.height}`)
    .join(', ');
  const frame = `viewport ${measured.viewportWidth}x${measured.viewportHeight} (scrollY ${measured.scrollY})`;

  if (measured.items.length === 0) {
    return {
      selector,
      pass: false,
      count: 0,
      items: measured.items,
      detail: `no element matched ${selector}`,
    };
  }

  const problems = [];
  for (const item of measured.items) {
    if (item.width <= 0 || item.height <= 0) {
      problems.push(`#${item.index} is not rendered (${item.width}x${item.height})`);
      continue;
    }
    if (item.top < 0) problems.push(`#${item.index} top ${item.top}px is above the first screen`);
    if (item.bottom > measured.viewportHeight) {
      problems.push(`#${item.index} bottom ${item.bottom}px exceeds ${measured.viewportHeight}px`);
    }
    if (item.left < 0) problems.push(`#${item.index} left ${item.left}px is outside the viewport`);
    if (item.right > measured.viewportWidth) {
      problems.push(`#${item.index} right ${item.right}px exceeds ${measured.viewportWidth}px`);
    }
  }

  return {
    selector,
    pass: problems.length === 0,
    count: measured.items.length,
    items: measured.items,
    detail:
      problems.length === 0
        ? `${measured.items.length} matched in ${frame}; ${rects}`
        : `${measured.items.length} matched in ${frame}; ${rects} — ${problems.join('; ')}`,
  };
}

/* ------------------------------------------------------------- geometry */

/**
 * ui-light-mode §3/§4 — geometric harmony, measured with real rects.
 *
 * The browser only MEASURES (rects, clip boxes, nav labels, surface tokens); the
 * ruler itself is the pure `evaluateGeometry()` in `scripts/lib/audit-geometry.mjs`
 * so every threshold is unit-testable. Runs only under `--geometry`, after the
 * fixture's readback gate has resolved, so it judges the settled page state.
 */
const GEOMETRY_CONTROL_SELECTOR = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="radio"]',
  '[role="tab"]',
  'input',
  'select',
  'textarea',
].join(', ');

async function checkGeometry(page, options, mode) {
  const measured = await page.evaluate(
    ({ controlSelector, navBand, navMinTabs, surfaceTokens, requiredSurfaceNames }) => {
      const helpers = window.__uiAudit;
      const innerWidth = window.innerWidth;
      const innerHeight = window.innerHeight;
      const ids = new WeakMap();
      let nextId = 0;
      const idOf = (element) => {
        if (!ids.has(element)) ids.set(element, nextId++);
        return ids.get(element);
      };

      const isVisible = (element) => {
        const rect = element.getBoundingClientRect();
        if (!(rect.width > 0) || !(rect.height > 0)) return false;
        if (element.hasAttribute('hidden')) return false;
        if (element.closest('[hidden]')) return false;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
          return false;
        }
        if (element.closest('[aria-hidden="true"]')) return false;
        return true;
      };

      /** Nearest ancestor that clips horizontally, as its padding box. */
      const clippingAncestorOf = (element) => {
        let node = element.parentElement;
        while (node && node !== document.documentElement) {
          const style = getComputedStyle(node);
          // A `position: fixed` ancestor starts a new containing block: nothing
          // above it can clip the subtree (an overlay rendered inside a page
          // container is laid out against the viewport, not that container), so
          // walking past it would report padding-box escapes that are not real.
          if (style.position === 'fixed') return null;
          const clipsX =
            style.overflowX !== 'visible' || (style.overflow !== 'visible' && style.overflowX === '');
          if (clipsX) {
            const rect = node.getBoundingClientRect();
            const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
            const borderRight = Number.parseFloat(style.borderRightWidth) || 0;
            return {
              selector: helpers.shortPath(node),
              left: rect.left + borderLeft,
              right: rect.right - borderRight,
            };
          }
          node = node.parentElement;
        }
        return null;
      };

      const controls = [];
      for (const element of document.querySelectorAll(controlSelector)) {
        if (!isVisible(element)) continue;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const ancestors = [];
        for (let node = element.parentElement; node; node = node.parentElement) ancestors.push(idOf(node));
        const parent = element.parentElement;
        controls.push({
          id: idOf(element),
          selector: helpers.shortPath(element),
          // The rendered label is what makes a height delta diagnosable ("which of
          // the two buttons wrapped?"), so it travels with the rect.
          text:
            (element.innerText ?? element.value ?? '').trim().replace(/\s+/g, ' ').slice(0, 48) ||
            (element.getAttribute('aria-label') ?? '').slice(0, 48),
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          // The no-paint-box rule (sr-only skip links, zero-area clips) is the same
          // ruler the 44x44 check uses; it lives in Node next to it, not here.
          style: {
            display: style.display,
            visibility: style.visibility,
            position: style.position,
            clip: style.clip,
            clipPath: style.clipPath,
          },
          parent: `${parent ? helpers.shortPath(parent) : 'root'}#${parent ? idOf(parent) : 0}`,
          ancestorIds: ancestors,
          clip: clippingAncestorOf(element),
        });
      }

      /**
       * The label that actually renders a nav caption. Inline leaves report
       * `clientWidth/clientHeight` as 0, so the measurements fall back to the
       * painted rect — a wrapped span doubles its rect height and still fails the
       * one-line factor.
       */
      const labelOf = (tab) => {
        const leaves = [...tab.querySelectorAll('*')].filter(
          (element) => element.children.length === 0 && (element.textContent ?? '').trim().length > 0,
        );
        if (leaves.length === 0) return (tab.textContent ?? '').trim().length > 0 ? tab : null;
        return leaves.sort(
          (first, second) => second.getBoundingClientRect().width - first.getBoundingClientRect().width,
        )[0];
      };

      let nav = { found: false, tabs: 0, labels: [] };
      let navElement = null;
      for (const element of document.querySelectorAll('nav')) {
        const box = element.getBoundingClientRect();
        const atBottom = box.bottom >= innerHeight - navBand && box.top < innerHeight;
        if (!atBottom) continue;
        const tabs = [...element.querySelectorAll('a, button')].filter((tab) => isVisible(tab));
        if (tabs.length < navMinTabs) continue;
        const labels = [];
        for (const tab of tabs) {
          const label = labelOf(tab);
          if (!label) continue;
          const rect = label.getBoundingClientRect();
          const style = getComputedStyle(label);
          const fontSize = Number.parseFloat(style.fontSize) || 12;
          const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.2;
          labels.push({
            selector: helpers.shortPath(label),
            scrollWidth: Math.round(label.scrollWidth || rect.width),
            clientWidth: Math.round(label.clientWidth || rect.width),
            clientHeight: Math.round(label.clientHeight || rect.height),
            lineHeight,
          });
        }
        nav = { found: true, tabs: tabs.length, labels };
        navElement = element;
        break;
      }

      // v0.8.2 — the three chrome anchors the RTL WebView overflow bug broke. Each
      // reports its real rect; `evaluateSurfaceBounds` enforces ±1 px at the viewport.
      const surfaceRects = [];
      const measureSurface = (name, selector, element) => {
        const target =
          element ??
          [...document.querySelectorAll(selector)].find(
            (candidate) => isVisible(candidate) && candidate.getBoundingClientRect().width > 0,
          );
        if (!target) {
          surfaceRects.push({ name, selector, present: false });
          return;
        }
        const rect = target.getBoundingClientRect();
        surfaceRects.push({ name, selector, present: true, left: rect.left, right: rect.right });
      };
      measureSurface('header', 'header');
      measureSurface('bottom-nav', 'nav', navElement);
      measureSurface('orders-surface', '[data-testid="quick-orders-surface"]');

      const style = getComputedStyle(document.documentElement);
      const surfaces = {};
      for (const name of surfaceTokens) surfaces[name] = style.getPropertyValue(name).trim();

      return {
        innerWidth,
        innerHeight,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
        controls,
        nav,
        surfaceRects,
        requiredSurfaceNames,
        surfaces,
      };
    },
    {
      controlSelector: GEOMETRY_CONTROL_SELECTOR,
      navBand: 120,
      navMinTabs: 4,
      surfaceTokens: ['--card', '--background', '--border'],
      requiredSurfaceNames: options.route === '/merchant/orders'
        ? ['header', 'bottom-nav', 'orders-surface']
        : [],
    },
  );

  const baseline = resolveGeometryBaseline(options, mode);
  // Skip exactly what the 44x44 ruler skips (sr-only skip links, zero-area clips,
  // off-canvas fixed overlays) so both rulers agree on "is this control painted?".
  const viewport = { width: measured.innerWidth, height: measured.innerHeight };
  const controls = measured.controls
    .filter((control) => !hasNoPaintBox({ rect: control.rect, style: control.style, viewport }))
    .map((control) => ({
      ...control,
      left: control.rect.left,
      right: control.rect.right,
      top: control.rect.top,
      bottom: control.rect.bottom,
      width: control.rect.width,
      height: control.rect.height,
      centerY: control.rect.top + control.rect.height / 2,
    }));

  const geometry = evaluateGeometry({ ...measured, controls }, {
    lightMode: mode.theme === 'light',
    baseline,
  });

  const requiredSurfaceNames = options.route === '/merchant/orders'
    ? ['header', 'bottom-nav', 'orders-surface']
    : [];
  const viewportChecks = [];
  const viewportFailures = [];
  for (const width of [360, 375]) {
    await page.setViewportSize({ width, height: options.viewport.height });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    const narrowMeasured = await page.evaluate(() => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const rectOf = (element) => {
        if (!element || !visible(element)) return { present: false };
        const rect = element.getBoundingClientRect();
        return { present: true, left: rect.left, right: rect.right };
      };
      const bottomNav = [...document.querySelectorAll('nav')]
        .find((element) => {
          const rect = element.getBoundingClientRect();
          return visible(element) && rect.bottom >= window.innerHeight - 120 && rect.top < window.innerHeight;
        });
      const style = getComputedStyle(document.documentElement);
      const context = document.createElement('canvas').getContext('2d');
      const mobileRows = [...document.querySelectorAll('[data-testid="quick-order-mobile-row"]')].map((row) => {
        const first = row.querySelector('[data-testid="quick-order-row-line-1"]');
        const second = row.querySelector('[data-testid="quick-order-row-line-2"]');
        const select = row.querySelector('select');
        const selectStyle = getComputedStyle(select);
        context.font = selectStyle.font;
        const textWidth = context.measureText(select.selectedOptions[0].textContent).width;
        const available = select.clientWidth - parseFloat(selectStyle.paddingInlineStart) - parseFloat(selectStyle.paddingInlineEnd) - 20;
        const leaves = [...row.querySelectorAll('time, [data-testid="quick-order-amount"]')];
        const secondRects = [...second.querySelectorAll('select, button, bdi')].map((element) => element.getBoundingClientRect());
        return {
          lines: row.children.length,
          firstHeight: first.getBoundingClientRect().height,
          secondHeight: second.getBoundingClientRect().height,
          selectTextWidth: textWidth,
          selectAvailable: available,
          fullText: leaves.every((element) => element.scrollWidth <= element.clientWidth),
          nonOverlapping: secondRects.every((rect, index) => secondRects.every((other, otherIndex) => index === otherIndex || rect.right <= other.left || other.right <= rect.left)),
        };
      });
      return {
        mobileRows,
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body?.scrollWidth ?? 0,
        controls: [],
        nav: { found: false, tabs: 0, labels: [] },
        surfaceRects: [
          { name: 'header', selector: 'header', ...rectOf(document.querySelector('header')) },
          { name: 'bottom-nav', selector: 'nav', ...rectOf(bottomNav) },
          { name: 'orders-surface', selector: '[data-testid="quick-orders-surface"]', ...rectOf(document.querySelector('[data-testid="quick-orders-surface"]')) },
        ],
        surfaces: {
          '--card': style.getPropertyValue('--card').trim(),
          '--background': style.getPropertyValue('--background').trim(),
          '--border': style.getPropertyValue('--border').trim(),
        },
      };
    });
    narrowMeasured.requiredSurfaceNames = requiredSurfaceNames;
    const viewportGeometry = evaluateGeometry(narrowMeasured, { lightMode: mode.theme === 'light' });
    const checks = {
      'page-overflow': viewportGeometry.checks['page-overflow'],
      'surface-bounds': viewportGeometry.checks['surface-bounds'],
    };
    const failures = viewportGeometry.failures.filter(
      (failure) => failure.check === 'geometry:page-overflow' || failure.check === 'geometry:surface-bounds',
    ).map((failure) => ({ ...failure, detail: `[${width}px] ${failure.detail}` }));
    viewportChecks.push({ width, pass: failures.length === 0, checks, mobileRows: narrowMeasured.mobileRows ?? [] });
    viewportFailures.push(...failures);
  }
  await page.setViewportSize({ ...options.viewport });

  return {
    ...geometry,
    pass: geometry.pass && viewportFailures.length === 0,
    failures: [...geometry.failures, ...viewportFailures],
    skippedControls: measured.controls.length - controls.length,
    viewportChecks,
    viewport: { ...options.viewport },
    mode: mode.name,
  };
}

/** `--geometry-baseline` — the same route's recorded before-run, if provided. */
function resolveGeometryBaseline(options, mode) {
  const baseline = options.geometryBaselineData;
  if (!baseline) return null;
  if (baseline.route !== options.route) return null;
  const recorded = baseline.modes?.[mode.name]?.geometry?.surfaces;
  if (!recorded || typeof recorded.cardVsBackground !== 'number') return null;
  return { cardVsBackground: recorded.cardVsBackground };
}

async function auditMode(browser, options, mode) {
  const fixture = options.fixture ?? null;
  const context = await browser.newContext({
    viewport: { ...options.viewport },
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(STATE_TIMEOUT_MS);

  /** §4.2(3) — every unmatched /api/** call in this mode, in request order. */
  const unmatchedApi = [];

  /** §4.3 — the harness's own request counter, the deterministic `networkidle`. */
  const inflight = { count: 0 };
  page.on('request', () => {
    inflight.count += 1;
  });
  page.on('requestfinished', () => {
    inflight.count = Math.max(0, inflight.count - 1);
  });
  page.on('requestfailed', () => {
    inflight.count = Math.max(0, inflight.count - 1);
  });

  try {
    // D-W2-5.2 — `frontend/index.html` now loads telegram-web-app.js, and that script
    // assigns its own `Telegram.WebApp` (empty `initData` in a plain browser) over the
    // harness's mock. With `--mock-tma` the injected initData IS the launch context, so
    // the bootstrap script is served empty and the mock survives verbatim.
    if (options.mockTma) {
      await page.route(TELEGRAM_BOOTSTRAP_URL, (route) =>
        route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
      );
    }

    // §4.2(1) — determinism: the app reads lang/theme and the seeded session before the
    // first render. The fixture may not clobber the two mode keys.
    await context.addInitScript(
      ({ lang, theme, mockTelegram, initData, session, storage, tgTheme, forceTheme }) => {
        try {
          window.sessionStorage.setItem('telegram-crm:lang', lang);
          // ADR-0020 Decision 2 / v0.4.1 §B — the canonical preference is `theme_mode`
          // and it only ever holds `light` or `dark`; seeding it is what makes each
          // matrix entry a real explicit choice rather than a guess.
          //
          // L-4 / Wave 9 — a `--tg-theme` run must stay in automatic (inherited)
          // mode: no manual preference is seeded, so the client palette owns the
          // result. The light/dark legacy pair is still seeded alongside the new
          // key (a pre-merge user who then picked a mode), which also proves the
          // canonical key wins over the legacy pair on read.
          //
          // ui-light-mode §5 — `--tg-theme-force <light|dark>` is the exception: it
          // seeds exactly those three keys while the injected client keeps its own
          // `themeParams`/`colorScheme`, which is the "manual override on a dark
          // client" path (green-amoled + a Light preference).
          if (!tgTheme || forceTheme) {
            window.localStorage.setItem('theme_mode', theme);
            if (theme === 'light' || theme === 'dark') {
              window.localStorage.setItem('telegram-crm:theme', theme);
              window.localStorage.setItem('telegram-crm:theme-manual', '1');
            }
          }

          // §4.2(1) — the seeded session is what AuthProvider reads before bootstrap.
          if (session) {
            window.sessionStorage.setItem('telegram-crm:session', JSON.stringify(session));
          }

          if (storage) {
            for (const [key, value] of Object.entries(storage.sessionStorage ?? {})) {
              if (key === 'telegram-crm:lang') continue;
              window.sessionStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
            }
            for (const [key, value] of Object.entries(storage.localStorage ?? {})) {
              // L-4 — the seeded mode owns the theme keys; a fixture must not clobber them.
              if (key === 'theme_mode' || key === 'telegram-crm:theme' || key === 'telegram-crm:theme-manual') continue;
              window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
            }
          }
        } catch {
          // about:blank / storage disabled — the state wait below will fail loudly.
        }

        if (mockTelegram) {
          window.Telegram = {
            WebApp: {
              initData,
              initDataUnsafe: { user: { id: 1, language_code: 'en', username: 'audit_bot' } },
              colorScheme: tgTheme ? tgTheme.scheme : theme,
              themeParams: tgTheme ? tgTheme.themeParams : {},
              platform: 'android',
              version: '8.0',
              isVersionAtLeast: () => true,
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
      {
        lang: mode.lang,
        theme: mode.theme,
        mockTelegram: options.mockTma,
        initData: options.initData ?? DEFAULT_MOCK_INIT_DATA,
        session: fixture?.session ?? null,
        storage: fixture?.storage ?? null,
        tgTheme: options.tgTheme
          ? { scheme: options.tgTheme.scheme, themeParams: options.tgTheme.themeParams }
          : null,
        forceTheme: options.tgThemeForce ?? null,
      },
    );

    // §4.2(2) — installed after newPage() and before page.goto().
    // §4.2(3) — the glob covers every `/api/**` path; stub matching is unchanged
    // (exact fixture path, all of them `/api/v1/...`).
    if (fixture) {
      await page.route(API_ROUTE_GLOB, async (route) => {
        const request = route.request();
        const target = new URL(request.url());
        const stub = matchStub(fixture.api ?? [], request.method(), target);

        if (!stub) {
          unmatchedApi.push({ method: request.method(), path: target.pathname, query: target.search });
          await route.fulfill({
            status: UNMATCHED_API_STATUS,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: 'audit_no_fixture', path: target.pathname }),
          });
          return;
        }

        await route.fulfill({
          status: Number.isInteger(stub.status) ? stub.status : 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(stub.json ?? null),
        });
      });
    }

    // Fixture `assets` — media the page under audit renders (`/files/products/…`), which
    // is not an `/api/**` call: a built `dist/` served by `vite preview` has no upload
    // directory, so a fixture that stubs a product with an image would otherwise fail
    // `direction-and-images` on a 404. Each glob is answered with one deterministic SVG
    // placeholder, so the *layout* is real and the pixel content is not the subject.
    for (const glob of fixture?.assets ?? []) {
      await page.route(glob, (route) =>
        route.fulfill({ status: 200, headers: { 'content-type': 'image/svg+xml' }, body: PLACEHOLDER_MEDIA_SVG }),
      );
    }

    const url = `${options.baseUrl}${options.route}`;
    try {
      // §4.3 — deterministic readiness, no `networkidle`: `load` fires once the
      // document and its first-party assets are in, and the bounded polls below
      // (fonts, app state, request quiescence, anchor attach) are the real
      // state contract.
      await page.goto(url, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
    } catch (error) {
      throw new Error(`navigation to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Webfonts gate text geometry (line wrapping at 375 px), so wait for the
    // document's font set to settle before any measurement or screenshot.
    await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => undefined) : undefined));

    // §4.3 — deterministic readiness in three bounded steps, none of which is the
    // gate itself (`checkPrecondition()` below still fails unless the anchor is
    // *rendered* `min` times, and the five checks always run):
    //   1. the app's own state — html[lang]/[dir], the theme class, a mounted #root;
    //   2. the in-flight request counter — lazy route chunks start after `load`;
    //   3. the fixture's readback anchor attaching (the route really mounted), then
    //      the queries that mount fired settling back to zero.
    // Every step is bounded and non-fatal: a page that never gets there is a
    // recorded FAIL with the real counts, not a harness error.
    const readiness = { state: false, quiescent: false, mounted: null, settled: false };

    readiness.state = await page
      .waitForFunction(
        ({ lang, theme, dir }) => {
          const root = document.documentElement;
          if (root.getAttribute('lang') !== lang || root.getAttribute('dir') !== dir) return false;
          // ADR-0020 — `data-theme` is the only attribute the stylesheet keys on, so
          // it is what proves the 3-way mode actually applied. `.dark` is a
          // projection of the mode (present for dark only), kept as the second half
          // of the contract because Tailwind `dark:` variants key on it.
          if (root.getAttribute('data-theme') !== theme) return false;
          if (root.classList.contains('dark') !== (theme === 'dark')) return false;
          const mount = document.getElementById('root');
          return Boolean(mount && mount.children.length > 0);
        },
        { lang: mode.lang, theme: mode.theme, dir: mode.dir },
        { timeout: STATE_TIMEOUT_MS },
      )
      .then(() => true)
      .catch(() => false);

    readiness.quiescent = await waitForQuiescence(page, inflight);

    const readinessExpectation = fixture || options.expect ? resolveExpectation(fixture, options) : null;
    if (readinessExpectation?.selector) {
      // Presence only — the visibility requirement is enforced by the gate below.
      readiness.mounted = await page
        .waitForSelector(readinessExpectation.selector, { state: 'attached', timeout: STATE_TIMEOUT_MS })
        .then(() => true)
        .catch(() => false);
      readiness.settled = await waitForQuiescence(page, inflight);
    }

    await nextFrame(page);
    await page.evaluate(installDomHelpers);

    const checks = {};
    const failures = [];
    let precondition = { pass: true, selector: null, detail: 'no fixture readback gate' };

    // §4.2(4)(5) — interactions first, then the precondition gate, both after the
    // readiness wait and before any check/screenshot.
    if (fixture || options.expect) {
      await runInteractions(page, fixture, mode);
      if (fixture?.interact?.length) {
        await nextFrame(page);
        await page.evaluate(installDomHelpers);
      }
      const expectation = resolveExpectation(fixture, options);
      precondition = await checkPrecondition(page, expectation);
      if (!precondition.pass) {
        failures.push({ check: 'precondition', selector: precondition.selector, detail: precondition.detail });
      }
    }

    for (const unmatched of unmatchedApi) {
      failures.push({
        check: 'api-fixtures',
        selector: unmatched.path,
        detail: `no fixture for ${unmatched.method} ${unmatched.path}${unmatched.query}`,
      });
    }

    const results = [
      ['no-horizontal-scroll', () => checkNoHorizontalScroll(page, options.viewport)],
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

    // Optional, route-specific gates. They are recorded outside the five-check
    // contract (the report always carries those five keys) and still fail the mode.
    const gallery = await checkGalleryGeometry(page);
    if (!gallery.pass) {
      failures.push({ check: 'gallery-geometry', selector: '[data-testid="product-gallery-track"]', detail: gallery.detail });
    }

    const sortMenu = await checkSortMenuContainment(page);
    if (!sortMenu.pass) {
      failures.push({ check: 'sort-menu-containment', selector: '[role="menu"]', detail: sortMenu.detail });
    }

    let themeCheck = null;
    if (options.tgTheme) {
      themeCheck = await checkTelegramTheme(page, options.tgTheme, options.tgThemeForce);
      if (!themeCheck.pass) {
        failures.push({ check: 'theme-tokens', selector: 'html', detail: themeCheck.detail });
      }
    }

    const probes = [];
    for (const selector of options.probes) {
      const probe = await checkProbe(page, selector);
      probes.push(probe);
      if (!probe.pass) {
        failures.push({ check: 'probe', selector, detail: probe.detail });
      }
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    await nextFrame(page);

    // --reach is measured here, not next to --probe: the gate is "inside the FIRST
    // screen", so the scroll must be back at the top before any rect is read.
    const reach = [];
    for (const selector of options.reach) {
      const gate = await checkReach(page, selector);
      reach.push(gate);
      if (!gate.pass) {
        failures.push({ check: 'reach', selector, detail: gate.detail });
      }
    }

    // --geometry: measured on the settled, top-of-page state — the same state the
    // full-page screenshot shows — so the numbers and the picture describe one page.
    let geometry = null;
    if (options.geometry) {
      geometry = await checkGeometry(page, options, mode);
      if (options.route === '/merchant/orders') {
        const rows = geometry.viewportChecks.flatMap(({ width, mobileRows }) => mobileRows.map((row) => ({ width, ...row })));
        const rowFailures = rows.filter((row) =>
          row.lines !== 2 || row.firstHeight <= 0 || row.secondHeight <= 0 ||
          row.selectTextWidth > row.selectAvailable || !row.fullText || !row.nonOverlapping,
        );
        geometry.mobileRowChecks = { rows: rows.length, pass: rowFailures.length === 0, details: rows };
        if (rowFailures.length > 0) {
          geometry.pass = false;
          geometry.failures.push({ check: 'geometry:orders-mobile-rows', selector: '[data-testid="quick-order-mobile-row"]', detail: JSON.stringify(rowFailures) });
        }
      }
      failures.push(...geometry.failures);
    }

    await page.screenshot({ path: path.join(options.outDir, shotName(mode, options)), fullPage: true });

    const checksPass = CHECK_NAMES.every((name) => checks[name]?.pass === true);
    // The route gates are recorded in `failures` AND fold into `pass`: a gate that
    // only writes a log line is not a gate (Wave 10 A-3).
    const routeGatesPass = gallery.pass && sortMenu.pass;
    const pass =
      checksPass &&
      routeGatesPass &&
      precondition.pass &&
      unmatchedApi.length === 0 &&
      (themeCheck?.pass ?? true) &&
      (geometry?.pass ?? true) &&
      probes.every((probe) => probe.pass) &&
      reach.every((gate) => gate.pass);
    return {
      pass,
      checks,
      failures,
      precondition,
      unmatchedApi,
      readiness,
      themeCheck,
      gallery,
      sortMenu,
      geometry,
      probes,
      reach,
    };
  } finally {
    await context.close();
  }
}

/** §4.1 — screenshot file name for a mode, e.g. `fa-dark-375.png`. */
function shotName(mode, options) {
  return `${mode.name}${options.shotSuffix ?? ''}.png`;
}

/** §4.5 — 2x2 contact sheet, built inside Playwright from base64 data URIs. */
async function writeContactSheet(browser, outDir, modes, shotSuffix) {
  const context = await browser.newContext({ viewport: { width: 810, height: 1200 } });
  const page = await context.newPage();

  try {
    const cells = modes.map((mode) => {
      const file = path.join(outDir, `${mode.name}${shotSuffix ?? ''}.png`);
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
  if (options.fixtures) {
    options.fixture = loadFixture(options.fixtures);
  }
  // `--geometry-baseline` — a previous report.json; the light-mode card separation
  // may not regress against it by more than 0.005.
  if (options.geometryBaseline) {
    try {
      options.geometryBaselineData = JSON.parse(fs.readFileSync(options.geometryBaseline, 'utf8'));
    } catch (error) {
      usageError(
        `--geometry-baseline could not be read (${options.geometryBaseline}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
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

    const auditModes = modesFor(options);
    const modes = {};
    for (const mode of auditModes) {
      const result = await withTimeout(auditMode(browser, options, mode), MODE_TIMEOUT_MS, `mode ${mode.name}`);
      modes[mode.name] = result;
      const failedChecks = [
        ...CHECK_NAMES.filter((name) => result.checks[name]?.pass !== true),
        ...(result.gallery?.pass === false ? ['gallery-geometry'] : []),
        ...(result.sortMenu?.pass === false ? ['sort-menu-containment'] : []),
        ...(result.precondition?.pass === false ? ['precondition'] : []),
        ...(result.unmatchedApi.length > 0 ? ['api-fixtures'] : []),
        ...(result.themeCheck && !result.themeCheck.pass ? ['theme-tokens'] : []),
        ...(result.geometry
          ? Object.entries(result.geometry.checks)
              .filter(([, check]) => check.pass !== true)
              .map(([name]) => `geometry:${name}`)
          : []),
        ...(result.probes.some((probe) => !probe.pass) ? ['probe'] : []),
        ...((result.reach ?? []).some((gate) => !gate.pass) ? ['reach'] : []),
      ];
      const status = result.pass ? 'PASS' : `FAIL (${failedChecks.join(', ')})`;
      process.stdout.write(`${mode.name.padEnd(9)} ${status}\n`);
      if (result.geometry) {
        // Numeric actuals on stdout too: the geometry sweep's summary is built from
        // these lines, including the runs that passed.
        const surfaces = result.geometry.surfaces;
        process.stdout.write(
          `          geometry cardVsBackground ${surfaces.cardVsBackground ?? 'n/a'} borderVsCard ${surfaces.borderVsCard ?? 'n/a'}\n`,
        );
      }
    }

    const report = {
      baseUrl: options.baseUrl,
      route: options.route,
      outDir: options.outDir,
      generatedAt: new Date().toISOString(),
      tgTheme: options.tgTheme?.name ?? null,
      tgThemeForce: options.tgThemeForce ?? null,
      viewport: { ...options.viewport },
      geometryEnabled: options.geometry === true,
      probe: options.probes,
      reach: options.reach,
      modes,
    };
    fs.writeFileSync(path.join(options.outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    await writeContactSheet(browser, options.outDir, auditModes, options.shotSuffix);

    const allPass = auditModes.every((mode) => modes[mode.name].pass === true);
    process.stdout.write(`report: ${path.join(options.outDir, 'report.json')}\n`);
    process.stdout.write(
      `screenshots: ${auditModes.map((mode) => shotName(mode, options)).join(', ')}, contact-sheet.png\n`,
    );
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
