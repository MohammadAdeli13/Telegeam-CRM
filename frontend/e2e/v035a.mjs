/**
 * v0.3.5-a — end-to-end spec: the Iran province/city pickers, the shared searchable combobox in the
 * merchant order filters (category → product subtree), the print-document capability download, and the
 * public web catalog behind `shop.allowPublicWebCatalog`.
 *
 * Standalone entrypoint (no imports from the other e2e suites, no extra dependencies):
 *
 *     E2E_BASE_URL=http://localhost:8090 \
 *     TELEGRAM_BOT_TOKEN=000000000:local-dummy-token \
 *     node frontend/e2e/v035a.mjs
 *
 * Preconditions — a running compose stack behind the Nginx proxy (default port 8090) whose API was
 * started with the same TELEGRAM_BOT_TOKEN this spec signs initData with, `APP_ENFORCE_TMA_ONLY=true`
 * (block 4 asserts the gate, so it cannot run against a stack with enforcement switched off), and a
 * DISPOSABLE database — the spec creates a fresh tenant, catalogue, address and order on every run.
 *
 * Scope split with the backend suites (deliberately not duplicated here):
 *   - `V035aPublicCatalogTests.cs` pins the gate matrix and the cache/TTL semantics against SQL;
 *   - `V035aPrintDocumentTests.cs` / `OrderPrintDocumentRendererTests.cs` pin the renderer, the
 *     validators and the store (expiry, size cap, token shape) in-process;
 *   - this file covers the HTTP surface end to end (through Nginx), the rendered DOM, and the one
 *     thing only a real browser can prove: that picking a province in the picker narrows the city list
 *     to that province's counties, that the outcome survives a save + reopen + server read, and that a
 *     browser visitor is served the catalog only while the flag is on.
 *
 * Every assertion fails loudly with the request/response or the option list that produced it. The
 * process exits non-zero on the first failure.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:8090').replace(/\/$/, '');
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

assert.ok(BOT_TOKEN, 'TELEGRAM_BOT_TOKEN env var is required to sign Telegram initData.');

// ---------------------------------------------------------------------------------------------
// Fixtures seeded on every run. Persian values everywhere: the surfaces under test are the fa/rtl
// panel and the storefront, and the pickers search the real dataset by Persian label.
// ---------------------------------------------------------------------------------------------
const SHOP_NAME = 'فروشگاه آزمایشی پنج';

// Leaf labels of the seeded v5.0.4 taxonomy (taxonomy.clean.json) used by this spec.
const LEAF_COFFEE_LABEL = 'دانه قهوه';
const LEAF_TEA_LABEL = 'چای و دمنوش';
const LEAF_GROCERY_LABEL = 'خواربار و سوپرمارکت';

const PRODUCT_COFFEE = 'اسپرسو';
const PRODUCT_TEA = 'چای سبز';
const PRODUCT_GROCERY = 'برنج ایرانی';

const SHIPPING_NAME = 'پست پیشتاز';
const SHIPPING_PRICE = 25_000;

const CUSTOMER_NAME = 'سارا خریدار';
const CUSTOMER_PHONE = '+989121234567';

/** Seeded through the API for the order (block 3); the UI creates the second address in block 1. */
const SEED_PROVINCE = 'فارس';
const SEED_CITY = 'شیراز';
const ADDRESS_LINE = 'خیابان زند، پلاک ۳';

/** The address built through the pickers in block 1. */
const UI_RECIPIENT = 'نگار خریدار';
const UI_PROVINCE = 'تهران';
const UI_CITY = 'ورامین';
const UI_ADDRESS_LINE = 'خیابان کارگر، پلاک ۷';

/**
 * `COUNTIES[123]` of `shared/data/iran-locations.dataset.ts` — Tehran province, 16 counties. The
 * spec pins the mapping instead of importing `src/`, so a dataset edit that silently changes a
 * province's counties fails here with the real list.
 */
const TEHRAN_COUNTIES = [
  'تهران', 'دماوند', 'ری', 'شمیرانات', 'ورامین', 'شهریار', 'اسلامشهر', 'رباط کریم',
  'پاکدشت', 'فیروزکوه', 'قدس', 'ملارد', 'پیشوا', 'بهارستان', 'پردیس', 'قرچک',
];

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

// ---------------------------------------------------------------------------------------------
// Harness helpers — same semantics as v030c.mjs / full-stack.mjs, re-implemented so this file stands
// alone.
// ---------------------------------------------------------------------------------------------
const fa = (value) => String(value).replace(/\d/g, (digit) => FA_DIGITS[Number(digit)]);

