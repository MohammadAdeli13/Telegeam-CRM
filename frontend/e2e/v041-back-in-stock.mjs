import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

// v0.4.1 §4 / contract §D.8 — «خبرم کن موجود شد» end to end, in a real browser.
//
// The production report had two halves and this spec asserts both:
//   E1  a shopper taps the bell on a sold-out PDP and the button reports the queued wait;
//   E2  **a full page reload (and a brand-new browser context) still reads «در صف اطلاع‌رسانی»** — the
//       reported regression. The assertion is anchored twice: the DOM state after a document reload,
//       and the server's own `isSubscribed` on the product payload, so neither a client cache nor a
//       green UI on top of a lost subscription can pass it;
//   E3  the merchant raising stock 0 -> N delivers exactly one DM to the waiting chat id, the bell is
//       gone on the next visit, and a second raise sends nothing;
//   E5  the same journey as the shop owner in their own storefront («مشاهده ویترین» -> /s/{slug}), which
//       is a tenant-scoped switch-tenant token hitting the anonymous storefront routes.
//
// It talks to the real stack only: the API on the compose proxy and the `telegram-mock` send log. No
// `page.route()` fakes a backend response anywhere — the only intercepted request is the external
// telegram-web-app.js script, which is stubbed empty so the `addInitScript` Mini App mock owns the
// launch state (same convention as `full-stack.mjs`).

const API = '/api/v1';
const BACK_IN_STOCK_CTA = /خبرم کن موجود شد/;
const BACK_IN_STOCK_WAITING = /در صف/;
// The merchant's own low-stock / out-of-stock alerts carry the product name too, and for the owner case
// they hit the same chat id, so every DM assertion is anchored on the restock sentence as well.
const BACK_IN_STOCK_DM = 'دوباره موجود شد';

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v041-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

async function request(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    if ([502, 503, 504].includes(response.status) && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
      continue;
    }
    return { status: response.status, body: parsed };
  }
}

async function checked(baseUrl, pathname, options, expectedStatus) {
  const result = await request(baseUrl, pathname, options);
  assert.equal(
    result.status,
    expectedStatus,
    `${options?.method ?? 'GET'} ${pathname}: expected ${expectedStatus}, got ${result.status} ${JSON.stringify(result.body)?.slice(0, 400)}`,
  );
  return result.body;
}

