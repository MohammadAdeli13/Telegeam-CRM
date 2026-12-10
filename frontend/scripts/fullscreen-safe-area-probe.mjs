#!/usr/bin/env node
/**
 * Full Screen safe-area geometry probe — v0.3.0-b6 (ADR-0012, Gate 4).
 *
 * The visual audit (`ui-visual-audit.mjs`) proves *zero drift* at zero inset; this
 * probe proves the opposite end of the contract: with a real Full Screen Telegram
 * sample (`isFullscreen: true`, `safeAreaInset.top = 44`, `contentSafeAreaInset.top = 46`,
 * `bottom = 34`) **no interactive control and no text** may land inside the band the
 * Telegram floating buttons occupy at the top of the screen, and every bottom-anchored
 * bar must reserve the bottom inset.
 *
 * It also exercises the runtime contract: the CSS tokens must follow a live
 * `safeAreaChanged` / `fullscreenChanged` dispatch, and a non-fullscreen client must
 * fall back to the browser `env()` value (0px on desktop Chromium) with no stale value.
 *
 * Usage:
 *   pnpm --dir frontend preview --host 127.0.0.1 --port 4173 --strictPort   # production build
 *   node frontend/scripts/fullscreen-safe-area-probe.mjs --base-url http://127.0.0.1:4173
 *
 * Exit code 0 only when every case passes.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(HERE, 'audit-fixtures');

/** Telegram's floating Close / collapse / menu controls occupy this band. */
const UNSAFE_TOP_PX = 90; // 44 (device safe area) + 46 (content safe area)
const SAFE_BOTTOM_PX = 34;
const TELEGRAM_BOOTSTRAP_URL = 'https://telegram.org/js/telegram-web-app.js';

const FULLSCREEN_INSETS = {
  safeAreaInset: { top: 44, bottom: 34, left: 0, right: 0 },
  contentSafeAreaInset: { top: 46, bottom: 0, left: 0, right: 0 },
};

const CASES = [
  { id: 'auth', route: '/auth', fixture: 'shell-auth-anon.json', anchor: 'main' },
  { id: 'onboarding', route: '/onboarding', fixture: 'shell-onboarding.json', anchor: '#shop-name, #shop-slug' },
  { id: 'merchant-dashboard', route: '/merchant', fixture: 'merchant-dashboard.json', anchor: 'main ul > li' },
  {
    id: 'merchant-orders',
    route: '/merchant/orders',
    fixture: 'merchant-orders.json',
    anchor: 'main',
  },
  {
    id: 'merchant-receipt-lightbox',
    route: '/merchant',
    fixture: 'merchant-dashboard-receipt.json',
    anchor: 'main ul > li',
    openLightbox: 'receipt',
  },
  { id: 'storefront-catalog', route: '/s/noor-gallery', fixture: 'storefront-catalog.json', anchor: 'main h1' },
  {
    id: 'storefront-product-lightbox',
    route: '/s/noor-gallery/products/33333333-3333-4333-8333-333333333333',
    fixture: 'storefront-product-detail.json',
    anchor: '[data-testid="product-gallery-track"], main h1',
    openLightbox: 'product',
  },
];

function parseArgs(argv) {
  const options = {
    baseUrl: 'http://127.0.0.1:4173',
    outDir: '.audit-out/fullscreen',
    lang: 'fa',
    theme: 'light',
    mode: 'fullscreen',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url') options.baseUrl = argv[++i];
    else if (arg === '--out-dir') options.outDir = argv[++i];
    else if (arg === '--lang') options.lang = argv[++i];
    else if (arg === '--theme') options.theme = argv[++i];
    else if (arg === '--mode') options.mode = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: fullscreen-safe-area-probe.mjs [--base-url URL] [--out-dir DIR] [--lang fa|en] [--theme light|dark] [--mode fullscreen|zero]',
      );
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['fullscreen', 'zero'].includes(options.mode)) throw new Error(`unknown mode: ${options.mode}`);
  return options;
}

async function loadFixture(name) {
  if (!name) return null;
  return JSON.parse(await readFile(path.join(FIXTURE_DIR, name), 'utf8'));
}

function matchStub(stubs, method, url) {
  return stubs.find((stub) => {
    const stubMethod = typeof stub.method === 'string' ? stub.method.toUpperCase() : 'GET';
    if (stubMethod !== method.toUpperCase()) return false;
    if (stub.path !== url.pathname) return false;
    if (!stub.query) return true;
    return Object.entries(stub.query).every(([key, expected]) => url.searchParams.get(key) === String(expected));
  });
}

