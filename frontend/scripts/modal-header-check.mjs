#!/usr/bin/env node
/**
 * W8-10a — modal header geometry guard.
 *
 * Measures the vertical centre of the ModalDialog title and its close (×) control
 * on a *rendered* popup and fails the run when their centre lines differ by 2 px
 * or more. jsdom has no layout, so this check needs a real browser against a
 * production build (the same setup `ui-visual-audit.mjs` uses):
 *
 *   pnpm --dir frontend build
 *   (pnpm --dir frontend preview --host 127.0.0.1 --port 4173 --strictPort &)
 *   node frontend/scripts/modal-header-check.mjs --base-url http://127.0.0.1:4173 \
 *     --route /merchant --fixtures frontend/scripts/audit-fixtures/merchant-dashboard-receipt.json
 *
 * The fixture machinery is the audit harness's: `--fixtures` supplies the
 * /api/** stubs and the interact steps that bring the popup on screen, so this
 * script never talks to a live backend and never photographs a redirect.
 * Exit 0 = |ΔcenterY| < 2 px in the requested language modes; exit 1 otherwise.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/**
 * Playwright is not a `frontend/package.json` dependency: the visual-audit harness
 * resolves it from a local install, a global npx cache or nvm, and this guard walks
 * the same list so it also runs on a clean `pnpm install`. Each candidate is tried
 * in order; the first module that exports `chromium` wins.
 */