function buildSignedInitData(user) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `e2e-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);

  const dataCheckString = [...pairs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const params = new URLSearchParams();
  for (const [key, value] of pairs.entries()) {
    params.set(key, value);
  }
  params.set('hash', hash);
  return params.toString();
}

/** One HTTP round-trip; never throws on a non-2xx — the caller asserts the status it expects. */
async function request(path, options = {}) {
  const { method = 'GET', token, body, headers = {}, idempotencyKey } = options;
  const init = { method, headers: { ...headers } };

  if (token) {
    init.headers.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    init.headers['Idempotency-Key'] = idempotencyKey;
  }
  if (body !== undefined) {
    init.headers['Content-Type'] = init.headers['Content-Type'] ?? 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  // A 503 from the compose stack's `api_limit` zone is an artefact of the local proxy, not an answer
  // from the product; a bounded retry keeps the assertion honest (a real 503 still surfaces).
  let response;
  for (let attempt = 0; ; attempt += 1) {
    response = await fetch(`${BASE_URL}${path}`, init);
    if (response.status !== 503 || attempt >= 4) break;
    await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, json, text, headers: response.headers };
}

let checks = 0;

function eq(actual, expected, label) {
  checks += 1;
  assert.deepEqual(
    actual,
    expected,
    `${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`,
  );
}

function ok(condition, label, evidence) {
  checks += 1;
  assert.ok(condition, `${label}${evidence ? `\n  evidence: ${evidence}` : ''}`);
}

function expectStatus(response, expected, label) {
  checks += 1;
  assert.equal(
    response.status,
    expected,
    `${label}\n  expected HTTP ${expected}, got ${response.status}\n  body: ${response.text.slice(0, 1500)}`,
  );
}

function expectCode(response, expected, label) {
  checks += 1;
  assert.equal(
    response.json?.code,
    expected,
    `${label}\n  expected code '${expected}', got '${response.json?.code}'\n  body: ${response.text.slice(0, 1500)}`,
  );
}

function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

async function pollUntil(predicate, label, timeoutMs = 10_000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`${label}: condition not met within ${timeoutMs}ms`);
}

const sorted = (values) => [...values].sort();
const step = (label) => console.log(`[V035A] ${label}`);

// ---------------------------------------------------------------------------------------------
// Domain helpers
// ---------------------------------------------------------------------------------------------

async function login(initData) {
  const response = await request('/api/v1/auth/telegram', { method: 'POST', body: { initData } });
  expectStatus(response, 200, 'POST /auth/telegram');
  return response.json.accessToken;
}

async function createShop(token, name, slug) {
  const response = await request('/api/v1/merchants', {
    method: 'POST',
    token,
    body: { name, slug, defaultLanguage: 'fa', currency: 'IRR' },
  });
  expectStatus(response, 201, `POST /merchants (${slug})`);
  return response.json;
}

async function switchTenant(token, tenantId) {
  const response = await request('/api/v1/auth/switch-tenant', { method: 'POST', token, body: { tenantId } });
  expectStatus(response, 200, 'POST /auth/switch-tenant');
  return response.json.accessToken;
}

// v0.11.0 PR-2: the legacy tenant category tree is gone from the product flow. Products are linked
// to shared global taxonomy leaves (`globalCategoryId`) and the merchant order filter offers the
// storefront's leaf chips (only leaves that carry at least one active product).
async function taxonomyLeaves(token) {
  const response = await request('/api/v1/taxonomy/leaves?search=', { token });
  expectStatus(response, 200, 'GET /taxonomy/leaves');
  return response.json;
}

function leafBySlug(leaves, slug) {
  const leaf = leaves.find((row) => row.slug === slug);
  if (!leaf) {
    throw new Error(`seeded taxonomy leaf '${slug}' must exist`);
  }
  return leaf;
}

async function createProduct(token, body) {
  const response = await request('/api/v1/merchant/products', { method: 'POST', token, body });
  expectStatus(response, 201, `POST /merchant/products (${body.name})`);
  return response.json;
}

async function createShippingMethod(token) {
  const response = await request('/api/v1/merchant/shipping-methods', {
    method: 'POST',
    token,
    body: {
      name: SHIPPING_NAME,
      description: null,
      price: SHIPPING_PRICE,
      freeAboveAmount: null,
      isPayAtDestination: false,
      requiresAddress: true,
      estimatedDaysText: '۲ روز',
      sortOrder: 0,
      isActive: true,
    },
  });
  expectStatus(response, 201, 'POST /merchant/shipping-methods');
  return response.json;
}

async function createAddress(token, shopSlug, body) {
  const response = await request(`/api/v1/storefront/${shopSlug}/addresses`, { method: 'POST', token, body });
  expectStatus(response, 201, `POST /storefront/${shopSlug}/addresses (${body.city})`);
  return response.json;
}

async function placeOrder({ token, shopSlug, items, addressId, shippingMethodId }) {
  const response = await request(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    token,
    idempotencyKey: `v035a-${crypto.randomUUID()}`,
    body: { items, addressId, shippingMethodId, paymentMethod: 'PayOnDelivery', phone: '+989123456789' },
  });
  expectStatus(response, 201, `POST /storefront/${shopSlug}/orders`);
  return response.json;
}

async function getMerchantOrder(token, orderId) {
  const response = await request(`/api/v1/merchant/orders/${orderId}`, { token });
  expectStatus(response, 200, `GET /merchant/orders/${orderId}`);
  return response.json;
}

// ---------------------------------------------------------------------------------------------
// Picker helpers — the combobox contract (ADR-0016 / `shared/ui/searchable-combobox.tsx`):
// the input is `#<id>` (readOnly until tapped, role="combobox"), the popup is `#<id>-listbox`, and each
// row is `li[role="option"]` whose label is the first `span` of the row's first `span`.
// ---------------------------------------------------------------------------------------------

async function openPicker(page, id) {
  await page.locator(`#${id}`).click();
  await page.locator(`#${id}-listbox`).waitFor({ state: 'visible', timeout: 10_000 });
  // The input is readOnly until the tap flips `editing`; typing before that re-render is swallowed.
  await pollUntil(
    async () => (await page.locator(`#${id}`).getAttribute('readonly')) === null,
    `#${id} must become editable on tap`,
    5_000,
  );
}

async function optionLabels(page, id) {
  return page.locator(`#${id}-listbox li[role="option"]`).evaluateAll((nodes) =>
    nodes.map((node) => (node.querySelector(':scope > span > span')?.textContent ?? '').trim()),
  );
}

async function chooseOption(page, id, label) {
  const labels = await optionLabels(page, id);
  const index = labels.indexOf(label);
  if (index < 0) {
    throw new Error(`#${id}: option '${label}' not offered. Offered: ${JSON.stringify(labels)}`);
  }
  await page.locator(`#${id}-listbox li[role="option"]`).nth(index).click();
}

/** Types into an open picker. `text` is typed verbatim (Arabic yeh/kaf included, never normalised). */
async function typeInPicker(page, id, text) {
  await page.locator(`#${id}`).pressSequentially(text);
}

async function closePicker(page, id) {
  // Escape is only the picker's to consume while its listbox is open — otherwise the same keystroke
  // reaches the sheet's overlay arbiter and closes the whole dialog.
  if ((await page.locator(`#${id}-listbox`).count()) === 0) {
    return;
  }
  await page.keyboard.press('Escape');
  await pollUntil(
    async () => (await page.locator(`#${id}-listbox`).count()) === 0,
    `#${id} listbox must close on Escape`,
    5_000,
  );
}

// ---------------------------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------------------------

/** A browser context that looks like the Telegram WebView (mocked initData, no real bootstrap). */
async function telegramContext(browser, initData) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  );
  await context.addInitScript((rawInitData) => {
    window.Telegram = {
      WebApp: { initData: rawInitData, colorScheme: 'light', ready: () => {}, expand: () => {} },
    };
  }, initData);
  return context;
}