async function waitFor(read, predicate, { label, timeoutMs = 60_000, intervalMs = 500 }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) {
      assert.fail(`${label}: timed out after ${timeoutMs}ms, last value ${JSON.stringify(value)?.slice(0, 600)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function observeQuietly(stillTrue, { windowMs, intervalMs = 500, label }) {
  const deadline = Date.now() + windowMs;
  do {
    assert.equal(await stillTrue(), true, label);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (Date.now() < deadline);
  assert.equal(await stillTrue(), true, label);
}

/** The mock's `sendMessage` log: one line per call, `<iso> <method> <uri> <json body>`. */
async function readSends(mockUrl) {
  const url = `${mockUrl.replace(/\/$/, '')}/_mock/sends`;
  const response = await fetch(url);
  if (response.status === 404) return [];
  assert.equal(response.status, 200, `GET ${url}: expected 200, got ${response.status}`);
  const text = await response.text();
  const sends = [];
  for (const line of text.split('\n')) {
    const start = line.indexOf('{');
    if (start < 0 || !line.includes('/sendMessage')) continue;
    try {
      sends.push({ line, body: JSON.parse(line.slice(start)) });
    } catch {
      // A truncated final line is possible only if the log is read mid-write; the caller polls.
    }
  }
  return sends;
}

async function openApp({ browser, baseUrl, initData, onPage }, pathname) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  );
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  const page = await context.newPage();
  onPage?.(page);
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'networkidle' });
  return { context, page };
}

/** The bell, with the state the customer actually sees. */
async function bellState(page) {
  const bell = page.getByTestId('pdp-back-in-stock').first();
  if ((await bell.count()) === 0) return { present: false };
  return {
    present: true,
    pressed: (await bell.getAttribute('aria-pressed')) === 'true',
    text: (await bell.innerText()).trim(),
  };
}

async function waitForWaitingState(page, label) {
  const bell = page.getByTestId('pdp-back-in-stock').first();
  await bell.waitFor({ state: 'visible', timeout: 45_000 });
  await page.getByText(BACK_IN_STOCK_WAITING).first().waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await bell.getAttribute('aria-pressed'), 'true', `${label}: the bell must report the queued wait`);
  return (await bell.innerText()).trim();
}

export async function runV041BackInStock({
  browser: providedBrowser,
  baseUrl = process.env.E2E_BASE_URL || 'http://localhost:8090',
  botToken = process.env.TELEGRAM_BOT_TOKEN,
  mockUrl = process.env.E2E_MOCK_URL || 'http://localhost:8091',
}) {
  assert.ok(botToken, 'v041 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  const browser = providedBrowser ?? (await chromium.launch({ headless: process.env.E2E_HEADED !== '1' }));
  const ownsBrowser = !providedBrowser;
  const mock = mockUrl.replace(/\/$/, '');
  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v041-${suffix}`;
  const merchantTelegramId = 830000000 + crypto.randomInt(9_000_000);
  const buyerTelegramId = merchantTelegramId + 10_000_000;
  const merchantInit = signedInitData({ id: merchantTelegramId, first_name: 'V041', last_name: 'Owner', language_code: 'fa' }, botToken);
  const buyerInit = signedInitData({ id: buyerTelegramId, first_name: 'V041', last_name: 'Buyer', language_code: 'fa' }, botToken);

  const log = (message) => console.log(`[E2E] v041 ${message}`);

  try {
    // ------------------------------------------------------------------ fixtures
    const merchantToken = (
      await checked(baseUrl, `${API}/auth/telegram`, { method: 'POST', body: { initData: merchantInit } }, 200)
    ).accessToken;
    const shop = await checked(
      baseUrl,
      `${API}/merchants`,
      { token: merchantToken, method: 'POST', body: { name: `V041 Shop ${suffix}`, slug, defaultLanguage: 'fa', currency: 'IRT' } },
      201,
    );
    const token = (
      await checked(baseUrl, `${API}/auth/switch-tenant`, { token: merchantToken, method: 'POST', body: { tenantId: shop.id } }, 200)
    ).accessToken;
    const category = await checked(
      baseUrl,
      `${API}/merchant/categories`,
      { token, method: 'POST', body: { name: 'دسته وی‌آر', nameEn: 'V041 category', slug: `v041-c-${suffix}`, isActive: true } },
      201,
    );
    const createProduct = async (name, nameEn) =>
      checked(
        baseUrl,
        `${API}/merchant/products`,
        { token, method: 'POST', body: { categoryId: category.id, name, nameEn, price: 250000, stock: 3, isActive: true } },
        201,
      );
    const buyerProduct = await createProduct(`پاوربانک وی‌آر ${suffix}`, 'V041 buyer product');
    const ownerProduct = await createProduct(`چراغ‌قوه وی‌آر ${suffix}`, 'V041 owner product');
    const buyerToken = (
      await checked(baseUrl, `${API}/auth/telegram`, { method: 'POST', body: { initData: buyerInit } }, 200)
    ).accessToken;
    log(`fixtures ready (shop ${slug}, products ${buyerProduct.id} / ${ownerProduct.id})`);

    const productIsSubscribed = async (productId, authToken) =>
      (await checked(baseUrl, `${API}/storefront/${slug}/products/${productId}`, { token: authToken }, 200)).isSubscribed;
    const adjust = async (productId, delta, reason) =>
      checked(
        baseUrl,
        `${API}/merchant/products/${productId}/stock-adjust`,
        { token, method: 'POST', body: { delta, reason } },
        200,
      );

    // ------------------------------------------------- E1/E2: buyer, reload, re-entry
    const emptied = await adjust(buyerProduct.id, -3, 'v041 e2e empty');
    assert.equal(emptied.stock, 0, `the product must be sold out before the bell is offered, got ${emptied.stock}`);
    assert.equal(await productIsSubscribed(buyerProduct.id, buyerToken), false, 'the shopper must start outside the queue');

    const first = await openApp({ browser, baseUrl, initData: buyerInit }, `/s/${slug}/products/${buyerProduct.id}`);
    let buyerPage = first.page;
    const firstContextPath = `/s/${slug}/products/${buyerProduct.id}`;
    try {
      const cta = buyerPage.getByRole('button', { name: BACK_IN_STOCK_CTA }).first();
      await cta.waitFor({ state: 'visible', timeout: 45_000 });
      const waitSaved = buyerPage.waitForResponse(
        (response) => new URL(response.url()).pathname.endsWith('/back-in-stock') && response.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await cta.click();
      const waitingText = await waitForWaitingState(buyerPage, 'E1');
      const waitResponse = await waitSaved;
      assert.equal(waitResponse.status(), 200, `recording the wait must succeed, got ${waitResponse.status()}`);
      log(`E1 PASS: the bell flipped to «${waitingText}» and POST …/back-in-stock answered 200.`);

      // E2a — a document reload, not a client navigation.
      await buyerPage.evaluate(() => {
        window.__v041Probe = 'before-reload';
      });
      await buyerPage.reload({ waitUntil: 'networkidle' });
      const navigationType = await buyerPage.evaluate(
        () => performance.getEntriesByType('navigation')[0]?.type ?? 'unknown',
      );
      assert.equal(navigationType, 'reload', `E2 must observe a real document reload, got navigation type ${navigationType}`);
      assert.equal(
        await buyerPage.evaluate(() => window.__v041Probe === undefined),
        true,
        'E2 must observe a fresh document, not a restored one',
      );
      const reloadedText = await waitForWaitingState(buyerPage, 'E2 (reload)');
      assert.equal(
        await productIsSubscribed(buyerProduct.id, buyerToken),
        true,
        'E2: the server payload must still answer isSubscribed=true after the reload',
      );
      log(`E2a PASS: after a full reload the PDP still reads «${reloadedText}» and the server agrees (isSubscribed=true).`);
    } finally {
      await first.context.close();
    }

    // E2b — leave the storefront entirely and come back in a brand-new context (no storage, no cache).
    // The request/response pair is recorded as well: §4.1 of the request asks point blank whether the PDP
    // product GET carries `Authorization`, because an anonymous read answers `isSubscribed: false` no
    // matter what the server has stored (probe A3c).
    const productReads = [];
    const second = await openApp(
      {
        browser,
        baseUrl,
        initData: buyerInit,
        onPage: (page) => {
          page.on('request', (request) => {
            if (request.url().includes(`/storefront/${slug}/products/${buyerProduct.id}`)) {
              productReads.push({ kind: 'request', authorized: Boolean(request.headers().authorization) });
            }
          });
          page.on('response', (response) => {
            if (response.url().includes(`/storefront/${slug}/products/${buyerProduct.id}`)) {
              productReads.push({ kind: 'response', status: response.status() });
            }
          });
        },
      },
      firstContextPath,
    );
    try {
      buyerPage = second.page;
      const reenteredText = await waitForWaitingState(buyerPage, 'E2 (re-entry)');
      const reads = productReads.filter((read) => read.kind === 'request');
      assert.ok(reads.length >= 1, 'E2b: the PDP must fetch the product from the API at all');
      assert.ok(
        reads.every((read) => read.authorized),
        `E2b: every PDP product GET must carry Authorization, saw ${JSON.stringify(productReads)}`,
      );
      const answered = productReads.filter((read) => read.kind === 'response');
      assert.ok(
        answered.length >= 1 && answered.every((read) => read.status === 200),
        `E2b: the PDP product GET must be answered 200, saw ${JSON.stringify(productReads)}`,
      );
      log(
        `E2b PASS: a brand-new context (no client state at all) still reads «${reenteredText}»; ` +
          `${reads.length} PDP product GET(s), all with Authorization, answered ${answered.map((r) => r.status).join(', ')}.`,
      );
    } finally {
      await second.context.close();
    }

    // ------------------------------------------------------ E3: restock, DM, exactly once
    const restocked = await adjust(buyerProduct.id, 3, 'v041 e2e restock');
    assert.equal(restocked.stock, 3, `the merchant must have raised the stock, got ${restocked.stock}`);

    const buyerDms = async () =>
      (await readSends(mock)).filter(
        (send) =>
          send.body?.text?.includes(buyerProduct.name) &&
          send.body?.text?.includes(BACK_IN_STOCK_DM) &&
          Number(send.body?.chat_id) === buyerTelegramId,
      );
    const delivered = await waitFor(buyerDms, (sends) => sends.length >= 1, {
      label: 'the mock must receive the back-in-stock DM for the waiting buyer',
      timeoutMs: 90_000,
      intervalMs: 1_000,
    });
    assert.equal(delivered.length, 1, `the restock must notify exactly once, got ${delivered.length}`);
    assert.match(delivered[0].body.text, /دوباره موجود شد/, 'the DM must be the back-in-stock message');

    // v0.6.2 §1 — the wire payload, not the intent: the DM must carry an inline `url` button that opens the
    // https://t.me Mini App deep link. Wrapping that link in `web_app.url` is what production (and now the
    // mock guard) rejects with «400 BUTTON_URL_INVALID», so a regression here fails before the assertion below.
    const button = delivered[0].body?.reply_markup?.inline_keyboard?.[0]?.[0];
    assert.ok(button, `the back-in-stock DM must carry an inline button, got ${JSON.stringify(delivered[0].body.reply_markup)}`);
    assert.equal(button.web_app, undefined, `a t.me deep link must never be a web_app button, got ${JSON.stringify(button)}`);
    assert.match(
      button.url ?? '',
      /^https:\/\/t\.me\/[^/]+\/[^?]+\?startapp=shop_/,
      `the button must open the https://t.me Mini App deep link, got ${JSON.stringify(button)}`,
    );
    log(`E3 PASS: one DM to chat ${buyerTelegramId} with a url button → ${button.url}`);

    // The next visit: in stock, so the bell is gone and the product is buyable again.
    const third = await openApp({ browser, baseUrl, initData: buyerInit }, firstContextPath);
    try {
      const page = third.page;
      await page.getByTestId('pdp-buy').first().waitFor({ state: 'visible', timeout: 45_000 }).catch(() => {});
      const state = await bellState(page);
      assert.equal(state.present, false, `the bell must be gone once the product is buyable again, saw ${JSON.stringify(state)}`);
      assert.equal(await productIsSubscribed(buyerProduct.id, buyerToken), false, 'the wait must be consumed, not left pending');
      log('E3b PASS: the bell is gone on the next visit and the server reports isSubscribed=false.');
    } finally {
      await third.context.close();
    }

    await adjust(buyerProduct.id, -3, 'v041 e2e empty again');
    await adjust(buyerProduct.id, 3, 'v041 e2e restock again');
    await observeQuietly(async () => (await buyerDms()).length === 1, {
      windowMs: 10_000,
      label: 'a consumed wait must never notify twice',
    });
    log('E3c PASS: a second raise sent no second DM within the 10 s observation window.');

    // ------------------------------------- E5: the owner inside their own storefront
    const ownerEmptied = await adjust(ownerProduct.id, -3, 'v041 e2e owner empty');
    assert.equal(ownerEmptied.stock, 0, 'the owner product must start sold out');
    const owner = await openApp({ browser, baseUrl, initData: merchantInit }, `/s/${slug}/products/${ownerProduct.id}`);
    try {
      const page = owner.page;
      assert.ok(
        new URL(page.url()).pathname === `/s/${slug}/products/${ownerProduct.id}`,
        `the owner must land on their own PDP, got ${page.url()}`,
      );
      const cta = page.getByRole('button', { name: BACK_IN_STOCK_CTA }).first();
      await cta.waitFor({ state: 'visible', timeout: 45_000 });
      const waitSaved = page.waitForResponse(
        (response) => new URL(response.url()).pathname.endsWith('/back-in-stock') && response.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await cta.click();
      await waitForWaitingState(page, 'E5 (owner)');
      assert.equal((await waitSaved).status(), 200, 'the owner must be able to join the queue on their own product');
      await page.reload({ waitUntil: 'networkidle' });
      const ownerReloaded = await waitForWaitingState(page, 'E5 (owner reload)');
      assert.equal(
        await productIsSubscribed(ownerProduct.id, token),
        true,
        'the owner session must read its own subscription back from the product payload',
      );
      log(`E5a PASS: the owner's bell survives a reload on their own storefront («${ownerReloaded}»).`);
    } finally {
      await owner.context.close();
    }

    const ownerRestock = await adjust(ownerProduct.id, 3, 'v041 e2e owner restock');
    assert.equal(ownerRestock.stock, 3, 'the owner product must be back in stock');
    const ownerDms = await waitFor(
      async () =>
        (await readSends(mock)).filter(
          (send) =>
            send.body?.text?.includes(ownerProduct.name) &&
            send.body?.text?.includes(BACK_IN_STOCK_DM) &&
            Number(send.body?.chat_id) === merchantTelegramId,
        ),
      (sends) => sends.length >= 1,
      { label: 'the owner must receive the DM in their own chat', timeoutMs: 90_000, intervalMs: 1_000 },
    );
    assert.equal(ownerDms.length, 1, `the owner must be notified exactly once, got ${ownerDms.length}`);
    log(`E5b PASS: one DM to the owner's chat ${merchantTelegramId}.`);

    log(`DONE: E1, E2a, E2b, E3, E3b, E3c and E5 passed on ${baseUrl}.`);
  } finally {
    if (ownsBrowser) await browser.close();
  }
}

// Standalone: `node frontend/e2e/v041-back-in-stock.mjs` (the orchestrator imports the function instead).
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  await runV041BackInStock({});
}