async function resolveChromium() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(os.homedir(), '.cache', 'ms-playwright');
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) {
    const entry = process.env.PLAYWRIGHT_MODULE;
    candidates.push(
      fs.existsSync(entry) && fs.statSync(entry).isDirectory() ? path.join(entry, 'index.mjs') : entry,
    );
  }
  candidates.push('playwright', path.join(import.meta.dirname, '..', 'node_modules', 'playwright', 'index.mjs'));
  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npxRoot)) {
    for (const entry of fs.readdirSync(npxRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(path.join(npxRoot, entry.name, 'node_modules', 'playwright', 'index.mjs'));
      }
    }
  }
  const nvmRoot = '/usr/local/nvm/versions/node';
  if (fs.existsSync(nvmRoot)) {
    for (const entry of fs.readdirSync(nvmRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(path.join(nvmRoot, entry.name, 'lib', 'node_modules', 'playwright', 'index.mjs'));
      }
    }
  }

  const errors = [];
  for (const candidate of candidates) {
    const specifier = candidate.startsWith('/') ? pathToFileURL(candidate).href : candidate;
    try {
      const module = await import(specifier);
      const chromium = module.chromium ?? module.default?.chromium;
      if (chromium) {
        process.stdout.write(`Playwright: ${candidate}\n`);
        return chromium;
      }
      errors.push(`${candidate}: no chromium export`);
    } catch (error) {
      errors.push(`${candidate}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  }
  console.error(
    ['modal-header-check: no Playwright module found. Probed, in order:', ...errors.map((e) => `  - ${e}`)].join('\n'),
  );
  process.exit(2);
}

function usageError(message) {
  console.error(`modal-header-check: ${message}`);
  console.error(
    'Usage: node scripts/modal-header-check.mjs --base-url <origin> --route <path> --fixtures <json> [--lang fa|en] [--max-delta <px>]',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || typeof argv[i + 1] !== 'string') {
      usageError(`unexpected argument "${argv[i] ?? ''}"`);
    }
    args[argv[i].slice(2)] = argv[i + 1];
  }
  if (!args['base-url'] || !args.route) {
    usageError('--base-url and --route are required');
  }
  if (args['base-url'].endsWith('/')) {
    args['base-url'] = args['base-url'].slice(0, -1);
  }
  if (!args.lang) {
    args.lang = 'fa';
  }
  if (!args['max-delta']) {
    args['max-delta'] = '2';
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const fixture = args.fixtures
  ? JSON.parse(await readFile(args.fixtures, 'utf8'))
  : null;

if (fixture?.interact !== undefined && !Array.isArray(fixture.interact)) {
  usageError('fixture `interact` must be an array');
}

const chromium = await resolveChromium();

const lang = args.lang;
const maxDelta = Number(args['max-delta']);
if (!Number.isFinite(maxDelta) || maxDelta <= 0) {
  usageError('--max-delta must be a positive number');
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  // The fixture's seeded session is what AuthProvider reads before bootstrap, so this
  // never needs a live /auth/telegram round-trip (`session` is null for a logged-out
  // fixture). The official telegram-web-app.js is served empty so it cannot overwrite
  // the mock below; the popup only needs the WebView surface the overlay arbiter reads.
  await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  );
  await context.addInitScript(
    ({ language, session }) => {
      try {
        window.sessionStorage.setItem('telegram-crm:lang', language);
        window.localStorage.setItem('telegram-crm:theme', 'light');
        window.localStorage.setItem('telegram-crm:theme-manual', '1');
        if (session) {
          window.sessionStorage.setItem('telegram-crm:session', JSON.stringify(session));
        }
      } catch {
        // storage disabled — the run will fail loudly on the missing dialog.
      }
      window.Telegram = {
        WebApp: {
          // The raw initData string is the definitive inside-Telegram signal
          // (`readRawInitData()`), so a non-empty unsigned mock is required for the
          // app to leave its "open in Telegram" gate. Its content is never parsed.
          initData:
            'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A1%7D&auth_date=1733000000&hash=mock',
          initDataUnsafe: { user: { id: 1, language_code: 'fa' } },
          colorScheme: 'light',
          themeParams: {},
          ready() {},
          expand() {},
          onEvent() {},
          offEvent() {},
          isVersionAtLeast: () => false,
          setHeaderColor() {},
          setBackgroundColor() {},
          disableVerticalSwipes() {},
        },
      };
    },
    { language: lang, session: fixture?.session ?? null },
  );

  // Same /api/** stubbing contract as the visual audit harness: an unmatched API
  // request is a hard failure, so this can never silently pass on an error page.
  await context.route('**/api/**', async (route) => {
    const request = route.request();
    // Same contract as the visual audit harness: exact pathname plus a query-subset
    // match, because one path legitimately carries several payloads (the orders list is
    // stubbed per `page`/`pageSize`/`status`) and taking the first would hide the
    // pending-receipt card this check exists for.
    const url = new URL(request.url());
    const stub = (fixture?.api ?? []).find(
      (entry) =>
        entry.method === request.method() &&
        entry.path === url.pathname &&
        Object.entries(entry.query ?? {}).every(
          ([key, value]) => url.searchParams.get(key) === String(value),
        ),
    );
    if (!stub) {
      return route.fulfill({ status: 501, body: `no stub for ${request.method()} ${request.url()}` });
    }
    return route.fulfill({
      status: stub.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(stub.json),
    });
  });

  const page = await context.newPage();
  await page.goto(`${args['base-url']}${args.route}`, { waitUntil: 'networkidle' });

  for (const step of fixture?.interact ?? []) {
    const target =
      typeof step?.selector === 'string'
        ? page.locator(step.selector).first()
        : page.getByRole(step?.role ?? 'button', {
            name: step?.name?.[lang] ?? step?.name?.en ?? null,
          });
    await target.click();
    if (typeof step?.waitFor === 'string' && step.waitFor.length > 0) {
      await page.waitForSelector(step.waitFor, { state: 'visible', timeout: 15_000 });
    }
  }

  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  const title = dialog.getByTestId('dialog-title');
  const close = dialog.getByTestId('dialog-close');
  const [titleBox, closeBox] = await Promise.all([
    title.boundingBox(),
    close.boundingBox(),
  ]);
  if (!titleBox || !closeBox) {
    console.error(`modal-header-check[${lang}]: FAIL — dialog title or close control not rendered`);
    process.exit(1);
  }
  const titleCentre = titleBox.y + titleBox.height / 2;
  const closeCentre = closeBox.y + closeBox.height / 2;
  const delta = Math.abs(titleCentre - closeCentre);
  const pass = delta < maxDelta;
  console.log(
    `modal-header-check[${lang}] title centerY=${titleCentre.toFixed(1)} close centerY=${closeCentre.toFixed(1)} delta=${delta.toFixed(1)}px (max ${maxDelta}) — ${pass ? 'PASS' : 'FAIL'}`,
  );
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close();
}