/**
 * Installs the fake bridge BEFORE the app boots. `onEvent` keeps a registry so the
 * probe can mutate the live insets and dispatch the real Telegram events afterwards.
 */
function bridgeInitScript() {
  return ({ lang, theme, initData, session, insets, fullscreen }) => {
    try {
      window.sessionStorage.setItem('telegram-crm:lang', lang);
      window.localStorage.setItem('telegram-crm:theme', theme);
      window.localStorage.setItem('telegram-crm:theme-manual', '1');
      if (session) window.sessionStorage.setItem('telegram-crm:session', JSON.stringify(session));
    } catch {
      /* storage disabled — the readiness anchor will fail loudly */
    }

    const handlers = new Map();
    const webApp = {
      initData,
      initDataUnsafe: { user: { id: 1, language_code: lang, username: 'audit_bot' } },
      colorScheme: theme,
      themeParams: {},
      platform: 'android',
      version: '8.0',
      isFullscreen: fullscreen,
      isExpanded: true,
      safeAreaInset: { ...insets.safeAreaInset },
      contentSafeAreaInset: { ...insets.contentSafeAreaInset },
      viewportHeight: window.innerHeight,
      viewportStableHeight: window.innerHeight,
      isVersionAtLeast: () => true,
      ready() {},
      expand() {},
      close() {},
      setHeaderColor() {},
      setBackgroundColor() {},
      setBottomBarColor() {},
      openTelegramLink() {},
      openLink() {},
      requestContact() {},
      disableVerticalSwipes() {},
      lockOrientation() {},
      HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
      onEvent(name, cb) {
        const list = handlers.get(name) ?? [];
        list.push(cb);
        handlers.set(name, list);
      },
      offEvent(name, cb) {
        const list = handlers.get(name) ?? [];
        handlers.set(name, list.filter((entry) => entry !== cb));
      },
      /** probe-only hooks (never used by app code) */
      __handlers: handlers,
      __dispatch(name) {
        for (const cb of handlers.get(name) ?? []) cb();
      },
      __listenerCount(name) {
        return (handlers.get(name) ?? []).length;
      },
    };

    window.Telegram = { WebApp: webApp };
  };
}

