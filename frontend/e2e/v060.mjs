import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { currentThemeMode, selectThemeMode, themeToggle, togglePressed } from './theme-picker.mjs';
import { resolveOtherProductsLeafId } from './taxonomy-leaf.mjs';

// v0.6.0 — the whole wave, end to end against the real stack.
//
// What this proves (docs/architecture/v0.6.0-contract.md §8):
//   §8.1  wishlist: an optimistic heart that survives a reload, the per-shop favourites page
//         (products + saved shops), and tenant isolation — a foreign/unknown product id is 404,
//         never 200, and no other shop's rows leak into this buyer's lists.
//   §8.4  the accessibility palette (the v0.6.0 colour-blind switch, promoted by ADR-0020 D2 to
//         the third theme mode `contrast`) reaches <html data-theme="contrast">, changes the
//         primary token, survives a reload, and is fully removed on a return to light.
//   §8.2  digital delivery: a code pool raises stock when sync is on, each paid order claims
//         exactly one distinct code, an empty pool leaves the order undelivered and the merchant
//         retry completes it once a code is added.
//   §8.1  back-in-stock: a wait is recorded on the PDP, consumed when stock returns, and the
//         Bot API mock receives the promised message with the product deep link.
//   §8.3  opt-out: the `co:{tenantId}` callback_query webhook flips marketingOptOut, the preview
//         loses exactly one eligible recipient, and the campaign sends to the eligible id only.
//
// Environment invariants this spec depends on (all satisfied by infrastructure/docker-compose.yml
// with the `e2e` profile):
//   * Telegram__ApiBaseUrl points at the telegram-mock service, so every bot call is deterministic;
//   * the mock publishes `/_mock/sends` on MOCK_HTTP_PORT (default 8091) — a one-line-per-call log
//     of every `sendMessage` body. That log is the only honest way to prove *what the bot sent*;
//   * the outbox worker and the campaign dispatch worker are ON, so nothing stays `queued`.
//
// Every fixture here is created in-spec with a unique suffix: nothing is read from another module
// and nothing another module owns is touched.

// Every Persian literal below is deliberately a fragment that does NOT span a ZWNJ
// (U+200C): the copy keeps Persian half-spaces, and an off-by-one invisible character in a
// query would fail the spec while the app is perfectly correct.
const API = '/api/v1';
const HEART_ADD = /افزودن به/;
const HEART_REMOVE = /حذف از/;
const MENU_OPEN = /باز کردن منو/;
const TAB_PRODUCTS = /محصولات این فروشگاه/;
const TAB_SHOPS = /محبوب من/;
const PALETTE_SWITCH = /تم مناسب کوررنگی/; // the pre-ADR-0020 switch; kept only for the drift guard below
const DIGITAL_TYPE_CODE = /استخر کد/;
const DIGITAL_SYNC = /تعداد کدها/;
const DIGITAL_SAVE = /ذخیره تحویل خودکار/;
const CODES_LABEL = /هر خط یک کد/;
const CODES_IMPORT = /افزودن کدها/;
const ORDER_RETRY = /تکمیل\/ارسال مجدد تحویل/;
const RETRY_DELIVERED = /تحویل شد/;
const RETRY_OUT_OF_STOCK = /هنوز ناموجود/;
const BACK_IN_STOCK_CTA = /خبرم کن موجود شد/;
const BACK_IN_STOCK_WAITING = /در صف/;
const BACK_IN_STOCK_CANCEL = /لغو/;
const PRODUCT_EDIT = /ویرایش محصول/;

const SCREENSHOT_PATH = '/tmp/v060-a11y-colorblind.png';