/** A plain browser: no WebApp, no initData — the visitor ADR-0015 §4 is written for. */
async function anonymousContext(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  );
  return context;
}

function watchFailures(page) {
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error' || message.text().includes('Failed to load resource')) {
      return;
    }
    if (message.location()?.url?.startsWith(BASE_URL)) {
      consoleErrors.push(message.text());
    }
  });
  return { pageErrors, consoleErrors };
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------
async function main() {
  // --- 0. Seed one shop with a two-level category tree, three products, shipping, customer, order ---
  // Fresh Telegram identities per run: the web build takes the /auth shop-picker path otherwise, and
  // this spec wants the straight-to-dashboard path a single-shop merchant gets.
  const runId = crypto.randomInt(100_000, 899_999);
  const merchantUser = { id: 5_000_000 + runId, first_name: 'مرجان', username: `v035a_merchant`, language_code: 'fa' };
  const customerUser = { id: 6_000_000 + runId, first_name: 'نگار', username: `v035a_customer`, language_code: 'fa' };
  const merchantInitData = buildSignedInitData(merchantUser);
  const customerInitData = buildSignedInitData(customerUser);

  const merchantToken0 = await login(merchantInitData);
  const shopSlug = `v035a-${crypto.randomBytes(3).toString('hex')}`;
  const shop = await createShop(merchantToken0, SHOP_NAME, shopSlug);
  const token = await switchTenant(merchantToken0, shop.id);

  const leaves = await taxonomyLeaves(token);
  const coffeeLeaf = leafBySlug(leaves, 'coffee-beans');
  const teaLeaf = leafBySlug(leaves, 'tea-herbal');
  const groceryLeaf = leafBySlug(leaves, 'grocery-staples');

  const espresso = await createProduct(token, {
    globalCategoryId: coffeeLeaf.id,
    name: PRODUCT_COFFEE,
    nameEn: 'Espresso',
    description: 'دانه تازه برشته‌شده',
    price: 150_000,
    stock: 20,
    isActive: true,
  });
  const greenTea = await createProduct(token, {
    globalCategoryId: teaLeaf.id,
    name: PRODUCT_TEA,
    nameEn: 'Green tea',
    description: 'برگ سبز',
    price: 80_000,
    stock: 15,
    isActive: true,
  });
  await createProduct(token, {
    globalCategoryId: groceryLeaf.id,
    name: PRODUCT_GROCERY,
    nameEn: 'Iranian rice',
    description: 'هاشمی',
    price: 450_000,
    stock: 10,
    isActive: true,
  });

  const shipping = await createShippingMethod(token);
  const customerToken = await login(customerInitData);
  const seedAddress = await createAddress(customerToken, shopSlug, {
    title: 'خانه',
    recipientName: CUSTOMER_NAME,
    phone: CUSTOMER_PHONE,
    province: SEED_PROVINCE,
    city: SEED_CITY,
    addressLine: ADDRESS_LINE,
    isDefault: true,
  });
  const order = await placeOrder({
    token: customerToken,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: seedAddress.id,
    shippingMethodId: shipping.id,
  });
  const orderDetail = await getMerchantOrder(token, order.id);
  step(`0/5 Seeded ${SHOP_NAME} (${shopSlug}), 4 categories, 3 products, 1 order #${orderDetail.orderNumber}.`);

  // The flag starts closed (database default) — that is the baseline block 4 depends on.
  const shopBefore = await request('/api/v1/merchant/shop', { token });
  expectStatus(shopBefore, 200, 'GET /merchant/shop (baseline)');
  eq(shopBefore.json.allowPublicWebCatalog, false, 'A new shop must start with the public web catalog closed');

  // -------------------------------------------------------------------------------------------
  // Block 1 — address cascade: province narrows the cities, both survive save + reopen + a server read
  // -------------------------------------------------------------------------------------------
  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
  const failures = [];
  try {
    const customerContext = await telegramContext(browser, customerInitData);
    const page = await customerContext.newPage();
    const customerWatch = watchFailures(page);

    // The cart page renders nothing without a line, and a line can only be added through the PDP.
    await page.goto(`${BASE_URL}/s/${shopSlug}/products/${espresso.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'افزودن به سبد', exact: true }).first().click({ timeout: 20_000 });

    await page.goto(`${BASE_URL}/s/${shopSlug}/cart`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'آدرس تحویل' }).waitFor({ timeout: 30_000 });
    ok(
      (await page.locator('[data-testid="cart-line"]').count()) === 1,
      'The seeded product must be in the cart',
    );

    await page.getByRole('button', { name: 'افزودن آدرس جدید', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'افزودن آدرس جدید' });
    await addDialog.waitFor({ timeout: 10_000 });
    ok(await addDialog.isVisible(), 'The address form must open as a titled dialog');

    // 1a. No province ⇒ the city picker is inert and says why.
    ok(await page.locator('#addr-city').isDisabled(), 'The city picker must be disabled before a province is picked');

    await page.locator('#addr-recipient').fill(UI_RECIPIENT);
    await page.locator('#addr-line').fill(UI_ADDRESS_LINE);

    // 1b. The province list is the shared dataset, not this shop's order facets.
    await openPicker(page, 'addr-province');
    const provinceLabels = await optionLabels(page, 'addr-province');
    eq(provinceLabels.length, 31, 'The province picker must offer all 31 provinces');
    ok(provinceLabels.includes(UI_PROVINCE), 'The province picker must offer تهران', `first: ${provinceLabels[0]}`);
    await chooseOption(page, 'addr-province', UI_PROVINCE);
    await pollUntil(
      async () => (await page.locator('#addr-province').inputValue()) === UI_PROVINCE,
      'The province picker must show the chosen province',
      5_000,
    );

    // 1c. City is now enabled and holds exactly that province's counties — the cascade under test.
    ok(await page.locator('#addr-city').isEnabled(), 'The city picker must enable once a province is picked');
    await openPicker(page, 'addr-city');
    const cityLabels = await optionLabels(page, 'addr-city');
    eq(sorted(cityLabels), sorted(TEHRAN_COUNTIES), 'The city picker must offer exactly Tehran province’s counties');
    ok(!cityLabels.includes('کرج'), 'A province’s county list must never leak another province (کرج belongs to البرز)');

    // 1d. Persian search normalisation: Arabic yeh (U+064A) must find the Persian spelling.
    await typeInPicker(page, 'addr-city', 'ورامين');
    await pollUntil(
      async () => JSON.stringify(await optionLabels(page, 'addr-city')) === JSON.stringify([UI_CITY]),
      'Typing «ورامين» (Arabic yeh) must narrow the list to «ورامین»',
      5_000,
    );
    await chooseOption(page, 'addr-city', UI_CITY);
    await pollUntil(
      async () => (await page.locator('#addr-city').inputValue()) === UI_CITY,
      'The city picker must show the chosen city',
      5_000,
    );
    await closePicker(page, 'addr-city');

    await addDialog.getByRole('button', { name: 'ذخیره', exact: true }).click();
    await pollUntil(async () => (await addDialog.count()) === 0, 'The address dialog must close on save', 15_000);

    // 1e. The list row and the server both carry the picked pair.
    await pollUntil(
      async () => (await page.getByText(`${UI_PROVINCE}، ${UI_CITY}`).count()) > 0,
      'The saved address row must render the picked province/city',
      10_000,
    );
    const addressesResponse = await request(`/api/v1/storefront/${shopSlug}/addresses`, { token: customerToken });
    expectStatus(addressesResponse, 200, 'GET /storefront/{slug}/addresses');
    const savedAddress = addressesResponse.json.find((entry) => entry.city === UI_CITY);
    ok(Boolean(savedAddress), 'The address created through the pickers must be persisted', JSON.stringify(addressesResponse.json));
    if (savedAddress) {
      eq(savedAddress.province, UI_PROVINCE, 'The persisted province must be the picked one');
      eq(savedAddress.recipientName, UI_RECIPIENT, 'The persisted recipient must be the typed one');
    }

    // 1f. Reopen the same address: both pickers must be re-hydrated from the stored values.
    const editIndex = await page.evaluate((needle) => {
      const buttons = Array.from(document.querySelectorAll('button[aria-label="ویرایش"]'));
      return buttons.findIndex((button) => {
        const row = button.closest('div.rounded-control') ?? button.parentElement?.parentElement;
        return (row?.textContent ?? '').includes(needle);
      });
    }, UI_RECIPIENT);
    ok(editIndex >= 0, 'The saved address row must expose an edit control');
    await page.getByRole('button', { name: 'ویرایش', exact: true }).nth(editIndex).click();

    const editDialog = page.getByRole('dialog', { name: 'ویرایش آدرس' });
    await editDialog.waitFor({ timeout: 10_000 });
    await pollUntil(
      async () => (await page.locator('#addr-province').inputValue()) === UI_PROVINCE,
      'Reopening must re-hydrate the province picker',
      10_000,
    );
    eq(await page.locator('#addr-city').inputValue(), UI_CITY, 'Reopening must re-hydrate the city picker');
    eq(await page.locator('#addr-recipient').inputValue(), UI_RECIPIENT, 'Reopening must re-hydrate the recipient');

    await editDialog.getByRole('button', { name: 'انصراف', exact: true }).click();
    await pollUntil(async () => (await editDialog.count()) === 0, 'The edit dialog must close on cancel', 10_000);

    eq(customerWatch.pageErrors, [], 'The storefront cart page must not raise a page error');
    eq(customerWatch.consoleErrors, [], 'The storefront cart page must not log a console error');
    await customerContext.close();
    step('1/5 Address cascade: province «تهران» → 16 counties → «ورامین» (Arabic-yeh search), saved and re-hydrated.');

    // -----------------------------------------------------------------------------------------
    // Block 2 — merchant order filters: category → product subtree, and the same normalisation
    // -----------------------------------------------------------------------------------------
    const merchantContext = await telegramContext(browser, merchantInitData);
    const merchantPage = await merchantContext.newPage();
    const merchantWatch = watchFailures(merchantPage);

    await merchantPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await merchantPage.waitForURL(/\/auth$|\/merchant$/, { timeout: 30_000 });
    if (new URL(merchantPage.url()).pathname === '/auth') {
      // More than one shop on this Telegram identity: the dashboard is reached through the picker.
      await merchantPage.getByRole('button').filter({ hasText: shopSlug }).first().click();
    }
    await merchantPage.waitForURL('**/merchant', { timeout: 30_000 });
    await merchantPage.goto(`${BASE_URL}/merchant/orders`, { waitUntil: 'networkidle' });
    await merchantPage.locator('[id^="orders-row-"]').first().waitFor({ timeout: 30_000 });

    await merchantPage.getByRole('button', { name: 'فیلترها', exact: true }).click();
    const filterDialog = merchantPage.getByRole('dialog', { name: 'فیلترها', exact: true });
    await filterDialog.waitFor({ timeout: 10_000 });
    await merchantPage.locator('#orders-filter-category').waitFor({ timeout: 10_000 });

    // 2a. §4.4 — the filter offers the storefront's leaf chips: exactly the leaves that carry an
    // active product, never the depth-1 root headers.
    await openPicker(merchantPage, 'orders-filter-category');
    const chipLabels = await optionLabels(merchantPage, 'orders-filter-category');
    eq(
      sorted(chipLabels),
      sorted([LEAF_COFFEE_LABEL, LEAF_TEA_LABEL, LEAF_GROCERY_LABEL]),
      'The category picker must offer the shop leaf chips that hold an active product',
    );
    await chooseOption(merchantPage, 'orders-filter-category', LEAF_COFFEE_LABEL);
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-category').inputValue()) === LEAF_COFFEE_LABEL,
      'The category picker must show the chosen leaf',
      5_000,
    );

    // 2b. §4.4 — the client keeps no membership rule of its own: every product of the page stays
    // offered, the server does the leaf filtering.
    await openPicker(merchantPage, 'orders-filter-product');
    const allProductLabels = await optionLabels(merchantPage, 'orders-filter-product');
    eq(
      sorted(allProductLabels),
      sorted([PRODUCT_COFFEE, PRODUCT_TEA, PRODUCT_GROCERY]),
      'Every product of the page must stay selectable — the server filters by leaf',
    );
    await chooseOption(merchantPage, 'orders-filter-product', PRODUCT_COFFEE);
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-product').inputValue()) === PRODUCT_COFFEE,
      'The product picker must show the chosen product',
      5_000,
    );

    // 2c. Changing the leaf keeps the chosen product (no client-side eviction).
    await openPicker(merchantPage, 'orders-filter-category');
    await chooseOption(merchantPage, 'orders-filter-category', LEAF_TEA_LABEL);
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-category').inputValue()) === LEAF_TEA_LABEL,
      'The category picker must show the second leaf',
      5_000,
    );
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-product').inputValue()) === PRODUCT_COFFEE,
      'Changing the leaf must not evict a product the server may still match',
      5_000,
    );
    await closePicker(merchantPage, 'orders-filter-product');
    await closePicker(merchantPage, 'orders-filter-category');

    // 2d. Same normalisation in the filter sheet: Arabic kaf (U+0643) must find the Persian city.
    await openPicker(merchantPage, 'orders-filter-city');
    await typeInPicker(merchantPage, 'orders-filter-city', 'كرج');
    await pollUntil(
      async () => JSON.stringify(await optionLabels(merchantPage, 'orders-filter-city')) === JSON.stringify(['کرج']),
      'Typing «كرج» (Arabic kaf) must narrow the city list to «کرج»',
      5_000,
    );
    await chooseOption(merchantPage, 'orders-filter-city', 'کرج');
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-city').inputValue()) === 'کرج',
      'The city filter must show the chosen city',
      5_000,
    );
    await merchantPage.locator('#orders-filter-city').click();
    await merchantPage.getByRole('button', { name: 'پاک کردن شهر' }).click();
    await pollUntil(
      async () => (await merchantPage.locator('#orders-filter-city').inputValue()) === '',
      'The city filter must clear from its own clear control',
      5_000,
    );

    await filterDialog.getByRole('button', { name: 'اعمال فیلتر', exact: true }).click();
    await pollUntil(async () => (await filterDialog.count()) === 0, 'The filter sheet must close on apply', 10_000);

    eq(merchantWatch.pageErrors, [], 'The merchant orders page must not raise a page error');
    eq(merchantWatch.consoleErrors, [], 'The merchant orders page must not log a console error');
    await merchantContext.close();
    step('2/5 Filter chips: leaf chips only; every product stays offered; «كرج» finds «کرج».');

    // -----------------------------------------------------------------------------------------
    // Block 3 — print document: merchant creates it, a plain HTTP client downloads it
    // -----------------------------------------------------------------------------------------
    const printResponse = await request('/api/v1/merchant/orders/print-document', {
      method: 'POST',
      token,
      body: { orderIds: [order.id], docType: 'invoice', paperSize: 'a4', lang: 'fa' },
    });
    expectStatus(printResponse, 201, 'POST /merchant/orders/print-document');
    const printDocument = printResponse.json;
    eq(Object.keys(printDocument).sort(), ['downloadUrl', 'expiresAt', 'fileName'].sort(), 'The 201 body must be the capability triple');
    ok(
      printDocument.downloadUrl.startsWith(`${BASE_URL}/api/v1/public/print-downloads/`),
      'The download URL must be absolute and on the public print route',
      printDocument.downloadUrl,
    );
    ok(
      /^invoice-\d{8}-\d{6}-[0-9a-f]{8}\.html$/.test(printDocument.fileName),
      'The file name must be server-generated, ASCII and dated',
      printDocument.fileName,
    );
    const expiresInMs = Date.parse(printDocument.expiresAt) - Date.now();
    ok(
      expiresInMs > 60_000 && expiresInMs <= 5 * 60_000 + 5_000,
      'The capability URL must expire in about five minutes',
      `expiresInMs=${expiresInMs}`,
    );

    // 3a. No Authorization header at all: the token is the capability.
    const downloadResponse = await fetch(printDocument.downloadUrl);
    const downloadBody = await downloadResponse.text();
    checks += 1;
    assert.equal(
      downloadResponse.status,
      200,
      `GET ${printDocument.downloadUrl}\n  expected HTTP 200, got ${downloadResponse.status}\n  body: ${downloadBody.slice(0, 500)}`,
    );
    const downloadHeaders = downloadResponse.headers;
    eq(downloadHeaders.get('content-type'), 'text/html; charset=utf-8', 'The document must be served as UTF-8 HTML');
    ok(
      (downloadHeaders.get('content-disposition') ?? '').startsWith('attachment;'),
      'The response must be an attachment download',
      downloadHeaders.get('content-disposition') ?? '(missing)',
    );
    ok(
      (downloadHeaders.get('content-disposition') ?? '').includes(printDocument.fileName),
      'The attachment name must be the one the API returned',
      downloadHeaders.get('content-disposition') ?? '(missing)',
    );
    ok(
      (downloadHeaders.get('cache-control') ?? '').includes('no-store'),
      'A capability document must never be cached',
      downloadHeaders.get('cache-control') ?? '(missing)',
    );
    ok(
      (downloadHeaders.get('content-security-policy') ?? '').includes('sandbox'),
      'The document must be sandboxed',
      downloadHeaders.get('content-security-policy') ?? '(missing)',
    );
    const nosniffTokens = (downloadHeaders.get('x-content-type-options') ?? '')
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean);
    ok(
      nosniffTokens.length > 0 && nosniffTokens.every((token) => token === 'nosniff'),
      'The document must be nosniff (the proxy may repeat the header the API already sets)',
      nosniffTokens.join('|'),
    );

    // 3b. The body is a real self-contained document with the shop/order markers.
    ok(downloadBody.startsWith('<!doctype html>'), 'The body must be a complete HTML document', downloadBody.slice(0, 40));
    ok(downloadBody.includes(`lang="fa"`) && downloadBody.includes('dir="rtl"'), 'The Persian document must be rtl');
    ok(downloadBody.includes(SHOP_NAME), 'The document must carry the shop name');
    ok(downloadBody.includes('فاکتور فروش'), 'The document must be titled as an invoice');
    ok(downloadBody.includes(`#${orderDetail.orderNumber}`), 'The document must carry the order number');
    ok(downloadBody.includes(PRODUCT_COFFEE), 'The document must list the ordered product');
    ok(!downloadBody.includes('<script'), 'The document must not carry a script element');

    // 3c. A token that never existed is a 404 with the masked code — and a garbage token costs nothing.
    const garbageToken = crypto.randomBytes(32).toString('base64url');
    const garbageResponse = await request(`/api/v1/public/print-downloads/${garbageToken}`);
    expectStatus(garbageResponse, 404, 'GET /public/print-downloads/{unknown well-formed token}');
    expectCode(garbageResponse, 'print_download_not_found', 'An unknown token must answer the masked code');

    const malformedResponse = await request('/api/v1/public/print-downloads/not-a-token');
    expectStatus(malformedResponse, 404, 'GET /public/print-downloads/not-a-token');
    expectCode(malformedResponse, 'print_download_not_found', 'A malformed token must answer the same masked code');
    step('3/5 Print document: 201 capability, anonymous 200 download, 404 for unknown/malformed tokens.');

    // -----------------------------------------------------------------------------------------
    // Block 4 — public web catalog: anonymous browser served while the flag is on, refused once off
    // -----------------------------------------------------------------------------------------
    const gateProbe = await request(`/api/v1/storefront/${shopSlug}`);
    if (gateProbe.status !== 401) {
      throw new Error(
        `Block 4 needs a stack with APP_ENFORCE_TMA_ONLY=true: an anonymous GET /api/v1/storefront/${shopSlug} ` +
          `answered HTTP ${gateProbe.status} instead of 401. Body: ${gateProbe.text.slice(0, 300)}`,
      );
    }
    expectCode(gateProbe, 'telegram_auth_required', 'With the flag off, an anonymous storefront read must be refused');

    const enableResponse = await request('/api/v1/merchant/shop', {
      method: 'PATCH',
      token,
      body: { allowPublicWebCatalog: true },
    });
    expectStatus(enableResponse, 200, 'PATCH /merchant/shop (allowPublicWebCatalog=true)');
    eq(enableResponse.json.allowPublicWebCatalog, true, 'The PATCH must echo the new flag');

    // The gate memoises the answer for 60 s in both directions (ADR-0015 §4): the baseline 401 above
    // must still be fresh, so the opened gate can take up to a cache lifetime to appear.
    const openedAt = Date.now();
    await pollUntil(
      async () => (await request(`/api/v1/storefront/${shopSlug}`)).status === 200,
      'The public gate must open within one cache lifetime (60 s) of the flag being turned on',
      90_000,
      2_000,
    );
    const openedAfterMs = Date.now() - openedAt;
    expectStatus(
      await request(`/api/v1/storefront/${shopSlug}`),
      200,
      'GET /storefront/{slug} after the flag is turned on',
    );

    const anonContext = await anonymousContext(browser);
    const anonPage = await anonContext.newPage();
    const storefrontResponses = [];
    anonPage.on('response', (response) => {
      const url = response.url();
      if (url.includes('/api/v1/storefront/')) {
        storefrontResponses.push({ url: url.replace(BASE_URL, ''), status: response.status() });
      }
    });

    await anonPage.goto(`${BASE_URL}/s/${shopSlug}`, { waitUntil: 'networkidle' });
    await anonPage.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 30_000 });

    // 4a. The catalogue renders, nothing 401s, and the buy action is the Telegram deep link.
    await anonPage.locator('[data-testid="storefront-web-banner"]').waitFor({ timeout: 15_000 });
    ok(
      (await anonPage.getByText(SHOP_NAME).count()) > 0,
      'The public catalogue must render the shop identity',
    );
    ok(
      storefrontResponses.length > 0 && storefrontResponses.every((entry) => entry.status !== 401),
      'No storefront read may answer 401 while the flag is on',
      JSON.stringify(storefrontResponses),
    );
    const catalogueCta = anonPage.getByRole('link', { name: `ثبت سفارش در تلگرام ${PRODUCT_COFFEE}` });
    await catalogueCta.waitFor({ timeout: 15_000 });
    ok(
      ((await catalogueCta.getAttribute('href')) ?? '').includes('t.me/'),
      'The product CTA must be the Telegram deep link',
      (await catalogueCta.getAttribute('href')) ?? '(no href)',
    );
    ok(
      (await anonPage
        .getByRole('heading', { name: 'برای ادامه، مینی‌اپ را در تلگرام باز کنید' })
        .count()) === 0,
      'A served catalogue must not show the lock screen',
    );

    await anonPage.goto(`${BASE_URL}/s/${shopSlug}/products/${espresso.id}`, { waitUntil: 'networkidle' });
    const pdpCta = anonPage.locator('[data-testid="product-order-telegram"]');
    await pdpCta.waitFor({ timeout: 20_000 });
    ok(
      ((await pdpCta.getAttribute('href')) ?? '').includes('t.me/'),
      'The PDP buy action must be the Telegram deep link',
      (await pdpCta.getAttribute('href')) ?? '(no href)',
    );
    ok(
      storefrontResponses.every((entry) => entry.status !== 401),
      'The PDP reads must also be served to a browser visitor',
      JSON.stringify(storefrontResponses),
    );

    // 4b. Flip the flag off: the cached "allowed" answer may live up to 60 s, then the gate closes.
    const disableResponse = await request('/api/v1/merchant/shop', {
      method: 'PATCH',
      token,
      body: { allowPublicWebCatalog: false },
    });
    expectStatus(disableResponse, 200, 'PATCH /merchant/shop (allowPublicWebCatalog=false)');
    eq(disableResponse.json.allowPublicWebCatalog, false, 'The PATCH must echo the closed flag');

    const closedAt = Date.now();
    await pollUntil(
      async () => (await request(`/api/v1/storefront/${shopSlug}`)).status === 401,
      'The public gate must close within one cache lifetime (60 s) of the flag being turned off',
      90_000,
    );
    const closedAfterMs = Date.now() - closedAt;
    const afterClose = await request(`/api/v1/storefront/${shopSlug}`);
    expectStatus(afterClose, 401, 'GET /storefront/{slug} after the flag is turned off');
    expectCode(afterClose, 'telegram_auth_required', 'The closed gate must answer the documented code');

    // 4c. The same browser visitor now gets the lock screen instead of the catalogue.
    await anonPage.goto(`${BASE_URL}/s/${shopSlug}`, { waitUntil: 'networkidle' });
    await anonPage
      .getByRole('heading', { name: 'برای ادامه، مینی‌اپ را در تلگرام باز کنید' })
      .waitFor({ timeout: 30_000 });
    eq(
      await anonPage.locator('[data-testid="storefront-web-banner"]').count(),
      0,
      'A refused visitor must see no storefront chrome at all',
    );
    await anonContext.close();
    step(
      `4/5 Public catalog: opened ${openedAfterMs}ms and closed ${closedAfterMs}ms after each flag flip; lock screen restored.`,
    );

    eq(failures, [], 'The harness itself must not have collected a fatal error');
  } finally {
    await browser.close();
  }

  console.log(`[V035A] PASSED — ${checks} assertions across 4 blocks.`);
}

main().catch((error) => {
  console.error('[V035A] FAILED');
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