async function installRoutes(page, fixture) {
  if (!fixture?.api?.length) return;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    const stub = matchStub(fixture.api, request.method(), target);
    if (!stub) {
      await route.fulfill({
        status: 404,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'probe_no_fixture', path: target.pathname }),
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

/**
 * Every visible text run or interactive control that starts inside the unsafe
 * band. `scope` narrows the walk to the topmost match — needed for overlays,
 * where the page underneath is still in the DOM (and visually covered) and
 * would otherwise be reported as a violation of the overlay's geometry.
 */
async function findUnsafeTopElements(page, unsafeTop, scope = null) {
  return page.evaluate(({ limit, scope: scopeSelector }) => {
    const violations = [];
    const seen = new Set();
    const root = scopeSelector
      ? (Array.from(document.querySelectorAll(scopeSelector)).at(-1) ?? document.body)
      : document.body;
    const elements = Array.from(root.querySelectorAll('*'));

    for (const element of elements) {
      const tag = element.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'path') continue;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (Number.parseFloat(style.opacity) === 0) continue;
      if (element.closest('[aria-hidden="true"]')) continue;
      if (style.pointerEvents === 'none' && !element.matches('input,select,textarea')) continue;

      const interactive = element.matches(
        'button, a[href], input, select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])',
      );
      let ownText = '';
      for (const node of element.childNodes) {
        if (node.nodeType === 3 && node.textContent.trim().length > 0) ownText += node.textContent.trim();
      }
      if (!interactive && ownText.length === 0) continue;

      const rect = element.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (rect.bottom <= 0) continue;
      if (rect.top >= limit) continue;

      const key = `${tag}|${Math.round(rect.top)}|${ownText.slice(0, 30)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({
        tag,
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        text: (ownText || element.textContent || '').trim().slice(0, 48),
      });
    }

    violations.sort((a, b) => a.top - b.top);
    return violations;
  }, { limit: unsafeTop, scope });
}

/** Bottom-anchored bars must reserve the bottom inset. */
async function findUnsafeBottomBars(page, safeBottom) {
  return page.evaluate((limit) => {
    const violations = [];
    for (const element of document.querySelectorAll('body *')) {
      const style = window.getComputedStyle(element);
      if (style.position !== 'fixed' && style.position !== 'sticky') continue;
      const rect = element.getBoundingClientRect();
      if (rect.height < 8) continue;
      if (rect.bottom < window.innerHeight - 2) continue;
      const paddingBottom = Number.parseFloat(style.paddingBottom || '0');
      if (paddingBottom + 0.5 >= limit) continue;
      violations.push({
        tag: element.tagName.toLowerCase(),
        className: element.className?.toString().slice(0, 80) ?? '',
        paddingBottom,
      });
    }
    return violations;
  }, safeBottom);
}

/** Geometry snapshot used for the zero-inset drift diff. */
async function collectLayoutSnapshot(page) {
  return page.evaluate(() => {
    const round = (value) => Math.round(value * 100) / 100;
    const tokens = {};
    for (const name of ['--app-safe-top', '--app-safe-bottom', '--app-safe-left', '--app-safe-right']) {
      // The declaration is a `calc()`; resolve it the way `readToken` does.
      const probe = document.createElement('div');
      probe.style.cssText = `position:absolute;top:-9999px;left:-9999px;padding-top:var(${name});`;
      document.body.append(probe);
      tokens[name] = window.getComputedStyle(probe).paddingTop.trim();
      probe.remove();
    }
    const headers = [];
    const bottomBars = [];
    for (const element of document.querySelectorAll('body *')) {
      const style = window.getComputedStyle(element);
      if (style.position !== 'fixed' && style.position !== 'sticky') continue;
      const rect = element.getBoundingClientRect();
      if (rect.height < 8 || rect.width < 40) continue;
      const entry = {
        tag: element.tagName.toLowerCase(),
        cls: (element.className?.toString() ?? '').split(/\s+/).filter(Boolean).slice(-3).join(' '),
        paddingTop: round(Number.parseFloat(style.paddingTop || '0')),
        paddingBottom: round(Number.parseFloat(style.paddingBottom || '0')),
        top: round(rect.top),
        bottom: round(rect.bottom),
      };
      if (rect.top <= 1) headers.push(entry);
      else if (rect.bottom >= window.innerHeight - 2) bottomBars.push(entry);
    }
    const interactiveTops = [];
    for (const element of document.querySelectorAll('button, a[href], input, select, textarea, [role="button"]')) {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0) continue;
      interactiveTops.push(round(rect.top));
    }
    return { tokens, headers, bottomBars, minInteractiveTop: interactiveTops.length ? Math.min(...interactiveTops) : null };
  });
}

/**
 * Reads a `--app-safe-*` token as **used pixels**. The declaration is a
 * `calc()`, and Chromium does not serialise a numeric result for an
 * unregistered custom property, so the value is resolved through a throwaway
 * element that consumes it as padding.
 */
function readToken(page, name) {
  return page.evaluate((token) => {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;top:-9999px;left:-9999px;padding-top:var(${token});`;
    document.body.append(probe);
    const resolved = window.getComputedStyle(probe).paddingTop;
    const declared = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    probe.remove();
    return Number.parseFloat(resolved || '0') === 0 && declared === '' ? '' : String(Number.parseFloat(resolved || '0'));
  }, name);
}

async function openLightbox(page, kind, lang) {
  if (kind === 'receipt') {
    const review = page.getByRole('button', { name: lang === 'fa' ? 'بررسی فیش' : 'Review receipt' });
    await review.first().click({ timeout: 5000 });
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    const zoom = page.getByRole('button', {
      name: lang === 'fa' ? 'مشاهده تصویر فیش در اندازه کامل' : 'View the full-size receipt image',
    });
    await zoom.first().click({ timeout: 5000 });
    await page.waitForSelector('[role="dialog"][aria-modal="true"]', { timeout: 5000 });
    return 'receipt lightbox';
  }
  if (kind === 'product') {
    const galleryButton = page.locator('[data-testid="product-gallery-track"] button').first();
    await galleryButton.click({ timeout: 5000 });
    await page.waitForSelector('[role="dialog"][aria-modal="true"]', { timeout: 5000 });
    return 'product lightbox';
  }
  throw new Error(`unknown lightbox kind: ${kind}`);
}

async function runCase({ chromium, options, outDir, testCase }) {
  const fixture = await loadFixture(testCase.fixture);
  const zero = options.mode === 'zero';
  const insets = zero
    ? { safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 }, contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 } }
    : FULLSCREEN_INSETS;
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const result = { id: testCase.id, route: testCase.route, mode: options.mode, checks: [], pass: true, snapshot: null };
  const record = (name, ok, detail) => {
    result.checks.push({ name, ok, detail });
    if (!ok) result.pass = false;
  };

  try {
    await context.addInitScript(bridgeInitScript(), {
      lang: options.lang,
      theme: options.theme,
      initData: 'query_id=probe&user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=probe',
      session: fixture?.session ?? null,
      insets,
      fullscreen: !zero,
    });
    // The page loads Telegram's real SDK, which would overwrite the propped bridge
    // with a version that has no safe-area fields — neutralise it first.
    await context.route(TELEGRAM_BOOTSTRAP_URL, (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: '/* probe-owned bridge */' }),
    );
    await installRoutes(page, fixture);

    await page.goto(`${options.baseUrl}${testCase.route}`, { waitUntil: 'load', timeout: 30000 });
    await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => undefined) : undefined));
    if (testCase.anchor) await page.waitForSelector(testCase.anchor, { timeout: 15000 });

    if (zero) {
      // Zero inset (plain browser, Compact, Full Size): nothing may add space.
      const snapshot = await collectLayoutSnapshot(page);
      result.snapshot = snapshot;
      record('token --app-safe-top = 0px', Number.parseFloat(snapshot.tokens['--app-safe-top']) === 0, snapshot.tokens['--app-safe-top']);
      record('token --app-safe-bottom = 0px', Number.parseFloat(snapshot.tokens['--app-safe-bottom']) === 0, snapshot.tokens['--app-safe-bottom']);
      const inflatedHeaders = snapshot.headers.filter((entry) => entry.paddingTop !== 0);
      record('headers add no top padding at zero inset', inflatedHeaders.length === 0, inflatedHeaders);
      const inflatedBars = snapshot.bottomBars.filter((entry) => entry.paddingBottom > 12.01);
      record('bottom bars keep their floor (<=12px)', inflatedBars.length === 0, inflatedBars);
      return result;
    }

    // 1) the token actually carries the sampled sum
    const topToken = await readToken(page, '--app-safe-top');
    record('token --app-safe-top = 90px', Number.parseFloat(topToken) === UNSAFE_TOP_PX, topToken);

    // 2) nothing interactive or textual starts inside the band
    const topViolations = await findUnsafeTopElements(page, UNSAFE_TOP_PX);
    record(`no control/text above y=${UNSAFE_TOP_PX}`, topViolations.length === 0, topViolations.slice(0, 8));

    // 3) bottom bars reserve the inset
    const bottomViolations = await findUnsafeBottomBars(page, SAFE_BOTTOM_PX);
    record(`bottom bars reserve ${SAFE_BOTTOM_PX}px`, bottomViolations.length === 0, bottomViolations.slice(0, 5));

    // Evidence: keep the sampled geometry, not just the pass flag, so the JSON
    // proves *why* the case is green (tokens, header/bottom-bar boxes, counts).
    result.snapshot = {
      ...(await collectLayoutSnapshot(page)),
      violations: { top: topViolations.length, bottom: bottomViolations.length },
    };

    // 4) live dispatch: a changed sample must move the token (44+46 → 20+46)
    await page.evaluate(() => {
      window.Telegram.WebApp.safeAreaInset = { top: 20, bottom: 34, left: 0, right: 0 };
      window.Telegram.WebApp.__dispatch('safeAreaChanged');
    });
    const changedToken = await readToken(page, '--app-safe-top');
    record('safeAreaChanged updates the token (66px)', Number.parseFloat(changedToken) === 66, changedToken);

    // 5) leaving full screen returns the browser fallback (0px on desktop Chromium)
    await page.evaluate(() => {
      window.Telegram.WebApp.isFullscreen = false;
      window.Telegram.WebApp.__dispatch('fullscreenChanged');
    });
    const compactToken = await readToken(page, '--app-safe-top');
    record('compact falls back to env() (0px)', Number.parseFloat(compactToken) === 0, compactToken);

    // 6) back to full screen: no stale value, geometry holds again
    await page.evaluate(() => {
      window.Telegram.WebApp.isFullscreen = true;
      window.Telegram.WebApp.safeAreaInset = { top: 44, bottom: 34, left: 0, right: 0 };
      window.Telegram.WebApp.__dispatch('contentSafeAreaChanged');
    });
    const restoredToken = await readToken(page, '--app-safe-top');
    record('restored fullscreen token (90px)', Number.parseFloat(restoredToken) === UNSAFE_TOP_PX, restoredToken);

    // 7) listeners registered once, and the four events are wired
    const listenerCounts = await page.evaluate(() => ({
      safeAreaChanged: window.Telegram.WebApp.__listenerCount('safeAreaChanged'),
      contentSafeAreaChanged: window.Telegram.WebApp.__listenerCount('contentSafeAreaChanged'),
      fullscreenChanged: window.Telegram.WebApp.__listenerCount('fullscreenChanged'),
      viewportChanged: window.Telegram.WebApp.__listenerCount('viewportChanged'),
    }));
    record(
      'each safe-area event has one listener',
      Object.values(listenerCounts).every((count) => count === 1),
      listenerCounts,
    );

    // 8) overlay geometry, when the case opens one
    if (testCase.openLightbox) {
      const label = await openLightbox(page, testCase.openLightbox, options.lang);
      const overlayViolations = await findUnsafeTopElements(
        page,
        UNSAFE_TOP_PX,
        '[role="dialog"][aria-modal="true"]',
      );
      record(`${label}: no control/text above y=${UNSAFE_TOP_PX}`, overlayViolations.length === 0, overlayViolations.slice(0, 8));
      const closeInside = await page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'));
        const last = dialogs.at(-1);
        if (!last) return { ok: false, reason: 'no dialog' };
        const controls = Array.from(last.querySelectorAll('button')).map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            label: button.getAttribute('aria-label') ?? button.textContent?.trim().slice(0, 24) ?? '',
            top: Math.round(rect.top),
            height: Math.round(rect.height),
          };
        });
        const close = controls.find((entry) => entry.label && entry.top < 200);
        return { ok: controls.every((entry) => entry.top >= 90), controls: controls.slice(0, 6), close };
      });
      record(`${label}: close control below the band`, closeInside.ok, closeInside);
      await page.screenshot({ path: path.join(outDir, `${testCase.id}.png`), fullPage: false });
    }
  } catch (error) {
    result.pass = false;
    result.checks.push({ name: 'case execution', ok: false, detail: String(error?.message ?? error) });
  } finally {
    await context.close();
    await browser.close();
  }

  return result;
}

