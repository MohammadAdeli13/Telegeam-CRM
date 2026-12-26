import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';
import { runB2Refinements } from './b2-refinements.mjs';
import { runV030b4 } from './v030b4.mjs';
import { runV030b5 } from './v030b5.mjs';
import { runV030b7 } from './v030b7.mjs';
import { runV040 } from './v040.mjs';
import { runV041BackInStock } from './v041-back-in-stock.mjs';
import { runV060 } from './v060.mjs';
import { runV070Variants } from './v070-variants.mjs';
import { runCouponJalali } from './coupon-jalali.mjs';
import { runV080Rbac } from './v080-rbac.mjs';
import { runV090Verification } from './v090-verification.mjs';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

// ADR-0003 §3.8: the SPA is built with VITE_ENFORCE_TMA_ONLY !== 'false' (gate on) by default.
// Set E2E_EXPECT_TMA_GATE=0 when the stack under test was built with the gate switched off.
const EXPECT_TMA_GATE = process.env.E2E_EXPECT_TMA_GATE !== '0';

assert.ok(BOT_TOKEN, 'TELEGRAM_BOT_TOKEN env var is required for E2E.');
assert.ok(WEBHOOK_SECRET, 'TELEGRAM_WEBHOOK_SECRET env var is required for E2E.');

// Minimal valid 1x1 PNG (68 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
  'base64',
);