function step(index, message) {
  console.log(`[E2E] v060 ${index} — ${message}`);
}

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v060-${crypto.randomUUID()}`],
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

/**
 * One HTTP round-trip, with the burst retry the nginx `api_limit` zone needs: a 502/503/504 here
 * means "come back in a moment", never "the feature is broken".
 */
async function request(baseUrl, pathname, { token, method = 'GET', body, headers = {}, form } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(form ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(form ? { body: form } : body === undefined ? {} : { body: JSON.stringify(body) }),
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
    return { status: response.status, body: parsed, headers: response.headers };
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

/**
 * Bounded absence check for the "exactly once" half of a promise: polls `stillTrue` for a short window and
 * fails on the first false. There is no server-side signal for "and then nothing happened", so the window is
 * the observation itself — keep it short and state it in the report.
 */
async function observeQuietly(stillTrue, { windowMs, intervalMs = 500, label }) {
  const deadline = Date.now() + windowMs;
  do {
    assert.equal(await stillTrue(), true, label);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (Date.now() < deadline);
  assert.equal(await stillTrue(), true, label);
}

/**
 * The mock's `sendMessage` log: one line per call, `<iso> <method> <uri> <json body>`.
 * Lines whose body is not JSON (there should be none) are skipped rather than parsed loosely.
 */
async function readSends(mockUrl) {
  const url = `${mockUrl.replace(/\/$/, '')}/_mock/sends`;
  const response = await fetch(url);
  if (response.status === 404) {
    return [];
  }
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

function chatIdsIn(sends, marker) {
  return sends
    .filter((send) => send.body?.text?.includes(marker))
    .map((send) => Number(send.body.chat_id))
    .sort((a, b) => a - b);
}

async function openApp({ browser, baseUrl, initData, stubTelegramBootstrap, attachErrorListeners }, pathname) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await stubTelegramBootstrap(context);
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  const page = await context.newPage();
  attachErrorListeners(page);
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'networkidle' });
  return { context, page };
}

function receiptForm() {
  // A 1x1 PNG — the receipt validator only cares about a real image content-type.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'receipt.png');
  return form;
}

export async function runV060({
  browser,
  baseUrl,
  botToken,
  stubTelegramBootstrap,
  attachErrorListeners,
  sameOriginConsoleErrors,
  mockUrl,
  webhookSecret,
}) {
  assert.ok(botToken, 'v060 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  void sameOriginConsoleErrors;
  const mock = (mockUrl ?? process.env.E2E_MOCK_URL ?? 'http://localhost:8091').replace(/\/$/, '');
  const secret = webhookSecret ?? process.env.TELEGRAM_WEBHOOK_SECRET;
  assert.ok(secret, 'v060 needs TELEGRAM_WEBHOOK_SECRET to post a callback_query update');

  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v060-${suffix}`;
  const merchantTelegramId = 860000000 + crypto.randomInt(9_000_000);
  const buyerTelegramId = merchantTelegramId + 10_000_000;
  const secondBuyerTelegramId = merchantTelegramId + 20_000_000;
  const merchantInit = signedInitData(
    { id: merchantTelegramId, first_name: 'V060', last_name: 'Merchant', language_code: 'fa' },
    botToken,
  );
  const buyerInit = signedInitData(
    { id: buyerTelegramId, first_name: 'V060', last_name: 'Buyer', language_code: 'fa' },
    botToken,
  );
  const secondBuyerInit = signedInitData(
    { id: secondBuyerTelegramId, first_name: 'V060', last_name: 'Second', language_code: 'fa' },
    botToken,
  );

  // -------------------------------------------------------------------------------------------
  // Fixtures: a shop that accepts card-to-card money, a category, and a shipping method.
  // -------------------------------------------------------------------------------------------
  let token = await checked(baseUrl, `${API}/auth/telegram`, { method: 'POST', body: { initData: merchantInit } }, 200).then(
    (body) => body.accessToken,
  );
  const shop = await checked(
    baseUrl,
    `${API}/merchants`,
    { token, method: 'POST', body: { name: `V060 Shop ${suffix}`, slug, defaultLanguage: 'fa', currency: 'IRT' } },
    201,
  );
  token = await checked(baseUrl, `${API}/auth/switch-tenant`, { token, method: 'POST', body: { tenantId: shop.id } }, 200).then(
    (body) => body.accessToken,
  );
  // §8.2 only delivers after verification, which only card-to-card produces.
  await checked(
    baseUrl,
    `${API}/merchant/shop`,
    {
      token,
      method: 'PATCH',
      body: {
        enableCardToCard: true,
        cardNumber: '6037991100001234',
        cardHolderName: 'V060 Holder',
        bankName: 'V060 Bank',
        lowStockThreshold: 2,
      },
    },
    200,
  );
  await checked(
    baseUrl,
    `${API}/merchant/shipping-methods`,
    { token, method: 'POST', body: { name: 'پیک و۰٫۶', price: 0, isPayAtDestination: false } },
    201,
  );

  const buyerToken = await checked(baseUrl, `${API}/auth/telegram`, { method: 'POST', body: { initData: buyerInit } }, 200).then(
    (body) => body.accessToken,
  );
  const secondBuyerToken = await checked(
    baseUrl,
    `${API}/auth/telegram`,
    { method: 'POST', body: { initData: secondBuyerInit } },
    200,
  ).then((body) => body.accessToken);
  const address = await checked(
    baseUrl,
    `${API}/storefront/${slug}/addresses`,
    {
      token: buyerToken,
      method: 'POST',
      body: {
        title: 'خانه',
        recipientName: 'گیرنده و۰٫۶',
        phone: '+989123456789',
        province: 'تهران',
        city: 'تهران',
        addressLine: 'خیابان و۰٫۶ ۶',
        postalCode: '1111111111',
        isDefault: true,
      },
    },
    201,
  );

  // Two products: one for the wishlist / back-in-stock scenario, one for digital delivery.
  // v0.11.0 PR-3: products require globalCategoryId (422 global_category_required).
  const otherLeafId = await resolveOtherProductsLeafId(baseUrl, token);
  const wishlistProductName = `قهوه و۰٫۶ ${suffix}`;
  const wishlistProduct = await checked(
    baseUrl,
    `${API}/merchant/products`,
    {
      token,
      method: 'POST',
      body: { globalCategoryId: otherLeafId, name: wishlistProductName, nameEn: 'V060 wishlist', price: 250000, stock: 5, isActive: true },
    },
    201,
  );
  const digitalProductName = `کالای دیجیتال و۰٫۶ ${suffix}`;
  const digitalProduct = await checked(
    baseUrl,
    `${API}/merchant/products`,
    {
      token,
      method: 'POST',
      body: { globalCategoryId: otherLeafId, name: digitalProductName, nameEn: 'V060 digital', price: 400000, stock: 0, isActive: true },
    },
    201,
  );

  const orderBase = (productId) => ({
    items: [{ productId, quantity: 1 }],
    addressId: address.id,
    paymentMethod: 'CardToCard',
    phone: '09123456789',
  });
  const placeOrder = (productId) =>
    checked(
      baseUrl,
      `${API}/storefront/${slug}/orders`,
      {
        token: buyerToken,
        method: 'POST',
        headers: { 'Idempotency-Key': `v060-order-${crypto.randomUUID()}` },
        body: orderBase(productId),
      },
      201,
    );
  const payAndVerify = async (orderId) => {
    await checked(baseUrl, `${API}/storefront/${slug}/orders/${orderId}/receipt`, { token: buyerToken, method: 'POST', form: receiptForm() }, 200);
    await checked(baseUrl, `${API}/merchant/orders/${orderId}/payment-decision`, { token, method: 'POST', body: { approve: true } }, 200);
  };
  const buyerOrder = (orderId) =>
    checked(baseUrl, `${API}/storefront/${slug}/orders/${orderId}`, { token: buyerToken }, 200);
  const deliveredValues = (order) =>
    (order.digitalDeliveries ?? [])
      .filter((delivery) => delivery.status === 'Delivered')
      .flatMap((delivery) => delivery.items.map((item) => item.value));

  // =============================================================================================
  // 1. Wishlist: the heart, the favourites page, and the tenant boundary.
  // =============================================================================================
  step(1, 'wishlist: an optimistic heart survives a reload, the favourites page lists the product and the shop, and a foreign id is 404');
  const buyer = await openApp({ browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners }, `/s/${slug}/products/${wishlistProduct.id}`);
  let shopWasSaved = false;
  try {
    const { page } = buyer;
    const addHeart = page.getByRole('button', { name: HEART_ADD }).first();
    await addHeart.waitFor({ state: 'visible', timeout: 45_000 });
    assert.equal(await addHeart.getAttribute('aria-pressed'), 'false', 'the heart starts unpressed');

    // The optimistic flip is client state: capture the POST before clicking, so the reload below
    // cannot abort the request and make the spec "prove" a persistence bug that does not exist.
    const favoriteSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.includes('/favorites/products/') && response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await addHeart.click();
    const removeHeart = page.getByRole('button', { name: HEART_REMOVE }).first();
    await removeHeart.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await removeHeart.getAttribute('aria-pressed'), 'true', 'the heart must flip immediately, not after a reload');
    const favoriteResponse = await favoriteSaved;
    assert.equal(favoriteResponse.status(), 200, `saving the favourite must succeed, got ${favoriteResponse.status()}`);

    await page.reload({ waitUntil: 'networkidle' });
    const heartAfterReload = page.getByRole('button', { name: HEART_REMOVE }).first();
    try {
      await heartAfterReload.waitFor({ state: 'visible', timeout: 45_000 });
    } catch (error) {
      const persisted = await request(baseUrl, `${API}/storefront/${slug}/favorites/products`, { token: buyerToken });
      const bodyText = (await page.locator('body').innerText()).slice(0, 300);
      assert.fail(
        `the heart is not pressable after a reload. API ${persisted.status} ${JSON.stringify(persisted.body)?.slice(0, 300)}; page: ${bodyText}`,
      );
    }
    assert.equal(await heartAfterReload.getAttribute('aria-pressed'), 'true', 'the saved heart must survive a reload');

    // Save the shop from the storefront menu — the second half of the favourites page.
    await page.getByRole('button', { name: MENU_OPEN }).click();
    const menu = page.getByRole('dialog');
    await menu.waitFor({ state: 'visible', timeout: 15_000 });
    // The save control is the only pressed-state button in the sheet (the palette is a switch),
    // and its accessible name changes from "save" to "remove" once it succeeds — anchoring on
    // aria-pressed keeps the assertion independent of that copy.
    const saveShop = menu.locator('button[aria-pressed]');
    assert.equal(await saveShop.count(), 1, 'the menu must expose exactly one pressed-state control for the shop save');
    assert.equal(await saveShop.getAttribute('aria-pressed'), 'false', 'the shop starts unsaved');
    const shopSaved = page.waitForResponse(
      (response) => new URL(response.url()).pathname.endsWith('/favorite') && response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await saveShop.click();
    const shopResponse = await shopSaved;
    assert.equal(shopResponse.status(), 200, `saving the shop must succeed, got ${shopResponse.status()}`);
    await waitFor(
      () => menu.locator('button[aria-pressed]').getAttribute('aria-pressed'),
      (value) => value === 'true',
      { label: 'shop save must flip aria-pressed' },
    );
    shopWasSaved = true;
    await page.keyboard.press('Escape');

    await page.goto(`${baseUrl}/s/${slug}/favorites`, { waitUntil: 'networkidle' });
    await page.getByRole('radio', { name: TAB_PRODUCTS }).waitFor({ state: 'visible', timeout: 45_000 });
    await page.getByText(wishlistProductName).first().waitFor({ state: 'visible', timeout: 15_000 });

    await page.getByRole('radio', { name: TAB_SHOPS }).click();
    await page.getByText(`V060 Shop ${suffix}`).first().waitFor({ state: 'visible', timeout: 15_000 });
    console.log('[E2E] v060 1a PASS: heart flips optimistically, survives reload, product and shop both land on the favourites page.');
  } finally {
    await buyer.context.close();
  }

  const favourites = await checked(baseUrl, `${API}/storefront/${slug}/favorites/products`, { token: buyerToken }, 200);
  assert.equal(
    favourites.productIds.includes(wishlistProduct.id),
    true,
    `the saved product must be in productIds, got ${JSON.stringify(favourites.productIds)}`,
  );
  const summary = await checked(baseUrl, `${API}/storefront/${slug}/favorites/summary`, { token: buyerToken }, 200);
  assert.equal(summary.isFavoriteShop, shopWasSaved, 'the summary must agree with the shop save the UI performed');
  assert.equal(summary.favoriteProductCount >= 1, true, 'the summary counts the saved product');

  const foreignId = crypto.randomUUID();
  const foreignSave = await request(baseUrl, `${API}/storefront/${slug}/favorites/products/${foreignId}`, {
    token: buyerToken,
    method: 'POST',
  });
  assert.equal(foreignSave.status, 404, `a foreign product id must be 404, never ${foreignSave.status}`);
  const foreignRemove = await request(baseUrl, `${API}/storefront/${slug}/favorites/products/${foreignId}`, {
    token: buyerToken,
    method: 'DELETE',
  });
  assert.equal(foreignRemove.status, 404, `removing a foreign product id must be 404, never ${foreignRemove.status}`);

  // Isolation across shops: this buyer is brand new, so the cross-shop list can only contain
  // shops saved in this spec — exactly the one seeded above.
  const savedShops = await checked(baseUrl, `${API}/customer/favorite-shops`, { token: buyerToken }, 200);
  assert.deepEqual(
    savedShops.items.map((item) => item.slug),
    [slug],
    'the buyer favourites list must contain this shop only — no other tenant rows may leak',
  );
  console.log('[E2E] v060 1 PASS: foreign ids are 404 on save and remove, and no other shop row leaks into this buyer.');

  // =============================================================================================
  // 2. Theme control — ADR-0020 D2 made the boolean colour-blind switch a third theme mode behind
  //    a picker; v0.4.1 §B retired the third mode and the panel. Same intent (the palette applies,
  //    survives a reload, and is cleanly removable), new contract: one click on the header toggle
  //    flips light ⇄ dark, and nothing in the UI can reach a third state.
  // =============================================================================================
  step(2, 'theme: the header toggle flips light<->dark, changes --primary, survives a reload, and no third mode is reachable');
  const a11y = await openApp({ browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners }, `/s/${slug}`);
  try {
    const { page } = a11y;
    const primaryBefore = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
    assert.equal(
      await currentThemeMode(page),
      'light',
      'a fresh device must resolve to the client scheme (the stub reports light) with no explicit pick',
    );
    assert.equal(await page.evaluate(() => window.localStorage.getItem('theme_mode')), null, 'an automatic mount must not write theme storage');
    assert.equal(
      await page.getByRole('switch', { name: PALETTE_SWITCH }).count(),
      0,
      'ADR-0020 D2 removed the boolean colour-blind switch and v0.4.1 §B removed its replacement',
    );
    // The retired three-state control must be gone: a toggle, not a disclosure.
    assert.equal(await page.locator('[data-theme-picker-trigger]').count(), 0, 'the three-state picker trigger must not come back');
    assert.equal(await page.getByRole('radio', { name: /کنتراست|contrast/i }).count(), 0, 'no contrast option may be reachable');
    assert.equal(await togglePressed(page), false, 'light is in force, so the toggle is not pressed');

    await selectThemeMode(page, 'dark', 'fa');
    assert.equal(await currentThemeMode(page), 'dark');
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dark')),
      true,
      'the .dark projection must follow the explicit dark pick',
    );
    assert.equal(await togglePressed(page), true, 'aria-pressed must report "dark is in force"');
    assert.equal(await page.evaluate(() => window.localStorage.getItem('theme_mode')), 'dark', 'the one stored key must be theme_mode=dark');
    const primaryAfter = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
    assert.notEqual(primaryAfter, primaryBefore, `the dark palette must change --primary, both were "${primaryBefore}"`);
    assert.equal(await page.getByRole('radiogroup').count(), 0, 'the picker panel must not exist any more');
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });

    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await currentThemeMode(page), 'dark', 'an explicit pick must persist across a reload');
    assert.equal(await page.evaluate(() => window.localStorage.getItem('theme_mode')), 'dark', 'the one stored key must survive the reload');
    assert.equal(await togglePressed(page), true, 'the toggle must come back pressed in dark');

    await selectThemeMode(page, 'light', 'fa');
    assert.equal(await currentThemeMode(page), 'light');
    assert.equal(await togglePressed(page), false);
    const primaryRestored = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
    assert.equal(primaryRestored, primaryBefore, 'leaving dark must restore the light primary token');
    console.log('[E2E] v060 2 PASS: the two-state toggle applies, changes --primary, persists and reverses cleanly; no third mode is reachable.');
  } finally {
    await a11y.context.close();
  }

  // =============================================================================================
  // 3. Digital delivery: pool → stock sync → per-order claim → out-of-stock → merchant retry.
  // =============================================================================================
  step(3, 'digital delivery: CodePool raises stock, each verified order claims one distinct code, the empty pool blocks, and a retry completes');
  const codeOne = `V060-${suffix}-A1`;
  const codeTwo = `V060-${suffix}-B2`;
  const codeThree = `V060-${suffix}-C3`;

  const merchant = await openApp(
    { browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners },
    '/merchant/products?tab=catalog',
  );
  try {
    const { page } = merchant;
    const search = page.getByRole('searchbox').first();
    await search.waitFor({ state: 'visible', timeout: 45_000 });
    await search.fill(digitalProductName);
    const editButton = page.getByRole('button', { name: PRODUCT_EDIT }).first();
    await editButton.waitFor({ state: 'visible', timeout: 20_000 });
    await editButton.click();

    const section = page.getByTestId('digital-delivery-section');
    await section.waitFor({ state: 'visible', timeout: 20_000 });
    await section.locator('button').first().click();

    const typeGroup = page.getByTestId('digital-type-group');
    await typeGroup.waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByRole('radio', { name: DIGITAL_TYPE_CODE }).first().click();

    const syncSwitch = page.getByRole('switch', { name: DIGITAL_SYNC });
    await syncSwitch.waitFor({ state: 'visible', timeout: 15_000 });
    if ((await syncSwitch.getAttribute('aria-checked')) !== 'true') {
      await syncSwitch.click();
    }
    await page.getByRole('button', { name: DIGITAL_SAVE }).click();

    const codeDraft = page.getByLabel(CODES_LABEL);
    await codeDraft.waitFor({ state: 'visible', timeout: 20_000 });
    await codeDraft.fill(`${codeOne}\n${codeTwo}`);
    await page.getByRole('button', { name: CODES_IMPORT }).click();
    await waitFor(
      async () => {
        const config = await request(baseUrl, `${API}/merchant/products/${digitalProduct.id}/digital-delivery`, { token });
        return config.body?.freeCodeCount ?? -1;
      },
      (value) => value === 2,
      { label: 'the free code counter must read 2 after importing two codes', intervalMs: 700 },
    );

    const config = await checked(baseUrl, `${API}/merchant/products/${digitalProduct.id}/digital-delivery`, { token }, 200);
    assert.equal(config.deliveryType, 'CodePool', 'the saved delivery type must be CodePool');
    assert.equal(config.syncStockWithCodePool, true, 'stock sync must be on for the stock assertion to mean anything');
    const stockedProduct = await checked(baseUrl, `${API}/merchant/products/${digitalProduct.id}`, { token }, 200);
    assert.equal(stockedProduct.stock, 2, `importing two codes must raise stock from 0 to 2, got ${stockedProduct.stock}`);
    console.log('[E2E] v060 3a PASS: CodePool saved, two codes imported, free counter 2, stock 0 → 2.');
  } finally {
    await merchant.context.close();
  }

  const orderOne = await placeOrder(digitalProduct.id);
  await payAndVerify(orderOne.id);
  const firstValues = await waitFor(
    async () => deliveredValues(await buyerOrder(orderOne.id)),
    (values) => values.length === 1,
    { label: 'order one must receive exactly one code' },
  );
  assert.deepEqual([codeOne, codeTwo].includes(firstValues[0]), true, 'the delivered value must be one of the planted codes');

  const orderTwo = await placeOrder(digitalProduct.id);
  await payAndVerify(orderTwo.id);
  const secondValues = await waitFor(
    async () => deliveredValues(await buyerOrder(orderTwo.id)),
    (values) => values.length === 1,
    { label: 'order two must receive exactly one code' },
  );
  assert.notEqual(secondValues[0], firstValues[0], 'two orders must never receive the same code');
  assert.equal(
    [codeOne, codeTwo].sort().join(','),
    [firstValues[0], secondValues[0]].sort().join(','),
    'the two orders must consume the whole planted pool',
  );
  console.log(`[E2E] v060 3b PASS: each order claimed one distinct code (…${firstValues[0].slice(-4)}, …${secondValues[0].slice(-4)}).`);

  // The shelf is empty and the pool is empty. v0.9.0-contract §1.5: while SyncStockWithCodePool is on, the
  // code pool owns the stock number, so a manual adjustment must be refused with 422 stock_managed_by_code_pool.
  const blockedRestock = await checked(
    baseUrl,
    `${API}/merchant/products/${digitalProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: 1, reason: 'v060 e2e restock' } },
    422,
  );
  assert.equal(
    blockedRestock.code,
    'stock_managed_by_code_pool',
    `a manual adjust on a code-pool-synced product must be refused with stock_managed_by_code_pool, got ${JSON.stringify(blockedRestock)?.slice(0, 300)}`,
  );

  // Turn stock sync off, so one manual unit can land on the shelf without touching the (still empty) pool.
  const unsynced = await checked(
    baseUrl,
    `${API}/merchant/products/${digitalProduct.id}/digital-delivery`,
    {
      token,
      method: 'PUT',
      body: {
        enabled: true,
        deliveryType: 'CodePool',
        staticContentText: null,
        deliveryNote: null,
        syncStockWithCodePool: false,
      },
    },
    200,
  );
  assert.equal(
    unsynced.syncStockWithCodePool,
    false,
    `the saved config must report syncStockWithCodePool: false, got ${JSON.stringify(unsynced)?.slice(0, 300)}`,
  );

  const restock = await checked(
    baseUrl,
    `${API}/merchant/products/${digitalProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: 1, reason: 'v060 e2e restock' } },
    200,
  );
  assert.equal(restock.stock, 1, `the shelf must hold one unit again, got ${restock.stock}`);

  const orderThree = await placeOrder(digitalProduct.id);
  await payAndVerify(orderThree.id);
  const thirdOrder = await buyerOrder(orderThree.id);
  await waitFor(
    async () => deliveredValues(await buyerOrder(orderThree.id)).length,
    (count) => count === 0,
    { label: 'an empty pool must leave order three undelivered', intervalMs: 700 },
  );
  assert.equal(thirdOrder.paymentStatus, 'Verified', 'order three is paid, it simply has nothing to deliver');

  const buyerOrderPage = await openApp(
    { browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners },
    `/s/${slug}/orders/${orderThree.id}`,
  );
  try {
    const { page } = buyerOrderPage;
    // The order fetch is what renders the card, and openApp already waited for networkidle:
    // a zero count here is a real "nothing was delivered", not a race.
    assert.equal(
      await page.getByTestId('buyer-digital-card').count(),
      0,
      'the buyer must not see a delivered card while the pool is empty',
    );
  } finally {
    await buyerOrderPage.context.close();
  }

  const merchantOrder = await openApp(
    { browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners },
    `/merchant/orders?orderId=${orderThree.id}`,
  );
  try {
    const { page } = merchantOrder;
    const card = page.getByTestId('order-digital-card');
    await card.waitFor({ state: 'visible', timeout: 45_000 });
    await card.getByRole('button', { name: ORDER_RETRY }).click();
    await card.getByText(RETRY_OUT_OF_STOCK).first().waitFor({ state: 'visible', timeout: 20_000 });
    assert.equal(
      RETRY_OUT_OF_STOCK.test(await card.innerText()),
      true,
      'the merchant card must report the out-of-stock retry for the paid order',
    );

    // The merchant drops the missing code into the pool and retries with the same button.
    await checked(
      baseUrl,
      `${API}/merchant/products/${digitalProduct.id}/digital-codes`,
      { token, method: 'POST', body: { codes: [codeThree] } },
      200,
    );
    await page.reload({ waitUntil: 'networkidle' });
    const cardAfter = page.getByTestId('order-digital-card');
    await cardAfter.waitFor({ state: 'visible', timeout: 45_000 });
    await cardAfter.getByRole('button', { name: ORDER_RETRY }).click();
    await cardAfter.getByText(RETRY_DELIVERED).first().waitFor({ state: 'visible', timeout: 20_000 });
    console.log('[E2E] v060 3c PASS: out-of-stock retry reported, then completed once a code was added.');
  } finally {
    await merchantOrder.context.close();
  }

  const recovered = await waitFor(
    async () => deliveredValues(await buyerOrder(orderThree.id)),
    (values) => values.length === 1,
    { label: 'the retried order must deliver exactly one code' },
  );
  assert.deepEqual(recovered, [codeThree], 'the retried order must carry the third code');

  const recoveredPage = await openApp(
    { browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners },
    `/s/${slug}/orders/${orderThree.id}`,
  );
  try {
    const card = recoveredPage.page.getByTestId('buyer-digital-card');
    await card.waitFor({ state: 'visible', timeout: 45_000 });
    const codes = card.locator('code');
    assert.equal(await codes.count(), 1, 'the buyer order must show exactly one delivered code');
    assert.equal((await codes.first().innerText()).trim(), codeThree, 'the buyer must see the recovered code value');
  } finally {
    await recoveredPage.context.close();
  }

  // No planted code may leak into any page that is not the buyer's own delivery card.
  const catalogueLeak = await openApp(
    { browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners },
    `/s/${slug}`,
  );
  try {
    const text = await catalogueLeak.page.locator('body').innerText();
    for (const code of [codeOne, codeTwo, codeThree]) {
      assert.equal(text.includes(code), false, `the catalogue must never print a pool code (${code.slice(-4)})`);
    }
    await catalogueLeak.page.goto(`${baseUrl}/s/${slug}/products/${digitalProduct.id}`, { waitUntil: 'networkidle' });
    const pdpText = await catalogueLeak.page.locator('body').innerText();
    for (const code of [codeOne, codeTwo, codeThree]) {
      assert.equal(pdpText.includes(code), false, `the product page must never print a pool code (${code.slice(-4)})`);
    }
  } finally {
    await catalogueLeak.context.close();
  }
  const merchantList = await openApp(
    { browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners },
    '/merchant/products',
  );
  try {
    const text = await merchantList.page.locator('body').innerText();
    for (const code of [codeOne, codeTwo, codeThree]) {
      assert.equal(text.includes(code), false, `the merchant product list must never print a pool code (${code.slice(-4)})`);
    }
  } finally {
    await merchantList.context.close();
  }
  console.log('[E2E] v060 3 PASS: pool, claim, out-of-stock, retry and no-leak all hold.');

  // ---------------------------------------------------------------------------------------------
  // 3d. «ارسال مجدد در تلگرام»: the DM is re-sent, then the quota of three per hour answers 429 with
  //     the retry window in the body (ADR-0020 D3). No real Telegram — the mock records every DM.
  // ---------------------------------------------------------------------------------------------
  step(3, 'digital resend: one 200 re-sends the same code through the mock, the fourth call is 429 digital_resend_rate_limited with retryAfterSeconds');
  const resendPath = `${API}/storefront/${slug}/orders/${orderOne.id}/digital-delivery/resend-telegram`;
  const sendsWithCode = async () => (await readSends(mock)).filter((send) => send.body?.text?.includes(firstValues[0]));
  const sentBeforeResend = (await sendsWithCode()).length;
  assert.ok(sentBeforeResend >= 1, `the delivery must already have produced one DM with the code, got ${sentBeforeResend}`);

  const firstResend = await checked(baseUrl, resendPath, { token: buyerToken, method: 'POST' }, 200);
  assert.equal(firstResend.sent, true, `a resend must report sent: true, got ${JSON.stringify(firstResend)}`);
  const afterFirstResend = await waitFor(
    async () => (await sendsWithCode()).length,
    (count) => count === sentBeforeResend + 1,
    { label: 'the resend must add exactly one DM with the same code', timeoutMs: 60_000, intervalMs: 500 },
  );
  assert.equal(afterFirstResend, sentBeforeResend + 1);
  const resentDm = (await sendsWithCode()).at(-1);
  assert.equal(Number(resentDm.body.chat_id), buyerTelegramId, 'the resend must go to the buyer, not the merchant');

  // Two more fit inside the three-per-hour quota; the fourth must be refused *and* must not send.
  await checked(baseUrl, resendPath, { token: buyerToken, method: 'POST' }, 200);
  await checked(baseUrl, resendPath, { token: buyerToken, method: 'POST' }, 200);
  const withinQuota = await waitFor(
    async () => (await sendsWithCode()).length,
    (count) => count === sentBeforeResend + 3,
    { label: 'three resends inside the quota must produce three DMs', timeoutMs: 60_000, intervalMs: 500 },
  );

  const denied = await request(baseUrl, resendPath, { token: buyerToken, method: 'POST' });
  assert.equal(denied.status, 429, `the fourth resend in the hour must be refused, got ${denied.status} ${JSON.stringify(denied.body)?.slice(0, 300)}`);
  assert.equal(denied.body?.code, 'digital_resend_rate_limited', 'the 429 must carry the ADR-0020 D3 code, not a generic error');
  assert.ok(
    Number.isInteger(denied.body?.retryAfterSeconds) && denied.body.retryAfterSeconds > 0 && denied.body.retryAfterSeconds <= 3_600,
    `the 429 must carry a retry window in seconds (1..3600), got ${JSON.stringify(denied.body?.retryAfterSeconds)}`,
  );
  // The quota check happens before any Bot API call, so a refused resend must be invisible to Telegram.
  await observeQuietly(
    async () => (await sendsWithCode()).length === withinQuota,
    { windowMs: 4_000, label: 'a refused resend must not reach the Bot API' },
  );
  console.log(`[E2E] v060 3d PASS: resend → DM, quota of 3 → 429 digital_resend_rate_limited (retryAfterSeconds=${denied.body.retryAfterSeconds}).`);

  // =============================================================================================
  // 4. Back-in-stock: the wait, the restock, the consumed subscription, the bot message.
  // =============================================================================================
  step(4, 'back-in-stock: a wait on the PDP is consumed by a restock and the mock receives the promised message with the deep link');
  const emptied = await checked(
    baseUrl,
    `${API}/merchant/products/${wishlistProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: -5, reason: 'v060 e2e empty' } },
    200,
  );
  assert.equal(emptied.stock, 0, `the product must be out of stock, got ${emptied.stock}`);

  const stockWatch = await openApp(
    { browser, baseUrl, initData: buyerInit, stubTelegramBootstrap, attachErrorListeners },
    `/s/${slug}/products/${wishlistProduct.id}`,
  );
  try {
    const { page } = stockWatch;
    const cta = page.getByRole('button', { name: BACK_IN_STOCK_CTA }).first();
    await cta.waitFor({ state: 'visible', timeout: 45_000 });
    assert.equal(await cta.getAttribute('aria-pressed'), 'false', 'the wait starts off');
    // Same trap as the heart: the flipped label is optimistic, so closing the context before the
    // POST lands would abort it and the API assertion below would "fail" on a client-side ghost.
    const waitSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/back-in-stock') && response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await cta.click();
    const waiting = page.getByRole('button', { name: BACK_IN_STOCK_CANCEL }).first();
    await waiting.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await waiting.getAttribute('aria-pressed'), 'true', 'the button must report the queued wait');
    await page.getByText(BACK_IN_STOCK_WAITING).first().waitFor({ state: 'visible', timeout: 15_000 });
    const waitResponse = await waitSaved;
    assert.equal(waitResponse.status(), 200, `recording the wait must succeed, got ${waitResponse.status()}`);
  } finally {
    await stockWatch.context.close();
  }
  const subscribed = await checked(baseUrl, `${API}/storefront/${slug}/products/${wishlistProduct.id}/back-in-stock`, { token: buyerToken }, 200);
  assert.equal(subscribed.subscribed, true, 'the wait must be recorded for this customer');

  const restocked = await checked(
    baseUrl,
    `${API}/merchant/products/${wishlistProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: 5, reason: 'v060 e2e restock' } },
    200,
  );
  assert.equal(restocked.stock, 5, 'the product must be back in stock');

  await waitFor(
    async () => (await checked(baseUrl, `${API}/storefront/${slug}/products/${wishlistProduct.id}/back-in-stock`, { token: buyerToken }, 200)).subscribed,
    (value) => value === false,
    { label: 'the wait must be consumed by the notification', intervalMs: 1_000 },
  );

  const notifySend = await waitFor(
    () => readSends(mock),
    (sends) =>
      sends.some(
        (send) =>
          send.body?.text?.includes(wishlistProductName) &&
          JSON.stringify(send.body?.reply_markup ?? {}).includes(`shop_${slug}__p_`),
      ),
    { label: 'the mock must receive the back-in-stock message with the product deep link', timeoutMs: 90_000, intervalMs: 1_000 },
  );
  const notify = notifySend.find(
    (send) =>
      send.body?.text?.includes(wishlistProductName) &&
      JSON.stringify(send.body?.reply_markup ?? {}).includes(`shop_${slug}__p_`),
  );
  assert.equal(Number(notify.body.chat_id), buyerTelegramId, 'the message must go to the waiting customer, not the merchant');
  console.log('[E2E] v060 4 PASS: wait recorded, restock consumed it, and the mock received one message with the product link.');

  // ---------------------------------------------------------------------------------------------
  // 4b. Exactly once: the wait was consumed by that notification, so a second restock of the same
  //     product must notify nobody. The absence is observed for a bounded window.
  // ---------------------------------------------------------------------------------------------
  const restockDms = async () =>
    (await readSends(mock)).filter(
      (send) =>
        send.body?.text?.includes(wishlistProductName) &&
        JSON.stringify(send.body?.reply_markup ?? {}).includes(`shop_${slug}__p_`),
    ).length;
  const firstRestockDms = await restockDms();
  assert.equal(firstRestockDms, 1, `the restock must notify exactly once, got ${firstRestockDms}`);

  await checked(
    baseUrl,
    `${API}/merchant/products/${wishlistProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: -5, reason: 'v060 e2e empty again' } },
    200,
  );
  const restockedAgain = await checked(
    baseUrl,
    `${API}/merchant/products/${wishlistProduct.id}/stock-adjust`,
    { token, method: 'POST', body: { delta: 5, reason: 'v060 e2e restock again' } },
    200,
  );
  assert.equal(restockedAgain.stock, 5, 'the product must be back in stock a second time');
  await observeQuietly(
    async () => (await restockDms()) === firstRestockDms,
    { windowMs: 10_000, label: 'a consumed wait must never notify twice' },
  );
  const stillConsumed = await checked(baseUrl, `${API}/storefront/${slug}/products/${wishlistProduct.id}/back-in-stock`, { token: buyerToken }, 200);
  assert.equal(stillConsumed.subscribed, false, 'the subscription must stay consumed after the second restock');
  console.log('[E2E] v060 4b PASS: a second restock produced no second DM and the wait stayed consumed.');

  // =============================================================================================
  // 5. Opt-out via the campaign button, then a campaign that must skip that customer.
  // =============================================================================================
  step(5, 'opt-out + campaign: the co: callback flips marketingOptOut, the preview loses exactly one recipient, and the send skips them');
  // A second customer makes "minus one" observable. A storefront *read* creates no Customer row —
  // StorefrontService.GetOrCreateCustomerAsync is only reached from checkout/address writes — so
  // the second buyer behaves like a buyer: an address and a real order.
  const secondAddress = await checked(
    baseUrl,
    `${API}/storefront/${slug}/addresses`,
    {
      token: secondBuyerToken,
      method: 'POST',
      body: {
        title: 'خانه',
        recipientName: 'گیرنده دوم و۰٫۶',
        phone: '09123456780',
        province: 'تهران',
        city: 'تهران',
        addressLine: 'خیابان دوم و۰٫۶ ۷',
        postalCode: '2222222222',
        isDefault: true,
      },
    },
    201,
  );
  await checked(
    baseUrl,
    `${API}/storefront/${slug}/orders`,
    {
      token: secondBuyerToken,
      method: 'POST',
      headers: { 'Idempotency-Key': `v060-camp-${crypto.randomUUID()}` },
      body: {
        items: [{ productId: wishlistProduct.id, quantity: 1 }],
        addressId: secondAddress.id,
        paymentMethod: 'CardToCard',
        phone: '09123456780',
      },
    },
    201,
  );

  const campaignMarker = `V060-CAMP-${suffix}`;
  const draft = {
    title: `کمپین و۰٫۶ ${suffix}`,
    messageBody: `${campaignMarker} این پیام آزمایشی برای مشتریان فروشگاه است.`,
    audience: { audienceType: 'All', filterTagId: null, inactiveDays: null },
    ctaType: 'Storefront',
    ctaProductId: null,
  };
  const previewBefore = await checked(baseUrl, `${API}/merchant/campaigns/preview`, { token, method: 'POST', body: draft }, 200);
  assert.equal(previewBefore.eligibleCount, 2, `both customers are eligible before the opt-out, got ${previewBefore.eligibleCount}`);
  assert.equal(previewBefore.skippedOptOutCount, 0, 'nobody has opted out yet');

  const optOut = await request(baseUrl, `${API}/telegram/webhook`, {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: {
      update_id: crypto.randomInt(1_000_000),
      callback_query: {
        id: `v060-${suffix}`,
        from: { id: buyerTelegramId, is_bot: false, first_name: 'V060', language_code: 'fa' },
        chat_instance: `v060-${suffix}`,
        data: `co:${String(shop.id).replace(/-/g, '')}`,
        message: { message_id: 1001, date: Math.floor(Date.now() / 1000), chat: { id: buyerTelegramId, type: 'private' }, text: 'campaign' },
      },
    },
  });
  assert.equal(optOut.status, 200, `the opt-out callback must be accepted, got ${optOut.status} ${JSON.stringify(optOut.body)?.slice(0, 300)}`);

  const preference = await waitFor(
    async () => checked(baseUrl, `${API}/storefront/${slug}/notification-preferences`, { token: buyerToken }, 200),
    (value) => value.marketingOptOut === true,
    { label: 'the callback must set marketingOptOut for the pressing customer' },
  );
  assert.equal(preference.marketingOptOut, true, 'the customer must be opted out');

  const previewAfter = await checked(baseUrl, `${API}/merchant/campaigns/preview`, { token, method: 'POST', body: draft }, 200);
  assert.equal(previewAfter.eligibleCount, previewBefore.eligibleCount - 1, 'exactly one customer must drop out of the audience');
  assert.equal(previewAfter.skippedOptOutCount, 1, 'the dropped customer must be reported as an opt-out skip');
  assert.equal(previewAfter.totalMatched, previewBefore.totalMatched, 'the matched audience itself does not shrink');

  const campaign = await checked(
    baseUrl,
    `${API}/merchant/campaigns`,
    {
      token,
      method: 'POST',
      headers: { 'Idempotency-Key': `v060-campaign-${crypto.randomUUID()}` },
      body: draft,
    },
    201,
  );
  assert.equal(campaign.status, 'Queued', `a new campaign must start Queued, got ${campaign.status}`);
  assert.equal(campaign.skippedOptOutCount >= 1, true, `the campaign must report the skipped opt-out, got ${campaign.skippedOptOutCount}`);

  const finalCampaign = await waitFor(
    async () => checked(baseUrl, `${API}/merchant/campaigns/${campaign.id}`, { token }, 200),
    (value) => value.progress?.sent >= 1 || ['Completed', 'Failed', 'Cancelled'].includes(value.status),
    { label: 'the campaign must be dispatched', timeoutMs: 120_000, intervalMs: 1_500 },
  );
  assert.equal(finalCampaign.progress.sent, 1, `exactly one message must be sent, got ${finalCampaign.progress.sent}`);

  const campaignSends = await waitFor(
    () => readSends(mock),
    (sends) => chatIdsIn(sends, campaignMarker).length >= 1,
    { label: 'the mock must receive the campaign message', timeoutMs: 60_000, intervalMs: 1_000 },
  );
  assert.deepEqual(chatIdsIn(campaignSends, campaignMarker), [secondBuyerTelegramId], 'the opted-out customer must never receive the campaign');
  assert.equal(
    chatIdsIn(campaignSends, campaignMarker).includes(buyerTelegramId),
    false,
    'the opted-out telegram id must be absent from the campaign send log',
  );

  // ---------------------------------------------------------------------------------------------
  // 5b. The broadcast keyboard on the wire: `reply_markup.inline_keyboard` with the shop CTA row on
  //     top of the mandatory opt-out callback row (the wave's "inline keyboard was dropped" bug).
  // ---------------------------------------------------------------------------------------------
  const broadcast = campaignSends.find((send) => send.body?.text?.includes(campaignMarker));
  const markup = broadcast?.body?.reply_markup;
  assert.ok(
    markup && Array.isArray(markup.inline_keyboard),
    `the campaign send must carry reply_markup.inline_keyboard, got ${JSON.stringify(markup)}`,
  );
  const keyboardRows = markup.inline_keyboard;
  assert.equal(keyboardRows.length, 2, `the keyboard must be two rows (CTA + opt-out), got ${keyboardRows.length}`);
  assert.equal(keyboardRows[0].length, 1, 'the CTA row must hold exactly one button');
  assert.equal(keyboardRows[1].length, 1, 'the opt-out row must hold exactly one button');
  const [ctaButton] = keyboardRows[0];
  const [actionButton] = keyboardRows[1];
  assert.equal(typeof ctaButton.text, 'string', `the CTA button must carry a label, got ${JSON.stringify(ctaButton)}`);
  assert.equal(ctaButton.callback_data, undefined, 'the CTA row must be a URL button, not a callback one');
  assert.equal(typeof ctaButton.url, 'string', `the CTA row must carry url, got ${JSON.stringify(ctaButton)}`);
  assert.equal(new URL(ctaButton.url).protocol, 'https:', `the CTA must be an absolute https Mini App link, got ${ctaButton.url}`);
  assert.equal(ctaButton.url.includes(slug), true, `the CTA must open the sending shop, got ${ctaButton.url}`);
  assert.equal(actionButton.url, undefined, 'the opt-out row must be a callback button, not a URL one');
  assert.equal(
    actionButton.callback_data,
    `co:${String(shop.id).replace(/-/g, '')}`,
    `the opt-out payload must be co:{tenantId:N}, got ${actionButton.callback_data}`,
  );
  assert.equal(typeof actionButton.text, 'string', 'the opt-out button must carry a label');
  console.log('[E2E] v060 5b PASS: the wire keyboard carried both rows and the self-describing opt-out payload.');
  console.log('[E2E] v060 5 PASS: callback opt-out, preview −1, campaign skipped the opted-out id and reached the eligible one.');
  console.log('[E2E] v060 ALL FIVE SCENARIOS PASSED (+3d resend quota, +4b notify-exactly-once, +5b wire keyboard)');
}