/** Resolve Playwright the same way the visual audit does (repo, npx cache, nvm). */
async function resolvePlaywright() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(os.homedir(), '.cache', 'ms-playwright');
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) {
    const resolved = process.env.PLAYWRIGHT_MODULE;
    candidates.push(fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() ? path.join(resolved, 'index.mjs') : resolved);
  }
  for (const root of [
    path.join(process.cwd(), 'node_modules', 'playwright', 'index.mjs'),
    path.join(HERE, '..', 'node_modules', 'playwright', 'index.mjs'),
    '/tmp/pw/node_modules/playwright/index.mjs',
  ]) {
    if (fs.existsSync(root)) candidates.push(root);
  }
  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npxRoot)) {
    for (const entry of fs.readdirSync(npxRoot, { withFileTypes: true })) {
      const file = path.join(npxRoot, entry.name, 'node_modules', 'playwright', 'index.mjs');
      if (entry.isDirectory() && fs.existsSync(file)) candidates.push(file);
    }
  }
  for (const file of candidates) {
    try {
      const module = await import(pathToFileURL(file).href);
      const chromium = module.chromium ?? module.default?.chromium;
      if (chromium) {
        process.stdout.write(`Playwright: ${file}\n`);
        return chromium;
      }
    } catch {
      /* try the next candidate */
    }
  }
  try {
    const module = await import('playwright');
    if (module.chromium) return module.chromium;
  } catch {
    /* fall through to the error below */
  }
  throw new Error(
    'Playwright not found. Install it once with `npm --prefix /tmp/pw install --no-save playwright@latest` (same as CI) or set PLAYWRIGHT_MODULE.',
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(process.cwd(), options.outDir);
  await mkdir(outDir, { recursive: true });

  const chromium = await resolvePlaywright();

  const results = [];
  for (const testCase of CASES) {
    process.stdout.write(`▶ [${options.mode}] ${testCase.id} (${testCase.route})\n`);
    const result = await runCase({ chromium, options, outDir, testCase });
    results.push(result);
    for (const check of result.checks) {
      process.stdout.write(
        `   ${check.ok ? 'PASS' : 'FAIL'} ${check.name}${check.ok ? '' : ` → ${JSON.stringify(check.detail)}`}\n`,
      );
    }
  }

  await writeFile(
    path.join(outDir, `layout-snapshot-${options.mode}-${options.lang}-${options.theme}.json`),
    `${JSON.stringify(results.map(({ id, mode, pass, snapshot }) => ({ id, mode, pass, snapshot })), null, 2)}\n`,
  );

  const failed = results.filter((result) => !result.pass);
  process.stdout.write(
    `\nfullscreen safe-area probe — ${results.length - failed.length}/${results.length} cases pass` +
      (failed.length ? ` (failed: ${failed.map((entry) => entry.id).join(', ')})\n` : '\n'),
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});