// W4-1 transport proof: the server validates magic bytes, so a synthetic >1.5 MB payload
// only needs a real PNG signature in front of random bytes.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function buildSignedInitData(user) {
  const authDate = String(Math.floor(Date.now() / 1000));
  const pairs = new Map([
    ['auth_date', authDate],
    ['query_id', `e2e-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);

  const dataCheckString = [...pairs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const params = new URLSearchParams();
  for (const [k, v] of pairs.entries()) {
    params.set(k, v);
  }
  params.set('hash', hash);
  return params.toString();
}

async function apiJson(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, options);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { response, json };
}

async function run() {
  console.log(`[E2E] Testing full stack at ${BASE_URL}`);

  // 1. Health & Security Headers behind Nginx proxy
  const { response: healthRes, json: health } = await apiJson('/api/v1/health');
  assert.equal(healthRes.status, 200, `Expected 200 from /api/v1/health, got ${healthRes.status}`);
  assert.equal(health.status, 'healthy');
  assert.equal(health.database, 'up');
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(healthRes.headers.get('content-security-policy') || '', /frame-ancestors/);
  assert.equal(healthRes.headers.get('x-frame-options'), null, 'X-Frame-Options must not be set');
  console.log('[E2E] 1/7 Health & Nginx security headers verified.');

  // 2. Webhook secret guard behind Nginx
  const badWebhook = await apiJson('/api/v1/telegram/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': 'invalid-secret',
    },
    body: JSON.stringify({ update_id: 1 }),
  });
  assert.equal(badWebhook.response.status, 401);

  // 3. Seed a merchant shop, category, product, and real PNG image through the live API
  const runUid = 500000 + Math.floor(Math.random() * 400000);
  const merchantUser = { id: runUid, first_name: 'Noor', last_name: 'Merchant', language_code: 'fa' };
  const customerUser = { id: runUid + 1, first_name: 'Sara', last_name: 'Buyer', language_code: 'fa' };
  const merchantInitData = buildSignedInitData(merchantUser);
  const customerInitData = buildSignedInitData(customerUser);

  const loginRes = await apiJson('/api/v1/auth/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: merchantInitData }),
  });
  assert.equal(loginRes.response.status, 200, `Merchant auth failed: ${JSON.stringify(loginRes.json)}`);
  let merchantToken = loginRes.json.accessToken;

  const shopSlug = `e2e-shop-${crypto.randomBytes(3).toString('hex')}`;
  const createShopRes = await apiJson('/api/v1/merchants', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${merchantToken}`,
    },
    body: JSON.stringify({
      name: 'گالری نور',
      slug: shopSlug,
      defaultLanguage: 'fa',
      currency: 'IRR',
    }),
  });
  assert.equal(createShopRes.response.status, 201);
  const shopId = createShopRes.json.id;

  const switchRes = await apiJson('/api/v1/auth/switch-tenant', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${merchantToken}`,
    },
    body: JSON.stringify({ tenantId: shopId }),
  });
  assert.equal(switchRes.response.status, 200);
  merchantToken = switchRes.json.accessToken;

  // v0.11.0 PR-3: products link only through the global taxonomy; the legacy tenant-category
  // CRUD route is gone and the merchant category selector reads populated leaves only.
  const leavesRes = await apiJson('/api/v1/taxonomy/leaves?search=', {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(leavesRes.response.status, 200);
  const otherLeafSummary = leavesRes.json.find((leaf) => leaf.slug === 'other-products');
  assert.ok(otherLeafSummary, 'The taxonomy seed must expose the other-products catch-all leaf');
  const otherLeafRes = await apiJson(`/api/v1/taxonomy/leaves/${otherLeafSummary.slug}`, {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(otherLeafRes.response.status, 200);
  const otherLeafId = otherLeafRes.json.id;

  const legacyCategoriesRes = await apiJson('/api/v1/merchant/categories', {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(legacyCategoriesRes.response.status, 404, 'The legacy tenant-category route must stay removed');

  const prodRes = await apiJson('/api/v1/merchant/products', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${merchantToken}`,
    },
    body: JSON.stringify({
      globalCategoryId: otherLeafId,
      name: 'قهوه اسپرسو',
      nameEn: 'Espresso Roast',
      description: 'دانه تازه برشته‌شده',
      price: 150000,
      stock: 5,
      isActive: true,
    }),
  });
  assert.equal(prodRes.response.status, 201);
  const productId = prodRes.json.id;
  assert.equal(prodRes.json.globalCategoryId, otherLeafId);

  const usedCategoriesRes = await apiJson('/api/v1/merchant/taxonomy/used-categories', {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(usedCategoriesRes.response.status, 200);
  const usedOther = (usedCategoriesRes.json.categories ?? [])
    .find((category) => category.globalCategoryId === otherLeafId);
  assert.ok(usedOther, 'The shop category selector source must include the populated leaf');
  assert.ok(usedOther.totalProductCount >= 1);
  assert.equal(
    Number(usedOther.totalProductCount),
    Number(usedOther.activeProductCount) + Number(usedOther.inactiveProductCount),
  );

  // Wave 4 / W4-2 — one *physical* shipping method. The checkout only hides the address
  // step for a method that explicitly answers `requiresAddress: false` (the column
  // defaults to true), and the direct-API gate below needs a method that demands an address.
  const shippingRes = await apiJson('/api/v1/merchant/shipping-methods', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${merchantToken}`,
    },
    body: JSON.stringify({
      name: 'پست پیشتاز',
      description: null,
      price: 0,
      freeAboveAmount: null,
      isPayAtDestination: false,
      estimatedDaysText: '۲ روز',
      sortOrder: 0,
      isActive: true,
    }),
  });
  assert.equal(
    shippingRes.response.status,
    201,
    `Shipping method create failed: ${JSON.stringify(shippingRes.json)}`,
  );
  assert.equal(
    shippingRes.json.requiresAddress,
    true,
    'A method created without the flag must require an address',
  );
  const shippingMethodId = shippingRes.json.id;

  // Upload real PNG image and verify it is served through Nginx /files/*
  const form = new FormData();
  form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'espresso.png');
  form.append('altText', 'Espresso photo');
  const uploadRes = await fetch(`${BASE_URL}/api/v1/merchant/products/${productId}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${merchantToken}` },
    body: form,
  });
  assert.equal(uploadRes.status, 201, `Image upload failed with status ${uploadRes.status}`);
  const uploadedImg = await uploadRes.json();
  assert.equal(uploadedImg.isPrimary, true);

  const servedImg = await fetch(`${BASE_URL}${uploadedImg.url}`);
  assert.equal(servedImg.status, 200, `Uploaded image not served via Nginx at ${uploadedImg.url}`);
  assert.match(servedImg.headers.get('content-type') || '', /image\/png/);
  console.log(`[E2E] 2/7 Seeded shop /s/${shopSlug} & verified image serving via Nginx.`);

  // Wave 4 / W4-1 — transport proof through the proxy: a >1.5 MB payload must pass Nginx
  // (`client_max_body_size 12m`) and the API. The first eight bytes are the PNG signature
  // because the server validates magic bytes, not the codec; the rest is random noise, so
  // the file is deliberately NOT a decodable image — this proves the transport, not the decoder.
  const bigPayload = Buffer.concat([PNG_MAGIC, crypto.randomBytes(1_600_000)]);
  const bigForm = new FormData();
  bigForm.append('file', new Blob([bigPayload], { type: 'image/png' }), 'big-espresso.png');
  const bigUpload = await fetch(`${BASE_URL}/api/v1/merchant/products/${productId}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${merchantToken}` },
    body: bigForm,
  });
  assert.equal(
    bigUpload.status,
    201,
    `Large product image upload failed with status ${bigUpload.status}`,
  );
  const bigImage = await bigUpload.json();
  const servedBig = await fetch(`${BASE_URL}${bigImage.url}`);
  assert.equal(servedBig.status, 200, `Large upload was not served via Nginx at ${bigImage.url}`);
  const servedBigBytes = Buffer.from(await servedBig.arrayBuffer());
  assert.equal(
    servedBigBytes.length,
    bigPayload.length,
    'Bytes served through Nginx must match the uploaded payload',
  );
  assert.equal(
    Number(servedBig.headers.get('content-length')),
    bigPayload.length,
    'Nginx must advertise the full uploaded size in content-length',
  );

  // Wave 4 / W4-2 — customer token + one saved address, seeded through the API: the browser
  // must not drive the fragile address modal, and the direct-API gate needs a real address id.
  const customerLogin = await apiJson('/api/v1/auth/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: customerInitData }),
  });
  assert.equal(
    customerLogin.response.status,
    200,
    `Customer auth failed: ${JSON.stringify(customerLogin.json)}`,
  );
  const customerToken = customerLogin.json.accessToken;

  const addressRes = await apiJson(`/api/v1/storefront/${shopSlug}/addresses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
    },
    body: JSON.stringify({
      title: 'خانه',
      recipientName: 'سارا خریدار',
      phone: '+989121234567',
      province: 'تهران',
      city: 'تهران',
      addressLine: 'خیابان ولیعصر، پلاک ۱۲',
      plaque: '12',
      unit: null,
      postalCode: '1234567890',
      isDefault: true,
    }),
  });
  assert.equal(
    addressRes.response.status,
    201,
    `Address seed failed: ${JSON.stringify(addressRes.json)}`,
  );
  const addressId = addressRes.json.id;

  // Wave 5 / W5-2 — the address form no longer captures a phone, so the very same endpoint must
  // accept a body WITHOUT `phone` and read it back as null (the column stays NOT NULL DEFAULT ''),
  // while a malformed phone is still refused. Proven at the API, not only in the modal.
  const phoneLessAddress = await apiJson(`/api/v1/storefront/${shopSlug}/addresses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
    },
    body: JSON.stringify({
      title: 'محل کار',
      recipientName: 'سارا خریدار',
      province: 'تهران',
      city: 'تهران',
      addressLine: 'خیابان ولیعصر، پلاک ۱۴',
    }),
  });
  assert.equal(
    phoneLessAddress.response.status,
    201,
    `A phone-less address must be accepted: ${JSON.stringify(phoneLessAddress.json)}`,
  );
  // `Program.cs` serialises with `DefaultIgnoreCondition = WhenWritingNull`, so a null phone is
  // OMITTED from this body rather than written as `"phone": null` — hence `?? null`, the same
  // reading the typed client gets (`phone?: null | string`).
  assert.equal(
    phoneLessAddress.json.phone ?? null,
    null,
    'A phone-less address must read back without a phone (omitted or null)',
  );

  const badPhoneAddress = await apiJson(`/api/v1/storefront/${shopSlug}/addresses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
    },
    body: JSON.stringify({
      title: 'محل کار',
      recipientName: 'سارا خریدار',
      phone: '12345',
      province: 'تهران',
      city: 'تهران',
      addressLine: 'خیابان ولیعصر، پلاک ۱۴',
    }),
  });
  assert.equal(
    badPhoneAddress.response.status,
    400,
    'A malformed phone must still be refused (only the mandatory rule was removed)',
  );

  // Wave 4 / W4-2 — the hard gate: the physical method without an `addressId` must answer
  // 400 `delivery_address_required` (the client disables the CTA, the API is the ceiling).
  const gateRes = await apiJson(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
      'Idempotency-Key': `e2e-gate-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({
      items: [{ productId, quantity: 1 }],
      shippingMethodId,
      paymentMethod: 'PayOnDelivery',
      phone: '+989123456789',
    }),
  });
  assert.equal(
    gateRes.response.status,
    400,
    `Expected 400 without an address, got ${gateRes.response.status}: ${JSON.stringify(gateRes.json)}`,
  );
  assert.equal(
    gateRes.json.code,
    'delivery_address_required',
    `Expected delivery_address_required, got ${JSON.stringify(gateRes.json)}`,
  );
  console.log(
    '[E2E] 2b/7 Physical shipping method, address seeding and the 400 delivery_address_required gate passed.',
  );

  // 4. Launch real Chromium browser on mobile viewport (390x844)
  const browser = await chromium.launch({ ...(process.env.E2E_BROWSER_CHANNEL ? { channel: process.env.E2E_BROWSER_CHANNEL } : {}), headless: process.env.E2E_HEADED !== '1' });
  const pageErrors = [];
  const sameOriginConsoleErrors = [];

  const attachErrorListeners = (page, { allowGate401 = false } = {}) => {
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // A plain browser's storefront probe is refused by design (ADR-0015 §4): the browser logs
        // that 401 as a console error even though the app handles it and renders the fallback. The
        // blocked-variant block asserts every such attempt individually, so they are not "errors"
        // here; every other 401 (i.e. a logged-in flow) still fails the run.
        if (
          allowGate401 &&
          text.includes('status of 401') &&
          (msg.location()?.url ?? '').includes('/api/v1/storefront')
        ) {
          return;
        }
        if (!text.includes('fonts.googleapis.com') && !text.includes('fonts.gstatic.com') && !text.includes('cloudflareinsights.com')) {
          sameOriginConsoleErrors.push(text);
        }
      }
    });
    return { pageErrors, sameOriginConsoleErrors };
  };

  /**
   * D-W2-5.2 — `index.html` now loads telegram-web-app.js. That script installs its own
   * `Telegram.WebApp` (with an empty `initData` in a plain browser) and would overwrite
   * the `addInitScript` mocks below, so it is served empty in every e2e context: the
   * mocks own the launch state, and the "blocked" context stays a true plain browser.
   */
  const stubTelegramBootstrap = async (context) => {
    await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
    );
  };

  try {
    // 4a. Customer flow: Storefront RTL -> LTR toggle -> product detail -> cart -> checkout
    const customerContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await stubTelegramBootstrap(customerContext);
    await customerContext.addInitScript((rawInitData) => {
      window.Telegram = {
        WebApp: {
          initData: rawInitData,
          colorScheme: 'dark',
          ready: () => {},
          expand: () => {},
        },
      };
    }, customerInitData);

    const customerPage = await customerContext.newPage();
    attachErrorListeners(customerPage);

    await customerPage.goto(`${BASE_URL}/s/${shopSlug}`, { waitUntil: 'networkidle' });
    await customerPage.getByText('قهوه اسپرسو').waitFor({ timeout: 15000 });

    // Check RTL default & zero horizontal overflow
    const rtlCheck = await customerPage.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      localStorageLen: window.localStorage.length,
    }));
    assert.equal(rtlCheck.dir, 'rtl');
    assert.equal(rtlCheck.lang, 'fa');
    assert.ok(
      rtlCheck.scrollWidth <= rtlCheck.innerWidth,
      `Horizontal overflow in RTL: ${rtlCheck.scrollWidth} > ${rtlCheck.innerWidth}`,
    );
    assert.equal(rtlCheck.localStorageLen, 0, 'localStorage must remain empty');

    // Verify product image actually rendered in DOM
    const imgLoaded = await customerPage.evaluate(() => {
      const img = document.querySelector('img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    assert.equal(imgLoaded, true, 'Product image did not load in storefront');

    // Toggle to English LTR & verify bilingual text + zero overflow.
    // Since Wave 8 the language/theme controls sit in the storefront header itself
    // (the menu sheet carries navigation only), so the toggle is one tap away.
    await customerPage.getByRole('button', { name: 'تغییر زبان' }).click();
    await customerPage.getByText('Espresso Roast').waitFor({ timeout: 5000 });
    const ltrCheck = await customerPage.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.equal(ltrCheck.dir, 'ltr');
    assert.equal(ltrCheck.lang, 'en');
    assert.ok(
      ltrCheck.scrollWidth <= ltrCheck.innerWidth,
      `Horizontal overflow in LTR: ${ltrCheck.scrollWidth} > ${ltrCheck.innerWidth}`,
    );
    console.log('[E2E] 3/7 Storefront mobile RTL/LTR, image render & overflow checks passed.');

    // Wave 1 / item 1 — the manual language choice must survive a WebView restart. `localStorage`
    // is the only store, and the reload is the closest e2e proxy for "close and reopen".
    await customerPage.reload({ waitUntil: 'networkidle' });
    await customerPage.getByText('Espresso Roast').waitFor({ timeout: 15000 });
    const persistedChoice = await customerPage.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      keys: Object.keys(window.localStorage),
    }));
    assert.equal(persistedChoice.dir, 'ltr', 'An explicit English choice must survive a reload');
    assert.equal(persistedChoice.lang, 'en', 'An explicit English choice must survive a reload');
    assert.deepEqual(
      persistedChoice.keys,
      ['telegram-crm:lang'],
      `Only the language key may be persisted, got [${persistedChoice.keys.join(', ')}]`,
    );
    console.log('[E2E] 3b/7 Language choice persisted across a reload.');

    // Open product detail, add to cart, validate cart, and place order
    await customerPage.getByRole('link', { name: 'Espresso Roast' }).first().click();
    await customerPage.getByRole('button', { name: 'Add to cart' }).waitFor({ timeout: 10000 });

    // Wave 1 / item 5 — the product image opens the full-screen viewer, which owns a visible
    // close control, and closing it must not navigate away from the product page.
    await customerPage.getByRole('button', { name: /Enlarge image 1/ }).first().click();
    const lightbox = customerPage.getByRole('dialog');
    await lightbox.waitFor({ state: 'visible', timeout: 5000 });
    const lightboxClose = lightbox.getByRole('button', { name: 'Close' }).first();
    assert.equal(await lightboxClose.isVisible(), true, 'The lightbox must expose a visible close control');
    await lightboxClose.click();
    await lightbox.waitFor({ state: 'detached', timeout: 5000 });
    assert.match(
      new URL(customerPage.url()).pathname,
      new RegExp(`^/s/${shopSlug}/products/`),
      'Closing the lightbox must not navigate away from the product page',
    );
    console.log('[E2E] 3c/7 Product lightbox opened and closed.');

    await customerPage.getByRole('button', { name: 'Add to cart' }).click();
    await customerPage.getByRole('link', { name: 'View cart' }).click();

    await customerPage.getByRole('button', { name: 'Verify stock & prices' }).waitFor({ timeout: 10000 });

    // Wave 4 / W4-2 — the physical method keeps the address step, and the address seeded
    // through the API must be auto-selected (`data-step-state="done"`) without the browser
    // ever driving the address modal.
    await customerPage.waitForFunction(
      () =>
        document.querySelector('li[data-step="1"]')?.getAttribute('data-step-state') === 'done',
      null,
      { timeout: 15000 },
    );
    assert.equal(
      await customerPage.locator('li[data-step="1"]').getAttribute('data-step-state'),
      'done',
      'The seeded address must be auto-selected on the physical checkout',
    );
    await customerPage.getByRole('button', { name: 'Verify stock & prices' }).click();
    await customerPage.getByText('All items and prices are verified.').waitFor({ timeout: 10000 });

    await customerPage.getByRole('button', { name: /Advanced settings|تنظیمات پیشرفته/i }).click();
    await customerPage.getByLabel('Note for merchant (optional)').fill('Please deliver after 6 PM');
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables after
    // a valid mobile is typed into the contact step.
    await customerPage.getByLabel('Mobile number').fill('09121234567');
    await customerPage.getByRole('button', { name: 'Place order' }).click();

    await customerPage.getByText('Your order has been placed!').waitFor({ timeout: 15000 });

    // Placing an order must land on that order's own page (StorefrontCartPage onSuccess).
    const placedOrderUrl = new URL(customerPage.url());
    assert.match(
      placedOrderUrl.pathname,
      new RegExp(`^/s/${shopSlug}/orders/[0-9a-f-]{36}$`),
      `Order confirmation must land on the order page, got ${placedOrderUrl.pathname}`,
    );
    assert.equal(
      placedOrderUrl.searchParams.get('placed'),
      '1',
      'Expected the ?placed=1 confirmation marker on the order page',
    );

    // Header contract: a human-readable order number plus a live status badge — not only
    // the decorative progress timeline.
    const orderHeading = customerPage.getByRole('heading', { level: 1, name: /^Order #\d+$/ });
    await orderHeading.waitFor({ state: 'visible', timeout: 10000 });

    // The summary header row wraps the order-number block and the status badges.
    const orderSummaryHeader = orderHeading.locator('xpath=../..');
    const ORDER_STATUS_LABELS = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'];
    const orderStatusText = new RegExp(`^(${ORDER_STATUS_LABELS.join('|')})$`);
    const headerStatusLabels = orderSummaryHeader.getByText(orderStatusText);
    assert.equal(
      await headerStatusLabels.count(),
      1,
      'The order summary must render exactly one live status badge',
    );
    const liveStatusBadge = headerStatusLabels.first();
    assert.equal(
      await liveStatusBadge.isVisible(),
      true,
      'The live order status badge must be visible, not merely present in the DOM',
    );
    const liveStatus = ((await liveStatusBadge.textContent()) ?? '').trim();
    assert.ok(ORDER_STATUS_LABELS.includes(liveStatus), `Unknown order status badge: "${liveStatus}"`);
    // StorefrontService auto-confirms non-card-to-card orders when the tenant does not require
    // approval, so this freshly placed PayOnDelivery order is already Confirmed, not Pending.
    assert.equal(
      liveStatus,
      'Confirmed',
      `Expected the auto-confirmed order status, got "${liveStatus}"`,
    );

    // v0.2.5 / ADR-0004 progressive disclosure: the append-only status history lives behind a
    // collapsed <details>, so the live badge and progress timeline own the first screen. The
    // audit trail is still one click away — the initial Pending transition must stay hidden
    // until the shopper opens it.
    const historyDisclosure = customerPage
      .locator('details')
      .filter({ has: customerPage.getByRole('heading', { name: 'Status history' }) });
    assert.equal(await historyDisclosure.count(), 1, 'Expected the status-history disclosure');
    const historySummary = historyDisclosure.locator('summary');
    const historyEntries = historyDisclosure.locator('ol > li');
    const initialPendingEntry = historyDisclosure.getByText('Pending', { exact: true }).first();
    assert.equal(
      await initialPendingEntry.isVisible(),
      false,
      'Status history must start collapsed (progressive disclosure)',
    );

    await historySummary.click();
    await initialPendingEntry.waitFor({ state: 'visible', timeout: 5000 });

    // The disclosure summary renders the transition count; the rendered list must agree with it.
    const historyCountLabel = (await historySummary.innerText()).replace('Status history', '').trim();
    const historyCount = Number(historyCountLabel.replace(/[^0-9]/g, ''));
    assert.ok(
      Number.isInteger(historyCount) && historyCount > 0,
      `Unparseable status-history counter: "${historyCountLabel}"`,
    );
    assert.equal(
      await historyEntries.count(),
      historyCount,
      'Status-history counter must match the rendered transitions',
    );
    // Creation + the auto-confirm transition are the only events a non-card-to-card order logs.
    assert.equal(historyCount, 2, `Auto-confirmed order must log 2 transitions, got ${historyCount}`);

    const placedTransition = historyEntries.nth(0);
    const confirmedTransition = historyEntries.nth(1);
    // The first audit row is the creation event and must start at Pending. Its explanatory note
    // (`orders.orderPlacedEvent`) depends on the API omitting null `fromStatus`
    // (Program.cs DefaultIgnoreCondition = WhenWritingNull); the page's `== null` predicate keeps
    // that note rendered, and the unit suite asserts the note text. Here we assert the statuses.
    assert.equal(
      await placedTransition.getByText('Pending', { exact: true }).isVisible(),
      true,
      'The audit trail must start at Pending',
    );
    assert.equal(
      await confirmedTransition.getByText('Confirmed', { exact: true }).isVisible(),
      true,
      'The auto-confirm transition must end at Confirmed',
    );
    assert.equal(
      await confirmedTransition.getByText('Order auto-confirmed', { exact: true }).isVisible(),
      true,
      'The auto-confirm transition must explain the reason',
    );
    // Wave 1 / item 1 — the only key the app may persist is the customer's own explicit
    // language choice (`telegram-crm:lang`, written by the toggle at step 3). The mount itself
    // still writes nothing: that is asserted before any interaction at step 3 and on /merchant
    // below (no toggle there ⇒ still an empty store).
    const customerStorage = await customerPage.evaluate(() => ({
      keys: Object.keys(window.localStorage),
      lang: window.localStorage.getItem('telegram-crm:lang'),
    }));
    assert.deepEqual(
      customerStorage.keys,
      ['telegram-crm:lang'],
      `Only the explicit language choice may persist, got [${customerStorage.keys.join(', ')}]`,
    );
    assert.equal(customerStorage.lang, 'en', 'The explicit English choice must stay persisted');
    console.log('[E2E] 4/7 Customer cart validation & idempotent order placement passed.');

    await customerContext.close();

    // 4b. Merchant flow: Open panel -> Dashboard KPIs -> Orders -> Confirm order
    const merchantContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await stubTelegramBootstrap(merchantContext);
    await merchantContext.addInitScript((rawInitData) => {
      window.Telegram = {
        WebApp: {
          initData: rawInitData,
          colorScheme: 'dark',
          ready: () => {},
          expand: () => {},
        },
      };
    }, merchantInitData);

    const merchantPage = await merchantContext.newPage();
    attachErrorListeners(merchantPage);

    await merchantPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await merchantPage.waitForURL('**/merchant', { timeout: 15000 });
    await merchantPage.getByText('نمای کلی فروشگاه').waitFor({ timeout: 10000 });

    // Navigate to Orders tab and transition the auto-confirmed order Confirmed -> Preparing
    // (the storefront already auto-confirmed it, so the merchant's next legal step is preparation).
    await merchantPage.getByRole('link', { name: 'سفارش‌ها' }).first().click();
    await merchantPage.waitForURL('**/merchant/orders', { timeout: 10000 });
    await merchantPage.getByRole('button', { name: 'جزئیات' }).first().waitFor({ timeout: 10000 });
    await merchantPage.getByRole('button', { name: 'جزئیات' }).first().click();

    await merchantPage.getByText('تأییدشده').first().waitFor({ timeout: 10000 });
    await merchantPage.getByRole('button', { name: 'تغییر به «در حال آماده‌سازی»' }).waitFor({ timeout: 10000 });
    await merchantPage.getByRole('button', { name: 'تغییر به «در حال آماده‌سازی»' }).click();
    await merchantPage.getByText('در حال آماده‌سازی').first().waitFor({ timeout: 10000 });

    const merchantLocalStorage = await merchantPage.evaluate(() => window.localStorage.length);
    assert.equal(merchantLocalStorage, 0, 'Merchant panel must not write to localStorage');
    console.log('[E2E] 5/7 Merchant dashboard & Confirmed -> Preparing order transition passed.');

    await merchantContext.close();

    // Wave 4 / W4-2 — card-to-card is one submit: enable it on the shop, place the order
    // with the customer token and upload a >1.5 MB receipt through Nginx.
    const cardShopPatch = await apiJson('/api/v1/merchant/shop', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${merchantToken}`,
      },
      body: JSON.stringify({
        enableCardToCard: true,
        cardNumber: '6037991122334455',
        cardHolderName: 'گالری نور',
        bankName: 'بانک ملی',
      }),
    });
    assert.equal(
      cardShopPatch.response.status,
      200,
      `Enabling card-to-card failed: ${JSON.stringify(cardShopPatch.json)}`,
    );

    const cardOrderRes = await apiJson(`/api/v1/storefront/${shopSlug}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
        'Idempotency-Key': `e2e-card-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        items: [{ productId, quantity: 1 }],
        addressId,
        shippingMethodId,
        paymentMethod: 'CardToCard',
        phone: '+989123456789',
      }),
    });
    assert.equal(
      cardOrderRes.response.status,
      201,
      `Card-to-card order failed: ${JSON.stringify(cardOrderRes.json)}`,
    );
    assert.ok(
      ['AwaitingReceipt', 'Pending'].includes(cardOrderRes.json.paymentStatus),
      `Unexpected card-to-card payment status: ${JSON.stringify(cardOrderRes.json)}`,
    );

    const receiptForm = new FormData();
    receiptForm.append('file', new Blob([bigPayload], { type: 'image/png' }), 'receipt.png');
    const receiptUpload = await fetch(
      `${BASE_URL}/api/v1/storefront/${shopSlug}/orders/${cardOrderRes.json.id}/receipt`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerToken}` },
        body: receiptForm,
      },
    );
    assert.equal(
      receiptUpload.status,
      200,
      `Receipt upload failed with status ${receiptUpload.status}`,
    );
    const receiptBody = await receiptUpload.json();
    assert.equal(
      receiptBody.paymentStatus,
      'ReceiptSubmitted',
      `Receipt was not recorded: ${JSON.stringify(receiptBody)}`,
    );
    assert.ok(receiptBody.receiptUrl, 'The uploaded receipt must expose a served URL');
    const servedReceipt = await fetch(`${BASE_URL}${receiptBody.receiptUrl}`);
    assert.equal(
      servedReceipt.status,
      200,
      `Receipt not served via Nginx at ${receiptBody.receiptUrl}`,
    );
    assert.equal(
      Buffer.from(await servedReceipt.arrayBuffer()).length,
      bigPayload.length,
      'The served receipt must be the uploaded >1.5 MB payload',
    );
    console.log('[E2E] 5b/7 Card-to-card order + >1.5 MB receipt upload through Nginx passed.');

    // 4c. Plain-browser variant: a browser without initData must obey whichever gate the API under
    // test actually runs with. `APP_ENFORCE_TMA_ONLY` is a deployment flag (ADR-0003 §3.1) and this
    // suite runs against both settings (CI: gate off; v0.3.5-a gate suite: on), so the block *asks*
    // the API instead of assuming an environment. `GET /api/v1/storefront/{slug}` anonymously is the
    // discriminant (docs/requests/v0.3.5-a-plan.md §4 row 4): `401 telegram_auth_required` when
    // enforcement is on, `200` + catalogue when it is off.
    if (EXPECT_TMA_GATE) {
      const gateProbe = await fetch(`${BASE_URL}/api/v1/storefront/${shopSlug}`);
      const gateProbeStatus = gateProbe.status;
      const gateOpen = gateProbeStatus === 200;

      assert.ok(
        gateOpen || gateProbeStatus === 401,
        `Anonymous GET /api/v1/storefront/${shopSlug} must answer 200 (gate off) or 401 (gate on), got HTTP ${gateProbeStatus}`,
      );

      let probedShop = null;
      if (gateOpen) {
        probedShop = await gateProbe.json();
        assert.equal(
          probedShop.slug,
          shopSlug,
          `The open-gate probe must serve the seeded shop, got ${JSON.stringify(probedShop).slice(0, 200)}`,
        );
      } else {
        const refusal = await gateProbe.json();
        assert.equal(
          refusal?.code,
          'telegram_auth_required',
          `The enforced gate must answer the documented code, got ${JSON.stringify(refusal).slice(0, 200)}`,
        );
      }

      console.log(
        `[E2E] 4c branch selected: ${gateOpen ? 'OPEN gate (anonymous storefront probe -> 200)' : 'ENFORCED gate (anonymous storefront probe -> 401 telegram_auth_required)'}.`,
      );

      const blockedContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      await stubTelegramBootstrap(blockedContext);
      const blockedPage = await blockedContext.newPage();
      attachErrorListeners(blockedPage, { allowGate401: !gateOpen });

      // ADR-0015 §4 (SPA row): `/s/**` mounts and lets the storefront decide, so a plain browser
      // always PROBES the shop endpoint. Which contract that probe satisfies is decided above.
      const businessAttempts = [];
      blockedPage.on('response', (response) => {
        const { pathname } = new URL(response.url());
        if (pathname.startsWith('/api/v1/storefront') || pathname.startsWith('/api/v1/merchant')) {
          businessAttempts.push({ pathname, status: response.status(), response });
        }
      });

      await blockedPage.goto(`${BASE_URL}/s/${shopSlug}`, { waitUntil: 'networkidle' });

      if (gateOpen) {
        // Open gate: the SPA must mount the real catalogue (plan §4, "flag on" column) — not a lock
        // screen, and no business read may be refused on the way there.
        await blockedPage.getByText('قهوه اسپرسو').first().waitFor({ timeout: 15000 });
        assert.equal(
          await blockedPage.locator('#main-content').count(),
          1,
          'With the gate off the storefront shell must mount (no lock screen)',
        );
        assert.equal(
          await blockedPage.getByText('تلگرام را باز کردم').count(),
          0,
          'The Telegram lock screen rendered although the storefront answered 200',
        );
        assert.ok(
          businessAttempts.length > 0,
          'The storefront must read the shop document before it can render the catalogue',
        );
        assert.ok(
          businessAttempts.some((attempt) => attempt.status === 200),
          'At least the shop document itself must be served',
        );
        for (const attempt of businessAttempts) {
          assert.ok(
            attempt.status === 200 || attempt.status === 204,
            `An open gate must serve the business read: ${attempt.pathname} -> HTTP ${attempt.status}`,
          );
        }
        console.log(
          `[E2E] 6/7 plain-browser variant (OPEN gate branch): catalogue rendered, lock screen absent, all ${businessAttempts.length} business attempts 200/204.`,
        );
      } else {
        // Enforced gate: the branded Telegram fallback is shown — not the catalogue, not the shell.
        const telegramLink = blockedPage.locator('a[href^="https://t.me/"]').first();
        await telegramLink.waitFor({ timeout: 15000 });
        const href = await telegramLink.getAttribute('href');
        // §1.1: the fallback is built from runtime configuration, so the expectation comes from the
        // same endpoint the app reads instead of a second hardcoded literal.
        const publicConfig = await (await fetch(`${BASE_URL}/api/v1/public/config`)).json();
        assert.ok(publicConfig.miniAppBaseLink, 'public config must expose the Mini App base link');
        assert.equal(
          href,
          `${publicConfig.miniAppBaseLink}?startapp=shop_${shopSlug}`,
          `Unexpected Telegram fallback href: ${href}`,
        );
        assert.equal(
          await blockedPage.getByText('قهوه اسپرسو').count(),
          0,
          'The catalogue rendered outside Telegram',
        );
        assert.ok(
          businessAttempts.length > 0,
          'The storefront must probe the shop endpoint before falling back to the Telegram link',
        );
        for (const attempt of businessAttempts) {
          assert.equal(
            attempt.status,
            401,
            `A business request outside Telegram was not refused: ${attempt.pathname} -> HTTP ${attempt.status}`,
          );
          const raw = await attempt.response.text().catch(() => '');
          let body = null;
          try {
            body = raw ? JSON.parse(raw) : null;
          } catch {
            body = raw;
          }
          assert.equal(
            body?.code,
            'telegram_auth_required',
            `A refused business request must carry the documented code: ${attempt.pathname} -> ${raw.slice(0, 200)}`,
          );
        }

        console.log(
          `[E2E] 6/7 plain-browser variant (ENFORCED gate branch): fallback only, all ${businessAttempts.length} business attempts refused with 401.`,
        );
      }

      await blockedContext.close();
    } else {
      console.log('[E2E] 6/7 TMA-blocked variant skipped (E2E_EXPECT_TMA_GATE=0).');
    }

    await runB2Refinements({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      pageErrors,
      sameOriginConsoleErrors,
      scratchDir: process.env.HERMES_AGENT_WORKSPACE || process.env.TMPDIR || process.cwd(),
    });
    await runV030b4({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors,
      scratchDir: process.env.HERMES_AGENT_WORKSPACE || process.env.TMPDIR || process.cwd(),
    });
    await runV030b5({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors,
    });
    await runV030b7({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors,
    });
    await runV040({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors,
    });

    // v0.6.0 — wishlist, colorblind palette, digital delivery, back-in-stock and campaign opt-out.
    // `mockUrl` is the telegram-mock's published send log: `/_mock/sends` is how this spec proves
    // what the bot actually sent, instead of trusting the API's own bookkeeping.
    await runV060({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors,
      mockUrl: process.env.E2E_MOCK_URL || `http://localhost:${process.env.MOCK_HTTP_PORT || 8091}`,
      webhookSecret: WEBHOOK_SECRET,
    });

    // v0.7.0 — product variants: merchant UI creates variants, PDP chips drive the price,
    // two variants are two cart lines, checkout decrements the *variant* stock, and the panel's
    // stock-adjust hits the variant endpoint (docs/requests/v0.7.0-product-variants.md §7).
    await runV070Variants({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
    });

    // v0.8.0 PR-2 — RBAC across two identities: an owner mints an invitation, a second Telegram
    // user opens the deep link, accepts, sees only what their codes allow, is narrowed live, and
    // is removed — each step refused at the API with the contract's own codes (§5/§6/§7).
    await runV080Rbac({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      stubTelegramBootstrap,
      attachErrorListeners,
      consoleErrors: sameOriginConsoleErrors,
    });

    // v0.9.0 — verify the frozen bulk-create inheritance and storefront privacy contracts.
    await runV090Verification({ baseUrl: BASE_URL, botToken: BOT_TOKEN });

    // v0.4.1 §4 / contract §D.8 — the reported regression: the bell survives a full reload and a
    // brand-new context, the restock DM reaches the waiting chat exactly once (buyer *and* owner).
    await runV041BackInStock({
      browser,
      baseUrl: BASE_URL,
      botToken: BOT_TOKEN,
      mockUrl: process.env.E2E_MOCK_URL || `http://localhost:${process.env.MOCK_HTTP_PORT || 8091}`,
    });

    // v0.4.0 QA sweep — coupons end to end: a Jalali-shaped window is stored as the instants the
    // merchant meant, the whitespace code is a 422 on every path, and the window rules fire.
    await runCouponJalali({ baseUrl: BASE_URL, botToken: BOT_TOKEN });
  } finally {
    await browser.close();
  }

  // 5. Verify no page or console errors occurred
  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(
    sameOriginConsoleErrors,
    [],
    `Console errors detected: ${sameOriginConsoleErrors.join('; ')}`,
  );
  console.log('[E2E] 7/7 Zero uncaught page errors and zero console errors. ALL E2E CHECKS PASSED!');
}

run().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
