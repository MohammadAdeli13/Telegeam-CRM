/**
 * v0.3.0-c — end-to-end spec: advanced order filters, bulk status, print data, print preview
 * and the coupon tag / discounted-product gates.
 *
 * Standalone entrypoint (no imports from the other e2e suites, no extra dependencies):
 *
 *     E2E_BASE_URL=http://localhost:8090 \
 *     TELEGRAM_BOT_TOKEN=000000000:local-dummy-token \
 *     node frontend/e2e/v030c.mjs
 *
 * Preconditions: a running compose stack behind the Nginx proxy (default port 8090) whose API was
 * started with the same TELEGRAM_BOT_TOKEN the spec signs initData with, and a DISPOSABLE database —
 * the spec creates two fresh tenants, seeded orders and coupons on every run.
 *
 * Scope split with the backend suites (deliberately not duplicated here):
 *   - `V030cOrdersBulkAndPrintTests.cs` shapes rows in SQL to pin exact instants / snapshots;
 *   - `CouponTagAndDiscountGatesTests.cs` pins the merchant-side coupon contract (PATCH semantics,
 *     foreign tag ids, DB-level stock columns);
 *   - this file covers the HTTP surface end to end (through Nginx) plus the rendered DOM, and only
 *     uses what a merchant or a buyer can actually do through the public API.
 *
 * Every assertion fails loudly with the request/response that produced it. The process exits
 * non-zero on the first failure.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:8090').replace(/\/$/, '');
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

assert.ok(BOT_TOKEN, 'TELEGRAM_BOT_TOKEN env var is required to sign Telegram initData.');

// ---------------------------------------------------------------------------------------------
// Fixtures seeded on every run. Persian values everywhere, because the panel under test is the
// fa/rtl surface and the filter facets are the strings the order snapshots actually carry.
// ---------------------------------------------------------------------------------------------
const SHOP_NAME = 'فروشگاه آزمایشی سی';
const SHOP_NAME_B = 'فروشگاه همسایه سی';
const SUPPORT_PHONE = '021-88776655';
const SHOP_ADDRESS = 'تهران، خیابان آزادی، پلاک ۵';
const SHIPPING_NAME = 'پست پیشتاز';
const SHIPPING_PRICE = 25_000;

const CUSTOMER_NAME = 'سارا خریدار';
const CUSTOMER_PHONE = '+989121234567';
const ADDRESS_LINE = 'خیابان ولیعصر، پلاک ۱۲';
const POSTAL_CODE = '1234567890';

const PROVINCE_TEHRAN = 'تهران';
const PROVINCE_FARS = 'فارس';
const CITY_TEHRAN = 'تهران';
const CITY_KARAJ = 'کرج';
const CITY_SHIRAZ = 'شیراز';

const PROVINCE_B = 'خراسان رضوی';
const CITY_B = 'مشهد';

const TAG_NAME = 'VIP';
const COUPON_TAGGED = 'TAG10';
const COUPON_TAGGED_VALUE = 10_000;
const COUPON_NO_DISCOUNT = 'NOSALE';
const COUPON_NO_DISCOUNT_VALUE = 5_000;
const COUPON_ANY = 'ANY5';
const COUPON_ANY_VALUE = 7_000;
const COUPON_PRINT_ORDER = 'FIXED5';
const COUPON_PRINT_ORDER_VALUE = 5_000;

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

// ---------------------------------------------------------------------------------------------
// Harness helpers — same semantics as full-stack.mjs, re-implemented so this file stands alone.
// ---------------------------------------------------------------------------------------------

/** Persian-Indic digits, the form `formatNumber(x, 'fa')` renders (aria-labels, summaries). */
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

  // The compose stack's nginx fronts the API with a small `api_limit` zone, and this spec
  // deliberately fires tight bursts (seeding a shop, then filtering/bulk/print back to back), so a
  // 503 "limiting requests" is an artefact of the local proxy, not an answer from the product. A
  // bounded retry keeps the assertions honest: a real 503 still surfaces on the last attempt.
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

/** Deep equality with the exact payload in the failure message. */
function eq(actual, expected, label) {
  checks += 1;
  assert.deepEqual(
    actual,
    expected,
    `${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`,
  );
}

/** A boolean fact, with an optional evidence string. */
function ok(condition, label, evidence) {
  checks += 1;
  assert.ok(condition, `${label}${evidence ? `\n  evidence: ${evidence}` : ''}`);
}

/** A status code assertion that always prints the body. */
function expectStatus(response, expected, label) {
  checks += 1;
  assert.equal(
    response.status,
    expected,
    `${label}\n  expected HTTP ${expected}, got ${response.status}\n  body: ${response.text.slice(0, 1500)}`,
  );
}

/** An error-code assertion on a ProblemDetails body. */
function expectCode(response, expected, label) {
  checks += 1;
  assert.equal(
    response.json?.code,
    expected,
    `${label}\n  expected code '${expected}', got '${response.json?.code}'\n  body: ${response.text.slice(0, 1500)}`,
  );
}

/** Query string from a flat object; `undefined`/`null`/`''` are dropped, everything else is kept verbatim. */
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

/** Bounded poll for DOM conditions Playwright has no built-in waiter for (e.g. a `<style>` text). */
async function pollUntil(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: condition not met within ${timeoutMs}ms`);
}

const sorted = (values) => [...values].sort();

/**
 * v0.3.5-a: `orders-filter-province` / `-city` are `SearchableCombobox`es now, not native selects.
 * The input is `#<id>` (readOnly until tapped, role="combobox"), the popup is `#<id>-listbox`, and
 * each row is `li[role="option"]` whose label is the first `span` of the row's first `span`.
 */
async function openFilterPicker(page, id) {
  await page.locator(`#${id}`).click();
  await page.locator(`#${id}-listbox`).waitFor({ state: 'visible', timeout: 10_000 });
  await pollUntil(
    async () => (await page.locator(`#${id}`).getAttribute('readonly')) === null,
    `#${id} must become editable on tap`,
  );
}

async function filterPickerLabels(page, id) {
  return page.locator(`#${id}-listbox li[role="option"]`).evaluateAll((nodes) =>
    nodes.map((node) => (node.querySelector(':scope > span > span')?.textContent ?? '').trim()),
  );
}

async function chooseFilterOption(page, id, label) {
  const labels = await filterPickerLabels(page, id);
  const index = labels.indexOf(label);
  if (index < 0) {
    throw new Error(`#${id}: option '${label}' not offered. Offered: ${JSON.stringify(labels)}`);
  }
  await page.locator(`#${id}-listbox li[role="option"]`).nth(index).click();
}
const itemIds = (response) => sorted(response.json.items.map((item) => item.id));

function step(label) {
  console.log(`[V030C] ${label}`);
}

// ---------------------------------------------------------------------------------------------
// Domain helpers
// ---------------------------------------------------------------------------------------------

async function login(initData) {
  const response = await request('/api/v1/auth/telegram', {
    method: 'POST',
    body: { initData },
  });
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
  const response = await request('/api/v1/auth/switch-tenant', {
    method: 'POST',
    token,
    body: { tenantId },
  });
  expectStatus(response, 200, 'POST /auth/switch-tenant');
  return response.json.accessToken;
}

// v0.11.0 PR-2: legacy tenant categories are gone from the product flow. The order filter that used
// to key on `categoryId` now keys on `globalCategoryId` (a shared global taxonomy leaf), so the fixture
// resolves two DISTINCT leaves and every product/order assertion below uses them.
async function findLeaf(token, slug) {
  // The search term matches TitleFa (ILIKE), not the slug, so resolve from the full leaf list.
  const response = await request('/api/v1/taxonomy/leaves?search=', { token });
  expectStatus(response, 200, 'GET /taxonomy/leaves');
  const leaf = (response.json ?? []).find((row) => row.slug === slug);
  assert.ok(leaf, `seeded taxonomy leaf ${slug} must exist`);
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
  eq(response.json.requiresAddress, true, 'A shipping method must require an address');
  return response.json;
}

async function createAddress(token, shopSlug, body) {
  const response = await request(`/api/v1/storefront/${shopSlug}/addresses`, {
    method: 'POST',
    token,
    body,
  });
  expectStatus(response, 201, `POST /storefront/${shopSlug}/addresses (${body.city})`);
  return response.json;
}

/** Places one storefront order. The stack auto-confirms, so every seeded order starts `Confirmed`. */
async function placeOrder({ token, shopSlug, items, addressId, shippingMethodId, couponCode }) {
  const response = await request(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    token,
    idempotencyKey: `v030c-${crypto.randomUUID()}`,
    body: {
      items,
      addressId,
      shippingMethodId,
      paymentMethod: 'PayOnDelivery',
      phone: '+989123456789',
      ...(couponCode ? { couponCode } : {}),
    },
  });
  expectStatus(response, 201, `POST /storefront/${shopSlug}/orders (${JSON.stringify(items)})`);
  return response.json;
}

async function listOrders(token, params = {}) {
  return request(`/api/v1/merchant/orders${qs({ pageSize: 100, ...params })}`, { token });
}

async function getOrder(token, orderId) {
  const response = await request(`/api/v1/merchant/orders/${orderId}`, { token });
  expectStatus(response, 200, `GET /merchant/orders/${orderId}`);
  return response.json;
}

async function getProduct(token, productId) {
  const response = await request(`/api/v1/merchant/products/${productId}`, { token });
  expectStatus(response, 200, `GET /merchant/products/${productId}`);
  return response.json;
}

async function getStockHistory(token, productId, params = {}) {
  const response = await request(
    `/api/v1/merchant/products/${productId}/stock-history${qs({ pageSize: 50, filter: 'orders', ...params })}`,
    { token },
  );
  expectStatus(response, 200, `GET /merchant/products/${productId}/stock-history`);
  return response.json;
}

async function transitionOrder(token, orderId, body, label) {
  const response = await request(`/api/v1/merchant/orders/${orderId}/status`, {
    method: 'PATCH',
    token,
    body,
  });
  expectStatus(response, 200, `PATCH /merchant/orders/${orderId}/status (${label})`);
  return response.json;
}

async function bulkStatus(token, body) {
  return request('/api/v1/merchant/orders/bulk-status', { method: 'POST', token, body });
}

async function printData(token, orderIds) {
  return request('/api/v1/merchant/orders/print-data', {
    method: 'POST',
    token,
    body: { orderIds },
  });
}

async function previewCoupon({ token, shopSlug, code, items, shippingMethodId }) {
  return request(`/api/v1/storefront/${shopSlug}/coupons/validate`, {
    method: 'POST',
    token,
    body: { code, items, shippingMethodId },
  });
}

// ---------------------------------------------------------------------------------------------
// Spec
// ---------------------------------------------------------------------------------------------

async function run() {
  console.log(`[V030C] Running v0.3.0-c end-to-end spec against ${BASE_URL}`);

  // 0. Health gate — fail before seeding anything if the stack is not the one we expect.
  const health = await request('/api/v1/health');
  expectStatus(health, 200, 'GET /api/v1/health');
  eq(health.json.status, 'healthy', 'The API must report a healthy status');
  eq(health.json.database, 'up', 'The API must reach PostgreSQL');
  step('0/6 Health check passed.');

  // -------------------------------------------------------------------------------------------
  // Seed two independent tenants. Tenant B exists only to prove that no A-scoped read or write
  // can reach B's orders (filters, bulk status, print data).
  // -------------------------------------------------------------------------------------------
  const runUid = 700_000 + Math.floor(Math.random() * 200_000);
  const merchantUserA = {
    id: runUid,
    first_name: 'نیکا',
    last_name: 'فروشنده',
    language_code: 'fa',
    username: `nikac${runUid}`,
  };
  const customerUserA = {
    id: runUid + 1,
    first_name: 'سارا',
    last_name: 'خریدار',
    language_code: 'fa',
    username: `sara${runUid}`,
  };
  const merchantUserB = {
    id: runUid + 2,
    first_name: 'بهرام',
    last_name: 'همسایه',
    language_code: 'fa',
    username: `bahram${runUid}`,
  };
  const customerUserB = {
    id: runUid + 3,
    first_name: 'رضا',
    last_name: 'مشهدی',
    language_code: 'fa',
    username: `reza${runUid}`,
  };

  const merchantInitDataA = buildSignedInitData(merchantUserA);
  const customerInitDataA = buildSignedInitData(customerUserA);
  const customerInitDataB = buildSignedInitData(customerUserB);

  // --- Tenant A: shop, settings, catalogue, shipping, coupons, customer, addresses ------------
  const merchantTokenA0 = await login(merchantInitDataA);
  const shopSlug = `v030c-a-${crypto.randomBytes(3).toString('hex')}`;
  const shopA = await createShop(merchantTokenA0, SHOP_NAME, shopSlug);
  const tokenA = await switchTenant(merchantTokenA0, shopA.id);

  const settings = await request('/api/v1/merchant/settings', {
    method: 'PUT',
    token: tokenA,
    body: {
      settings: [
        // Values are JSON documents, not raw strings: the endpoint validates each one with
        // JSON.parse, so a bare phone number is rejected 400 validation_failed.
        { key: 'support_phone', value: JSON.stringify(SUPPORT_PHONE) },
        { key: 'shop_address', value: JSON.stringify(SHOP_ADDRESS) },
      ],
    },
  });
  expectStatus(settings, 200, 'PUT /merchant/settings (support_phone + shop_address)');
  const settingKeys = sorted(settings.json.map((row) => row.key));
  eq(settingKeys, sorted(['shop_address', 'support_phone']), 'The shop settings set must round-trip');

  const allLeavesA = (await request('/api/v1/taxonomy/leaves?search=', { token: tokenA })).json;
  assert.ok(Array.isArray(allLeavesA) && allLeavesA.length >= 2, 'the seed must ship at least two leaves');
  const categoryDrinks = await findLeaf(tokenA, allLeavesA[0].slug);
  const categoryBeans = await findLeaf(tokenA, allLeavesA[1].slug);
  assert.notEqual(categoryDrinks.id, categoryBeans.id, 'the two filter leaves must be distinct');

  const espresso = await createProduct(tokenA, {
    globalCategoryId: categoryDrinks.id,
    name: 'اسپرسو',
    nameEn: 'Espresso',
    description: 'دانه تازه برشته‌شده',
    price: 150_000,
    stock: 20,
    isActive: true,
  });
  const brazilBeans = await createProduct(tokenA, {
    globalCategoryId: categoryBeans.id,
    name: 'دانه برزیل',
    nameEn: 'Brazil beans',
    description: 'برزیل، نیمه‌شیرین',
    price: 200_000,
    stock: 10,
    isActive: true,
  });
  // Struck-through product: `(DiscountBasePrice ?? CompareAtPrice) > Price` is the storefront's
  // one definition of "discounted", so compareAtPrice is what the coupon gate keys on.
  const discountedLatte = await createProduct(tokenA, {
    globalCategoryId: categoryDrinks.id,
    name: 'لاته تخفیفی',
    nameEn: 'Discounted latte',
    description: 'حراج پایان فصل',
    price: 100_000,
    compareAtPrice: 150_000,
    stock: 10,
    isActive: true,
  });
  // Dedicated stock-return product so the cancel assertions are not coupled to other orders.
  const masalaTea = await createProduct(tokenA, {
    globalCategoryId: categoryDrinks.id,
    name: 'چای ماسالا',
    nameEn: 'Masala tea',
    description: 'ادویه‌دار',
    price: 50_000,
    stock: 5,
    isActive: true,
  });
  const shippingA = await createShippingMethod(tokenA);

  const tagResponse = await request('/api/v1/merchant/tags', {
    method: 'POST',
    token: tokenA,
    body: { name: TAG_NAME },
  });
  expectStatus(tagResponse, 201, 'POST /merchant/tags (VIP)');
  const vipTag = tagResponse.json;

  const taggedCouponResponse = await request('/api/v1/merchant/coupons', {
    method: 'POST',
    token: tokenA,
    body: {
      code: COUPON_TAGGED,
      type: 'Fixed',
      value: COUPON_TAGGED_VALUE,
      applicableTagId: vipTag.id,
    },
  });
  expectStatus(taggedCouponResponse, 201, `POST /merchant/coupons (${COUPON_TAGGED})`);
  const taggedCoupon = taggedCouponResponse.json;

  const noDiscountCouponResponse = await request('/api/v1/merchant/coupons', {
    method: 'POST',
    token: tokenA,
    body: {
      code: COUPON_NO_DISCOUNT,
      type: 'Fixed',
      value: COUPON_NO_DISCOUNT_VALUE,
      allowOnDiscountedProducts: false,
    },
  });
  expectStatus(noDiscountCouponResponse, 201, `POST /merchant/coupons (${COUPON_NO_DISCOUNT})`);
  const noDiscountCoupon = noDiscountCouponResponse.json;

  const anyCouponResponse = await request('/api/v1/merchant/coupons', {
    method: 'POST',
    token: tokenA,
    body: { code: COUPON_ANY, type: 'Fixed', value: COUPON_ANY_VALUE },
  });
  expectStatus(anyCouponResponse, 201, `POST /merchant/coupons (${COUPON_ANY})`);

  const printCouponResponse = await request('/api/v1/merchant/coupons', {
    method: 'POST',
    token: tokenA,
    body: { code: COUPON_PRINT_ORDER, type: 'Fixed', value: COUPON_PRINT_ORDER_VALUE },
  });
  expectStatus(printCouponResponse, 201, `POST /merchant/coupons (${COUPON_PRINT_ORDER})`);

  const customerTokenA = await login(customerInitDataA);
  const addressTehran = await createAddress(customerTokenA, shopSlug, {
    title: 'خانه',
    recipientName: CUSTOMER_NAME,
    phone: CUSTOMER_PHONE,
    province: PROVINCE_TEHRAN,
    city: CITY_TEHRAN,
    addressLine: ADDRESS_LINE,
    plaque: '12',
    unit: null,
    postalCode: POSTAL_CODE,
    isDefault: true,
  });
  const addressKaraj = await createAddress(customerTokenA, shopSlug, {
    title: 'دفتر',
    recipientName: CUSTOMER_NAME,
    phone: CUSTOMER_PHONE,
    province: PROVINCE_TEHRAN,
    city: CITY_KARAJ,
    addressLine: 'بلوار طالقانی، پلاک ۳',
    plaque: '3',
    unit: '2',
    postalCode: '3140000000',
    isDefault: false,
  });
  const addressShiraz = await createAddress(customerTokenA, shopSlug, {
    title: 'انبار',
    recipientName: CUSTOMER_NAME,
    phone: CUSTOMER_PHONE,
    province: PROVINCE_FARS,
    city: CITY_SHIRAZ,
    addressLine: 'بلوار زند، پلاک ۹',
    plaque: '9',
    unit: null,
    postalCode: '7140000000',
    isDefault: false,
  });

  // --- Tenant B: its own shop, catalogue, buyer and one real order ----------------------------
  const merchantTokenB0 = await login(buildSignedInitData(merchantUserB));
  const shopSlugB = `v030c-b-${crypto.randomBytes(3).toString('hex')}`;
  const shopB = await createShop(merchantTokenB0, SHOP_NAME_B, shopSlugB);
  const tokenB = await switchTenant(merchantTokenB0, shopB.id);
  const categoryB = await findLeaf(tokenB, allLeavesA[0].slug);
  const productB = await createProduct(tokenB, {
    globalCategoryId: categoryB.id,
    name: 'گلدان سفالی',
    nameEn: 'Clay pot',
    description: 'دست‌ساز مشهد',
    price: 90_000,
    stock: 5,
    isActive: true,
  });
  const shippingB = await createShippingMethod(tokenB);
  const customerTokenB = await login(customerInitDataB);
  const addressB = await createAddress(customerTokenB, shopSlugB, {
    title: 'خانه',
    recipientName: 'رضا مشهدی',
    phone: '+989155550000',
    province: PROVINCE_B,
    city: CITY_B,
    addressLine: 'خیابان امام رضا، پلاک ۴',
    plaque: '4',
    unit: null,
    postalCode: '9170000000',
    isDefault: true,
  });
  const foreignOrder = await placeOrder({
    token: customerTokenB,
    shopSlug: shopSlugB,
    items: [{ productId: productB.id, quantity: 1 }],
    addressId: addressB.id,
    shippingMethodId: shippingB.id,
  });
  eq(foreignOrder.status, 'Confirmed', 'A storefront order must be auto-confirmed');
  step('0b/6 Seeded tenant A (shop, catalogue, coupons, 3 addresses) and tenant B (one order).');

  // -------------------------------------------------------------------------------------------
  // Block 1 — advanced order filters (§2.1, §2.2)
  // -------------------------------------------------------------------------------------------
  const orderTehran = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
  });
  const orderKaraj = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: brazilBeans.id, quantity: 1 }],
    addressId: addressKaraj.id,
    shippingMethodId: shippingA.id,
  });
  const orderShiraz = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 2 }],
    addressId: addressShiraz.id,
    shippingMethodId: shippingA.id,
  });
  eq(orderTehran.status, 'Confirmed', 'Seed order (Tehran) must start Confirmed');
  eq(orderKaraj.status, 'Confirmed', 'Seed order (Karaj) must start Confirmed');
  eq(orderShiraz.status, 'Confirmed', 'Seed order (Shiraz) must start Confirmed');

  const baseline = await listOrders(tokenA);
  expectStatus(baseline, 200, 'GET /merchant/orders (baseline)');
  eq(baseline.json.total, 3, 'Tenant A must hold exactly the three seeded orders');
  eq(
    itemIds(baseline),
    sorted([orderTehran.id, orderKaraj.id, orderShiraz.id]),
    'The baseline list must contain exactly the three seeded orders',
  );

  // province — case-insensitive, trimmed, LIKE-escaped (§2.1)
  const byProvince = await listOrders(tokenA, { province: PROVINCE_TEHRAN });
  expectStatus(byProvince, 200, 'GET /merchant/orders?province=تهران');
  eq(byProvince.json.total, 2, 'province=تهران must return the two Tehran-province orders');
  eq(
    itemIds(byProvince),
    sorted([orderTehran.id, orderKaraj.id]),
    'province=تهران must return exactly the Tehran and Karaj orders',
  );

  const byProvincePadded = await listOrders(tokenA, { province: `  ${PROVINCE_TEHRAN}  ` });
  expectStatus(byProvincePadded, 200, 'GET /merchant/orders?province="  تهران  "');
  eq(byProvincePadded.json.total, 2, 'A padded province value must be trimmed before matching');

  const byProvinceWildcard = await listOrders(tokenA, { province: '%' });
  expectStatus(byProvinceWildcard, 200, 'GET /merchant/orders?province=%');
  eq(byProvinceWildcard.json.total, 0, 'A literal % must not become a match-all wildcard');

  const byProvinceUnderscore = await listOrders(tokenA, { province: '_%' });
  eq(byProvinceUnderscore.json.total, 0, 'LIKE metacharacters must be escaped, not interpreted');

  const byProvinceCombinedStatus = await listOrders(tokenA, {
    province: PROVINCE_TEHRAN,
    status: 'Cancelled',
  });
  expectStatus(byProvinceCombinedStatus, 200, 'GET /merchant/orders?province=تهران&status=Cancelled');
  eq(byProvinceCombinedStatus.json.total, 0, 'province must compose with status, not replace it');

  // city — exact equality on the trimmed snapshot (§2.1)
  const byCity = await listOrders(tokenA, { city: CITY_KARAJ });
  expectStatus(byCity, 200, 'GET /merchant/orders?city=کرج');
  eq(byCity.json.total, 1, 'city=کرج must return exactly one order');
  eq(itemIds(byCity), [orderKaraj.id], 'city=کرج must return the Karaj order');

  // «كرج» with an Arabic kaf (U+0643) is a different string: exact equality must not fold it.
  const byCityArabicKaf = await listOrders(tokenA, { city: 'كرج' });
  expectStatus(byCityArabicKaf, 200, 'GET /merchant/orders?city=كرج (Arabic kaf)');
  eq(byCityArabicKaf.json.total, 0, 'city must be an exact match, not a normalised one');

  const byCityAndSearch = await listOrders(tokenA, { city: CITY_KARAJ, q: CUSTOMER_NAME });
  expectStatus(byCityAndSearch, 200, 'GET /merchant/orders?city=کرج&q=<customer>');
  eq(byCityAndSearch.json.total, 1, 'city must compose with q');

  const byCityAndMiss = await listOrders(tokenA, { city: CITY_KARAJ, q: 'no-such-customer-xyz' });
  eq(byCityAndMiss.json.total, 0, 'q must narrow the result set (not be ignored)');

  // global taxonomy leaf / product — the axes that ride the item rows (§2.1)
  const byCategoryDrinks = await listOrders(tokenA, { globalCategoryId: categoryDrinks.id });
  expectStatus(byCategoryDrinks, 200, 'GET /merchant/orders?globalCategoryId=<leaf A>');
  eq(
    itemIds(byCategoryDrinks),
    sorted([orderTehran.id, orderShiraz.id]),
    'globalCategoryId must select the orders holding a product of that leaf',
  );

  const byCategoryBeans = await listOrders(tokenA, { globalCategoryId: categoryBeans.id });
  eq(itemIds(byCategoryBeans), [orderKaraj.id], 'globalCategoryId must select the other-leaf order');

  const byProductEspresso = await listOrders(tokenA, { productId: espresso.id });
  expectStatus(byProductEspresso, 200, 'GET /merchant/orders?productId=<espresso>');
  eq(
    itemIds(byProductEspresso),
    sorted([orderTehran.id, orderShiraz.id]),
    'productId must select the orders holding that product',
  );

  const byProductAndCategory = await listOrders(tokenA, {
    globalCategoryId: categoryBeans.id,
    productId: espresso.id,
  });
  eq(byProductAndCategory.json.total, 0, 'globalCategoryId and productId must compose (AND, not OR)');

  // date bounds — inclusive on both ends, on PlacedAt (§2.1). The API echoes `placedAt` with full
  // precision, so the raw string is used as the bound instead of a JS Date (which truncates to ms).
  const chrono = [...baseline.json.items].sort(
    (left, right) => new Date(left.placedAt) - new Date(right.placedAt),
  );
  const earliest = chrono[0];
  const middle = chrono[1];
  const latest = chrono[2];

  const fromEarliest = await listOrders(tokenA, { fromDate: earliest.placedAt });
  expectStatus(fromEarliest, 200, 'GET /merchant/orders?fromDate=<earliest>');
  eq(fromEarliest.json.total, 3, 'fromDate equal to the earliest placedAt must include it');

  const toEarliest = await listOrders(tokenA, { toDate: earliest.placedAt });
  expectStatus(toEarliest, 200, 'GET /merchant/orders?toDate=<earliest>');
  eq(itemIds(toEarliest), [earliest.id], 'toDate equal to the earliest placedAt must include it (and nothing after)');

  const fromMiddle = await listOrders(tokenA, { fromDate: middle.placedAt });
  eq(
    itemIds(fromMiddle),
    sorted([middle.id, latest.id]),
    'fromDate must exclude the order placed before the bound',
  );

  const toLatest = await listOrders(tokenA, { toDate: latest.placedAt });
  eq(toLatest.json.total, 3, 'toDate equal to the latest placedAt must include it');

  const ranged = await listOrders(tokenA, { fromDate: earliest.placedAt, toDate: latest.placedAt });
  eq(ranged.json.total, 3, 'A closed range covering all three orders must return all three');

  const beforeWindow = await listOrders(tokenA, { toDate: '2000-01-01T00:00:00.000Z' });
  eq(beforeWindow.json.total, 0, 'A toDate in the past must return nothing');

  const afterWindow = await listOrders(tokenA, { fromDate: '2999-01-01T00:00:00.000Z' });
  eq(afterWindow.json.total, 0, 'A fromDate in the future must return nothing');

  const inverted = await listOrders(tokenA, {
    fromDate: latest.placedAt,
    toDate: earliest.placedAt,
  });
  expectStatus(inverted, 400, 'GET /merchant/orders (inverted range)');
  expectCode(inverted, 'invalid_date_range', 'An inverted range must answer 400 invalid_date_range');
  eq(inverted.json.items, undefined, 'A rejected range must not also return a page of orders');

  // filter-options — the current tenant's facets only (§2.2)
  const filterOptions = await request('/api/v1/merchant/orders/filter-options', { token: tokenA });
  expectStatus(filterOptions, 200, 'GET /merchant/orders/filter-options');
  eq(
    sorted(filterOptions.json.provinces),
    sorted([PROVINCE_TEHRAN, PROVINCE_FARS]),
    'filter-options.provinces must be exactly tenant A’s provinces',
  );
  eq(
    sorted(filterOptions.json.cities.map((row) => `${row.province}·${row.city}`)),
    sorted([
      `${PROVINCE_TEHRAN}·${CITY_TEHRAN}`,
      `${PROVINCE_TEHRAN}·${CITY_KARAJ}`,
      `${PROVINCE_FARS}·${CITY_SHIRAZ}`,
    ]),
    'filter-options.cities must be exactly tenant A’s province/city pairs',
  );
  ok(
    !filterOptions.json.provinces.includes(PROVINCE_B),
    'filter-options must never offer another tenant’s province',
    `body: ${JSON.stringify(filterOptions.json.provinces)}`,
  );
  step('1/6 Advanced order filters + tenant-scoped filter-options passed.');

  // -------------------------------------------------------------------------------------------
  // Block 2 — bulk status (§2.3)
  // -------------------------------------------------------------------------------------------
  // One order walked to Delivered through the single-order path (terminal state, no legal target).
  await transitionOrder(tokenA, orderKaraj.id, { status: 'Preparing' }, 'Delivered fixture 1/3');
  await transitionOrder(
    tokenA,
    orderKaraj.id,
    { status: 'Shipped', carrierName: SHIPPING_NAME, trackingCode: 'TRK-V030C-1' },
    'Delivered fixture 2/3',
  );
  await transitionOrder(tokenA, orderKaraj.id, { status: 'Delivered' }, 'Delivered fixture 3/3');
  eq((await getOrder(tokenA, orderKaraj.id)).status, 'Delivered', 'The fixture order must be Delivered');

  // One order for the stock-return proof (2 of the 5 units of masala tea).
  const orderToCancel = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: masalaTea.id, quantity: 2 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
  });
  const stockAfterPlacement = (await getProduct(tokenA, masalaTea.id)).stock;
  eq(stockAfterPlacement, 3, 'Placing a 2-unit order must reserve both units (5 → 3)');

  // The mixed batch: two legal transitions, one terminal-state rejection, one foreign id.
  const mixed = await bulkStatus(tokenA, {
    orderIds: [orderTehran.id, orderShiraz.id, orderKaraj.id, foreignOrder.id],
    targetStatus: 'Preparing',
    note: 'v030c e2e bulk',
  });
  expectStatus(mixed, 200, 'POST /merchant/orders/bulk-status (mixed batch)');
  eq(mixed.json.totalRequested, 4, 'totalRequested must count every requested id');
  eq(mixed.json.succeededCount, 2, 'succeededCount must count the two legal transitions');
  eq(mixed.json.failedCount, 2, 'failedCount must count the terminal-state and the foreign rejection');
  eq(mixed.json.results.length, 4, 'results must report one row per requested id, in request order');

  eq(mixed.json.results[0].orderId, orderTehran.id, 'results[0] must echo the first requested id');
  eq(mixed.json.results[0].succeeded, true, 'results[0] (Confirmed → Preparing) must succeed');
  eq(mixed.json.results[0].orderNumber, orderTehran.orderNumber, 'results[0] must carry the order number');
  eq(mixed.json.results[0].errorCode, null, 'A succeeded row must carry errorCode: null');

  eq(mixed.json.results[1].orderId, orderShiraz.id, 'results[1] must echo the second requested id');
  eq(mixed.json.results[1].succeeded, true, 'results[1] (Confirmed → Preparing) must succeed');

  eq(mixed.json.results[2].orderId, orderKaraj.id, 'results[2] must echo the Delivered order');
  eq(mixed.json.results[2].succeeded, false, 'A Delivered order must not accept a Preparing transition');
  eq(
    mixed.json.results[2].errorCode,
    'invalid_status_transition',
    'A terminal-state rejection must report invalid_status_transition',
  );
  eq(
    mixed.json.results[2].orderNumber,
    orderKaraj.orderNumber,
    'A rejected but visible order must still be identifiable by number',
  );

  eq(mixed.json.results[3].orderId, foreignOrder.id, 'results[3] must echo the foreign id verbatim');
  eq(mixed.json.results[3].succeeded, false, 'A foreign id must never succeed');
  eq(
    mixed.json.results[3].errorCode,
    'order_not_found',
    'A foreign id must be indistinguishable from a missing one',
  );
  ok(
    'orderNumber' in mixed.json.results[3] && mixed.json.results[3].orderNumber === null,
    'A not-found row must still publish orderNumber: null (contract-stable shape)',
    `row: ${JSON.stringify(mixed.json.results[3])}`,
  );
  ok(
    !mixed.text.includes('مشهد') && !mixed.text.includes('گلدان سفالی') && !mixed.text.includes('رضا'),
    'The bulk response must leak nothing about the foreign order',
    `body: ${mixed.text.slice(0, 800)}`,
  );

  // Effects: the two successors moved, the Delivered order is untouched.
  eq((await getOrder(tokenA, orderTehran.id)).status, 'Preparing', 'orderTehran must now be Preparing');
  eq((await getOrder(tokenA, orderShiraz.id)).status, 'Preparing', 'orderShiraz must now be Preparing');
  eq((await getOrder(tokenA, orderKaraj.id)).status, 'Delivered', 'The Delivered order must be untouched');

  const deliveredHistory = await request(`/api/v1/merchant/orders/${orderKaraj.id}/history`, {
    token: tokenA,
  });
  expectStatus(deliveredHistory, 200, 'GET /merchant/orders/<delivered>/history');
  const historyStatuses = deliveredHistory.json.map((row) => row.toStatus);
  eq(
    historyStatuses,
    ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered'],
    'The Delivered order’s timeline must be the placement + single-order walk, with no bulk append',
  );

  // Cancellation returns the reserved stock, and the ledger says why.
  const cancelled = await bulkStatus(tokenA, {
    orderIds: [orderToCancel.id],
    targetStatus: 'Cancelled',
    note: 'v030c e2e cancel',
  });
  expectStatus(cancelled, 200, 'POST /merchant/orders/bulk-status (Cancelled)');
  eq(cancelled.json.succeededCount, 1, 'The cancel transition must succeed');
  eq(cancelled.json.failedCount, 0, 'A single legal cancel must have no rejections');
  eq(
    (await getProduct(tokenA, masalaTea.id)).stock,
    5,
    'Cancelling the order must return both reserved units (3 → 5)',
  );

  const cancelLedger = await getStockHistory(tokenA, masalaTea.id, { filter: 'orders' });
  const orderRows = cancelLedger.items.filter((row) => row.orderId === orderToCancel.id);
  eq(
    sorted(orderRows.map((row) => row.source)),
    sorted(['OrderCancelled', 'OrderPlaced']),
    'The ledger must hold the reservation and the return',
    `items: ${JSON.stringify(cancelLedger.items)}`,
  );
  const returnRow = orderRows.find((row) => row.source === 'OrderCancelled');
  eq(returnRow.delta, 2, 'The return row must carry the returned quantity');
  eq(returnRow.stockAfter, 5, 'The return row must end at the restored stock level');
  eq(returnRow.orderId, orderToCancel.id, 'The return row must reference the cancelled order');

  // Guards: nothing, too much, an unknown status, and duplicates (§2.3).
  const emptyBatch = await bulkStatus(tokenA, { orderIds: [], targetStatus: 'Preparing' });
  expectStatus(emptyBatch, 400, 'POST /merchant/orders/bulk-status (empty batch)');

  const tooManyIds = Array.from({ length: 51 }, () => crypto.randomUUID());
  const overCap = await bulkStatus(tokenA, { orderIds: tooManyIds, targetStatus: 'Preparing' });
  expectStatus(overCap, 400, 'POST /merchant/orders/bulk-status (51 ids)');
  ok(
    !JSON.stringify(overCap.json).includes('results'),
    'The 50-id cap must be rejected before any order is processed',
    `body: ${overCap.text.slice(0, 600)}`,
  );

  // Contract §2.3 (line 51 of the request doc) pins an unknown target status to **400 invalid_status**.
  // The build under test answers 422 instead: `OrderBulkStatusService.UpdateStatusAsync` throws
  // `DomainException("invalid_status")` and `ExceptionHandlingMiddleware.StatusFor` has no arm for it,
  // The endpoint advertises `.ProducesProblem(400)` and the validator raises DomainException
  // 'invalid_status', which ExceptionHandlingMiddleware maps to 400 — verified against the
  // running stack.
  const unknownStatus = await bulkStatus(tokenA, {
    orderIds: [orderTehran.id],
    targetStatus: 'Bogus',
  });
  expectStatus(unknownStatus, 400, 'POST /merchant/orders/bulk-status (unknown target status)');
  expectCode(unknownStatus, 'invalid_status', 'An unknown target status must answer invalid_status');

  const duplicateSeed = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
  });
  const duplicated = await bulkStatus(tokenA, {
    orderIds: [duplicateSeed.id, duplicateSeed.id],
    targetStatus: 'Preparing',
    note: 'v030c e2e duplicate',
  });
  expectStatus(duplicated, 200, 'POST /merchant/orders/bulk-status (duplicate ids)');
  eq(duplicated.json.totalRequested, 1, 'A duplicated id must be applied once');
  eq(duplicated.json.results.length, 1, 'A duplicated id must be reported once');
  eq(duplicated.json.succeededCount, 1, 'The deduplicated transition must succeed');
  step('2/6 Bulk status (mixed batch, stock return, tenant isolation, guards) passed.');

  // -------------------------------------------------------------------------------------------
  // Block 3 — print data (§2.4)
  // -------------------------------------------------------------------------------------------
  const orderWithCoupon = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
    couponCode: COUPON_PRINT_ORDER,
  });
  const orderWithCouponDetail = await getOrder(tokenA, orderWithCoupon.id);
  eq(
    orderWithCouponDetail.couponCode,
    COUPON_PRINT_ORDER,
    'The print fixture order must carry the coupon code',
  );
  eq(
    orderWithCouponDetail.couponDiscountAmount,
    COUPON_PRINT_ORDER_VALUE,
    'The print fixture order must carry the coupon discount',
  );

  const printed = await printData(tokenA, [orderWithCoupon.id]);
  expectStatus(printed, 200, 'POST /merchant/orders/print-data');
  eq(printed.json.shop.name, SHOP_NAME, 'print-data must publish the shop name');
  eq(printed.json.shop.phone, SUPPORT_PHONE, 'print-data must publish the support phone setting');
  eq(printed.json.shop.address, SHOP_ADDRESS, 'print-data must publish the shop address setting');
  ok(
    'logoUrl' in printed.json.shop && printed.json.shop.logoUrl === null,
    'A shop without a logo must publish logoUrl: null',
    `shop: ${JSON.stringify(printed.json.shop)}`,
  );

  eq(printed.json.orders.length, 1, 'print-data must return one document per requested order');
  const printedOrder = printed.json.orders[0];
  eq(printedOrder.orderId, orderWithCoupon.id, 'The document must be the requested order');
  eq(printedOrder.orderNumber, orderWithCoupon.orderNumber, 'The document must carry the order number');
  eq(
    new Date(printedOrder.placedAtUtc).toISOString(),
    new Date(orderWithCouponDetail.placedAt).toISOString(),
    'placedAtUtc must be the order’s own placement instant',
  );
  eq(printedOrder.customerName, CUSTOMER_NAME, 'The document must carry the buyer name');
  eq(printedOrder.recipientName, CUSTOMER_NAME, 'The document must carry the recipient name');
  eq(printedOrder.recipientPhone, CUSTOMER_PHONE, 'The document must carry the recipient phone');
  eq(printedOrder.shippingProvince, PROVINCE_TEHRAN, 'The document must carry the province snapshot');
  eq(printedOrder.shippingCity, CITY_TEHRAN, 'The document must carry the city snapshot');
  // The order stores a composed snapshot (province + city + street + plaque), so the document must
  // publish exactly what the order detail publishes — and it must still contain the street line
  // the buyer typed, otherwise the label would be unprintable.
  eq(
    printedOrder.shippingAddress,
    orderWithCouponDetail.shippingAddressSnapshot,
    'The document must publish the order’s own address snapshot',
  );
  ok(
    String(printedOrder.shippingAddress).includes(ADDRESS_LINE),
    'The address snapshot must keep the street line the buyer typed',
    `shippingAddress: ${printedOrder.shippingAddress}`,
  );
  eq(printedOrder.shippingPostalCode, POSTAL_CODE, 'The document must carry the postal code');
  eq(printedOrder.shippingMethodName, SHIPPING_NAME, 'The document must carry the shipping method');
  eq(
    printedOrder.items.length,
    1,
    'The document must carry the snapshotted line items',
    `items: ${JSON.stringify(printedOrder.items)}`,
  );
  eq(printedOrder.items[0].productTitle, 'اسپرسو', 'The line must use the snapshotted product title');
  eq(printedOrder.items[0].quantity, 1, 'The line must carry the quantity');
  eq(printedOrder.items[0].unitPrice, 150_000, 'The line must carry the unit price');
  eq(printedOrder.items[0].lineTotal, 150_000, 'The line must carry the line total');
  eq(printedOrder.subtotalAmount, 150_000, 'The document must carry the subtotal');
  eq(printedOrder.discountAmount, COUPON_PRINT_ORDER_VALUE, 'The document must carry the coupon discount');
  eq(printedOrder.couponCode, COUPON_PRINT_ORDER, 'The document must carry the coupon code');
  eq(printedOrder.shippingAmount, SHIPPING_PRICE, 'The document must carry the shipping amount');
  eq(printedOrder.totalAmount, 170_000, 'The document total must be subtotal − discount + shipping');
  eq(printedOrder.currency, 'IRR', 'The document must carry the order currency');
  ok(
    typeof printedOrder.paymentMethod === 'string' && printedOrder.paymentMethod.length > 0,
    'The document must publish a payment method',
    `value: ${JSON.stringify(printedOrder.paymentMethod)}`,
  );
  ok(
    typeof printedOrder.status === 'string' && printedOrder.status.length > 0,
    'The document must publish the order status',
    `value: ${JSON.stringify(printedOrder.status)}`,
  );

  const orderedByRequest = await printData(tokenA, [orderShiraz.id, orderWithCoupon.id]);
  expectStatus(orderedByRequest, 200, 'POST /merchant/orders/print-data (two ids)');
  eq(
    orderedByRequest.json.orders.map((order) => order.orderId),
    [orderShiraz.id, orderWithCoupon.id],
    'The documents must keep the request order (the printed stack matches the selection)',
  );

  const deduplicatedPrint = await printData(tokenA, [orderWithCoupon.id, orderWithCoupon.id]);
  expectStatus(deduplicatedPrint, 200, 'POST /merchant/orders/print-data (duplicate ids)');
  eq(deduplicatedPrint.json.orders.length, 1, 'A duplicated id must be printed once');

  const unknownPrintId = crypto.randomUUID();
  const printUnknown = await printData(tokenA, [orderWithCoupon.id, unknownPrintId]);
  expectStatus(printUnknown, 404, 'POST /merchant/orders/print-data (unknown id in batch)');
  expectCode(printUnknown, 'order_not_found', 'One unknown id must fail the whole request');

  const printForeign = await printData(tokenA, [orderWithCoupon.id, foreignOrder.id]);
  expectStatus(printForeign, 404, 'POST /merchant/orders/print-data (foreign id in batch)');
  expectCode(printForeign, 'order_not_found', 'A foreign id must fail the whole request');
  ok(
    !printForeign.text.includes('مشهد') &&
      !printForeign.text.includes(SHOP_NAME_B) &&
      !printForeign.text.includes('گلدان سفالی'),
    'A foreign id must not leak any of the other tenant’s data',
    `body: ${printForeign.text.slice(0, 800)}`,
  );
  // The only difference allowed between the two 404s is the id each one echoes back: normalise it
  // away and the bodies must be byte-identical, which is what makes a foreign id indistinguishable
  // from a missing one (no existence oracle across tenants).
  const withIdMasked = (text, id) => String(text).split(String(id)).join('<id>');
  eq(
    withIdMasked(printForeign.text, foreignOrder.id),
    withIdMasked(printUnknown.text, unknownPrintId),
    'A foreign id must be indistinguishable from an unknown one (same shape, only the echoed id differs)',
  );

  const overCapPrint = await printData(
    tokenA,
    Array.from({ length: 51 }, () => crypto.randomUUID()),
  );
  expectStatus(overCapPrint, 400, 'POST /merchant/orders/print-data (51 ids)');

  const emptyPrint = await printData(tokenA, []);
  expectStatus(emptyPrint, 400, 'POST /merchant/orders/print-data (empty selection)');
  step('3/6 Print data (shop block, per-order snapshot, all-or-nothing, tenant isolation) passed.');

  // -------------------------------------------------------------------------------------------
  // Block 4 — UI: filter sheet, bulk bar, bulk status summary, print preview (§3)
  // -------------------------------------------------------------------------------------------
  // Two fresh Confirmed orders for the bulk selection, seeded BEFORE the page loads so the first
  // render already contains them (no reload needed).
  const uiOrderOne = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressKaraj.id,
    shippingMethodId: shippingA.id,
  });
  const uiOrderTwo = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: brazilBeans.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
  });
  // The label prints the address *snapshot* of the order it belongs to, and these two orders use
  // different addresses (Karaj postal vs Tehran postal) — read both from the API instead of pinning
  // one constant, or the assertion silently depends on which row sorts first.
  const uiOrderOneDetail = await getOrder(tokenA, uiOrderOne.id);
  const uiOrderTwoDetail = await getOrder(tokenA, uiOrderTwo.id);

  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    acceptDownloads: true,
  });

  const pageErrors = [];
  const consoleErrors = [];
  try {
    // The real telegram-web-app.js would install its own empty WebApp over the mock.
    await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
    );
    await context.addInitScript((rawInitData) => {
      window.Telegram = {
        WebApp: {
          initData: rawInitData,
          colorScheme: 'light',
          ready: () => {},
          expand: () => {},
        },
      };
    }, merchantInitDataA);

    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error' || message.text().includes('Failed to load resource')) {
        return;
      }
      if (message.location()?.url?.startsWith(BASE_URL)) {
        consoleErrors.push(message.text());
      }
    });

    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForURL('**/merchant', { timeout: 20_000 });
    await page.getByRole('link', { name: 'سفارش‌ها' }).first().click();
    await page.waitForURL('**/merchant/orders', { timeout: 15_000 });
    await page.locator('[id^="orders-row-"]').first().waitFor({ timeout: 20_000 });

    const rowSelector = (orderId) => `[id="orders-row-${orderId}"]`;

    // 4a. The filter sheet narrows the list and renders a removable chip.
    const visibleBefore = await page.locator('[id^="orders-row-"]').count();
    ok(visibleBefore >= 4, 'The orders list must render the seeded orders', `rows: ${visibleBefore}`);
    ok(
      (await page.locator(rowSelector(orderKaraj.id)).count()) === 1,
      'The Karaj order must be on the first page before filtering',
    );
    ok(
      (await page.locator(rowSelector(orderTehran.id)).count()) === 1,
      'The Tehran order must be on the first page before filtering',
    );

    await page.getByRole('button', { name: 'فیلترها', exact: true }).click();
    await page.locator('#orders-filter-province').waitFor({ timeout: 10_000 });
    const filterDialog = page.getByRole('dialog', { name: 'فیلترها', exact: true });
    ok(await filterDialog.isVisible(), 'The filter sheet must open as a titled dialog');

    // v0.3.5-a: the advanced filters are dataset-backed `SearchableCombobox`es now (intake §1.3), not
    // native selects fed by this tenant's order facets. Tenant scoping is asserted against
    // /filter-options in block 1 and must not be re-expressed here; what block 4 owns is the country
    // dataset and the province → city cascade that replaces the old facet pair.
    await openFilterPicker(page, 'orders-filter-province');
    const provinceOptions = await filterPickerLabels(page, 'orders-filter-province');
    eq(provinceOptions.length, 31, 'The province picker must offer the full 31-province dataset');
    ok(
      provinceOptions.includes(PROVINCE_FARS) && provinceOptions.includes(PROVINCE_TEHRAN),
      'The province picker must include the provinces this tenant has orders in',
      JSON.stringify(provinceOptions.slice(0, 6)),
    );
    await chooseFilterOption(page, 'orders-filter-province', PROVINCE_FARS);
    await pollUntil(
      async () => (await page.locator('#orders-filter-province').inputValue()) === PROVINCE_FARS,
      'The province picker must show the chosen province',
    );

    await openFilterPicker(page, 'orders-filter-city');
    const cityOptions = await filterPickerLabels(page, 'orders-filter-city');
    ok(
      cityOptions.includes(CITY_SHIRAZ),
      'The city picker must offer the chosen province’s cities',
      JSON.stringify(cityOptions.slice(0, 6)),
    );
    ok(
      !cityOptions.includes(CITY_KARAJ),
      'A province’s city list must never leak another province (کرج belongs to البرز)',
    );
    await chooseFilterOption(page, 'orders-filter-city', CITY_SHIRAZ);
    const filterRequests = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/v1/merchant/orders')) filterRequests.push(url.replace(BASE_URL, ''));
    });
    await page.getByRole('button', { name: 'اعمال فیلتر', exact: true }).click();
    await pollUntil(async () => !(await filterDialog.isVisible()), 'The filter sheet must close on apply');

    // The seeded Shiraz order is the only Fars order, so the applied `province = فارس & city = شیراز`
    // pair must narrow the list to exactly it and hide the two Tehran-province orders.
    const farsOrders = [orderShiraz.id];
    await pollUntil(
      async () =>
        (await page.locator('[id^="orders-row-"]').count()) === farsOrders.length &&
        (await page.locator(rowSelector(orderTehran.id)).count()) === 0 &&
        (await page.locator(rowSelector(orderKaraj.id)).count()) === 0,
      `The province+city filter must narrow the list to the ${farsOrders.length} Shiraz order`,
    ).catch(async (error) => {
      const rows = await page.locator('[id^="orders-row-"]').evaluateAll((nodes) => nodes.map((node) => node.id));
      throw new Error(
        `${error.message}\n  requests: ${JSON.stringify(filterRequests.slice(-4))}\n  rows: ${JSON.stringify(rows)}`,
      );
    });
    ok((await page.locator(rowSelector(orderShiraz.id)).count()) === 1, 'The Shiraz order must stay visible');
    ok(
      (await page.locator(rowSelector(orderTehran.id)).count()) === 0,
      'The Tehran order must be filtered out',
    );

    // Both advanced axes are active, so two chips render — province first, city second. Each chip
    // carries its own value as the label and its own "حذف فیلتر <value>" removal control.
    const chipList = page.locator('ul[aria-label="فیلترهای سفارش"]');
    eq(
      await chipList.getByRole('listitem').count(),
      2,
      'Two active advanced filters must render exactly two chips',
    );
    const cityChip = chipList.getByRole('listitem').filter({ hasText: CITY_SHIRAZ });
    ok((await cityChip.count()) === 1, 'The city filter must render its own chip');
    ok(
      (await cityChip.textContent()).includes(CITY_SHIRAZ),
      'The city chip must carry the filter value as its label',
      `chip: ${await cityChip.textContent()}`,
    );
    const removeCityChip = page.getByRole('button', { name: `حذف فیلتر ${CITY_SHIRAZ}`, exact: true });
    ok(await removeCityChip.isVisible(), 'An active filter must render a removable chip');

    // Dropping the city chip leaves the province axis applied: the city narrowing is gone but both
    // Tehran-province orders must still be excluded, which is what proves the chip removed exactly
    // one axis instead of clearing both.
    await removeCityChip.click();
    await pollUntil(
      async () =>
        (await page.locator(rowSelector(orderShiraz.id)).count()) === 1 &&
        (await page.locator(rowSelector(orderTehran.id)).count()) === 0 &&
        (await page.locator(rowSelector(orderKaraj.id)).count()) === 0,
      'Removing the city chip must keep the province axis applied',
    );
    const cityChipsLeft = await chipList.getByRole('listitem').count();
    eq(cityChipsLeft, 1, 'Removing the city chip must leave the province chip in place');

    await page.getByRole('button', { name: `حذف فیلتر ${PROVINCE_FARS}`, exact: true }).click();
    await pollUntil(
      async () => (await page.locator('[id^="orders-row-"]').count()) === visibleBefore,
      'Removing the last chip must restore the unfiltered list',
    );

    // 4b. Selection mode + bulk bar.
    await page.getByRole('button', { name: 'انتخاب گروهی', exact: true }).click();
    const bulkBar = page.getByRole('region', { name: /سفارش انتخاب شده/ });
    for (const order of [uiOrderOne, uiOrderTwo]) {
      await page.locator(rowSelector(order.id)).waitFor({ timeout: 10_000 });
      // The per-row selection control is an implicit label (checkbox + sr-only name); clicking the
      // label is the real interaction target, and its text pins the row we meant to select.
      await page
        .locator('label', { hasText: `انتخاب سفارش #${fa(order.orderNumber)}` })
        .first()
        .click();
    }

    await bulkBar.waitFor({ timeout: 10_000 });
    // The bar's aria-label interpolates the raw count (ASCII), the visible line the fa digits.
    eq(
      await bulkBar.getAttribute('aria-label'),
      '2 سفارش انتخاب شده',
      'The bulk bar must announce how many orders are selected',
    );

    // 4c. Print preview: A4 invoice, then thermal label.
    await bulkBar.getByRole('button', { name: 'چاپ گروهی', exact: true }).click();
    const printDialog = page.getByRole('dialog', { name: 'پیش‌نمایش چاپ' });
    await printDialog.waitFor({ timeout: 10_000 });
    const frame = page.frameLocator('iframe[title="پیش‌نمایش چاپ"]');
    await frame.locator('section.doc').first().waitFor({ timeout: 20_000 });

    eq(await frame.locator('section.doc').count(), 2, 'Two selected orders must render two documents');
    eq(await frame.locator('section.doc-label').count(), 0, 'The invoice view must not render labels');

    const invoice = frame.locator('section.doc').first();
    eq(
      await invoice.getAttribute('aria-label'),
      'فاکتور فروش',
      'The invoice section must be announced as a sales invoice',
    );
    eq(
      (await invoice.locator('.shop-name').textContent()).trim(),
      SHOP_NAME,
      'The invoice must print the shop name from the tenant',
    );
    eq(
      (await invoice.locator('.doc-meta bdi[dir="ltr"]').first().textContent()).trim(),
      `#${fa(uiOrderOne.orderNumber)}`,
      'The invoice order number must be an LTR-isolated bdi run',
    );
    eq(
      await invoice.locator('table.items tbody tr').count(),
      1,
      'The invoice must print one row per line item',
    );
    eq(
      (await invoice.locator('table.items tbody tr td.col-title').textContent()).trim(),
      'اسپرسو',
      'The invoice line must carry the snapshotted product title',
    );

    const invoiceStyle = await frame.locator('style').first().textContent();
    ok(invoiceStyle.includes('size:A4'), 'The A4 document must declare the A4 page box', invoiceStyle.slice(0, 200));
    ok(
      invoiceStyle.includes('@media print'),
      'The document must ship its own print stylesheet (chrome-free artifact)',
    );
    const frameDir = await frame.locator('html').getAttribute('dir');
    eq(frameDir, 'rtl', 'The fa document must be right-to-left');

    await printDialog.getByRole('radio', { name: 'برچسب پستی' }).click();
    await frame.locator('section.doc-label').first().waitFor({ timeout: 20_000 });
    eq(await frame.locator('section.doc-label').count(), 2, 'Two selected orders must render two labels');
    eq(await frame.locator('section.doc').count(), 2, 'The label view must render labels only');

    const label = frame.locator('section.doc-label').first();
    eq(
      await label.getAttribute('aria-label'),
      'برچسب پستی',
      'The label section must be announced as a shipping label',
    );
    eq(
      (await label.locator('.box-recipient .box-name').textContent()).trim(),
      CUSTOMER_NAME,
      'The label must print the recipient name',
    );
    eq(
      (await label.locator('dl.label-meta dd.code bdi[dir="ltr"]').textContent()).trim(),
      `#${fa(uiOrderOne.orderNumber)}`,
      'The label order number must be an LTR-isolated bdi run',
    );
    eq(
      (await label.locator('.postal bdi').textContent()).trim(),
      uiOrderOneDetail.shippingPostalCode,
      'The label must print the order’s own postal code as an LTR run',
      `order: ${uiOrderOne.id}`,
    );

    await printDialog.getByRole('radio', { name: 'حرارتی (۸۰ میلی‌متر)' }).click();
    await pollUntil(
      async () => (await frame.locator('style').first().textContent()).includes('size:80mm auto'),
      'The thermal paper must switch the page box to the 80mm roll',
    );
    ok(
      await label.locator('.box-recipient').isVisible(),
      'The thermal label must still render the recipient box',
    );

    // The download file name is part of the contract: `<docType>-yyyyMMdd-HHmmss-<8 hex>.html`
    // (OrderPrintDocumentService; v0.3.5-a moved the date+nonce into the server-side name and dropped
    // the locale suffix, so the same document keeps one stable, ASCII, collision-safe name).
    const downloadPromise = page.waitForEvent('download', { timeout: 20_000 });
    await printDialog.getByRole('button', { name: 'دانلود فایل چاپی' }).click();
    const download = await downloadPromise;
    const fileName = download.suggestedFilename();
    ok(
      /^label-\d{8}-\d{6}-[0-9a-f]{8}\.html$/.test(fileName),
      'The downloaded file must be named for its document type, date and nonce',
      `name: ${fileName}`,
    );
    await download.delete();

    // 4d. Print media: the artifact is Chrome-free, the app document holds no printable copy.
    await page.emulateMedia({ media: 'print' });
    eq(
      await page.locator('section.doc').count(),
      0,
      'The app document must not carry a printable document (printing never includes the app chrome)',
    );
    ok(
      await label.isVisible(),
      'The print document must stay visible while print media is emulated',
    );
    eq(
      await frame.locator('nav, [role="dialog"], button, [role="region"]').count(),
      0,
      'The printable document must contain no app chrome (nav, dialogs, buttons, bars)',
    );
    const framePrintMedia = await frame
      .locator('html')
      .evaluate((element) => (element.ownerDocument.defaultView ?? window).matchMedia('print').matches);
    if (framePrintMedia) {
      eq(
        await label.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).paddingBottom),
        '0px',
        'Under print media the document must drop its on-screen padding',
      );
    }
    await page.emulateMedia({ media: 'screen' });

    await printDialog.locator('[data-testid="dialog-close"]').click();
    await pollUntil(async () => !(await printDialog.isVisible()), 'The print dialog must close');

    // 4e. Bulk status through the bar, then the rendered summary.
    await bulkBar.getByRole('button', { name: 'تغییر وضعیت گروهی', exact: true }).click();
    const statusDialog = page.getByRole('dialog', { name: 'تغییر وضعیت گروهی سفارش‌ها' });
    await statusDialog.waitFor({ timeout: 10_000 });
    await page.locator('#bulk-target-status').selectOption('Preparing');
    await statusDialog.getByRole('button', { name: 'اعمال وضعیت', exact: true }).click();

    const summary = statusDialog.getByRole('status');
    await summary.waitFor({ timeout: 20_000 });
    eq(
      (await summary.textContent()).trim(),
      `${fa(2)} سفارش تغییر کرد و ${fa(0)} سفارش رد شد.`,
      'The result view must state how many orders changed and how many were rejected',
    );
    eq(
      await statusDialog.getByRole('heading', { name: 'سفارش‌های ردشده' }).count(),
      0,
      'A batch with no rejection must not render the rejected list',
    );

    await statusDialog.locator('[data-testid="dialog-close"]').click();
    await pollUntil(async () => !(await statusDialog.isVisible()), 'The bulk dialog must close');

    // Cross-check the UI action against the API (the summary is not the proof).
    eq(
      (await getOrder(tokenA, uiOrderOne.id)).status,
      'Preparing',
      'The first selected order must be Preparing after the bulk action',
    );
    eq(
      (await getOrder(tokenA, uiOrderTwo.id)).status,
      'Preparing',
      'The second selected order must be Preparing after the bulk action',
    );

    const localStorageLength = await page.evaluate(() => window.localStorage.length);
    eq(localStorageLength, 0, 'The merchant panel must not persist anything in localStorage');

    eq(pageErrors, [], 'The merchant orders page must raise no uncaught page error');
    eq(consoleErrors, [], 'The merchant orders page must log no same-origin console error');
  } finally {
    await context.close();
    await browser.close();
  }
  step('4/6 Orders UI (filter sheet + chip, bulk bar, print preview A4/thermal, bulk summary) passed.');

  // -------------------------------------------------------------------------------------------
  // Block 5 — coupon tag & discounted-product gates (§2.5)
  // -------------------------------------------------------------------------------------------
  // Creation contract: the tag restriction and the discounted-products flag round-trip.
  eq(taggedCoupon.applicableTagId, vipTag.id, 'A tag-limited coupon must persist its tag id');
  eq(taggedCoupon.applicableTagName, TAG_NAME, 'The coupon must resolve its tag name');
  eq(
    taggedCoupon.allowOnDiscountedProducts,
    true,
    'allowOnDiscountedProducts must default to true (a tag restriction does not change it)',
  );
  eq(
    noDiscountCoupon.allowOnDiscountedProducts,
    false,
    'allowOnDiscountedProducts: false must be persisted',
  );
  // The serializer omits null members (`JsonIgnoreCondition.WhenWritingNull`), so an untagged coupon
  // publishes neither key at all; accepting only `null` would fail on a correct payload.
  ok(
    noDiscountCoupon.applicableTagId == null && noDiscountCoupon.applicableTagName == null,
    'A coupon without a tag must publish no applicable tag (absent or null)',
    `coupon: ${JSON.stringify(noDiscountCoupon)}`,
  );

  const readBackCoupon = await request(`/api/v1/merchant/coupons/${noDiscountCoupon.id}`, {
    token: tokenA,
  });
  expectStatus(readBackCoupon, 200, 'GET /merchant/coupons/<id>');
  eq(
    readBackCoupon.json.allowOnDiscountedProducts,
    false,
    'The discounted-products flag must survive a read-back',
  );

  // Tag gate: the buyer does not hold the tag yet.
  const tagRequiredPreview = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_TAGGED,
    items: [{ productId: espresso.id, quantity: 1 }],
    shippingMethodId: shippingA.id,
  });
  expectStatus(tagRequiredPreview, 422, 'POST /storefront/coupons/validate (tag required)');
  expectCode(
    tagRequiredPreview,
    'coupon_customer_tag_required',
    'A tag-limited coupon must be refused to a customer without the tag',
  );

  const stockBeforeTaggedCheckout = (await getProduct(tokenA, espresso.id)).stock;
  const tagRequiredCheckout = await request(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    token: customerTokenA,
    idempotencyKey: `v030c-${crypto.randomUUID()}`,
    body: {
      items: [{ productId: espresso.id, quantity: 1 }],
      addressId: addressTehran.id,
      shippingMethodId: shippingA.id,
      paymentMethod: 'PayOnDelivery',
      phone: '+989123456789',
      couponCode: COUPON_TAGGED,
    },
  });
  expectStatus(tagRequiredCheckout, 422, 'POST /storefront/orders (tag required)');
  expectCode(
    tagRequiredCheckout,
    'coupon_customer_tag_required',
    'Checkout must reject the same coupon the preview rejected, with the same code',
  );
  eq(
    (await getProduct(tokenA, espresso.id)).stock,
    stockBeforeTaggedCheckout,
    'A refused checkout must not reserve stock',
  );

  // Grant the tag, then the same buyer succeeds.
  const attachTag = await request(`/api/v1/merchant/customers/${orderTehran.customerId}/tags`, {
    method: 'POST',
    token: tokenA,
    body: { tagId: vipTag.id },
  });
  expectStatus(attachTag, 200, 'POST /merchant/customers/<id>/tags');
  eq(
    attachTag.json.tags.some((tag) => tag.id === vipTag.id),
    true,
    'The customer must now hold the VIP tag',
    `customer: ${JSON.stringify(attachTag.json).slice(0, 600)}`,
  );

  const allowedPreview = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_TAGGED,
    items: [{ productId: espresso.id, quantity: 1 }],
    shippingMethodId: shippingA.id,
  });
  expectStatus(allowedPreview, 200, 'POST /storefront/coupons/validate (tag held)');
  eq(
    allowedPreview.json.discountAmount,
    COUPON_TAGGED_VALUE,
    'The tagged coupon must discount the cart once the tag is held',
  );

  const taggedCheckout = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
    couponCode: COUPON_TAGGED,
  });
  const taggedOrderDetail = await getOrder(tokenA, taggedCheckout.id);
  eq(taggedOrderDetail.couponCode, COUPON_TAGGED, 'The accepted coupon must be recorded on the order');
  eq(
    taggedOrderDetail.couponDiscountAmount,
    COUPON_TAGGED_VALUE,
    'The accepted coupon must discount the recorded order',
  );

  // Discounted-product gate: the cart holds a struck-through line.
  const discountedRejectedPreview = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_NO_DISCOUNT,
    items: [{ productId: discountedLatte.id, quantity: 1 }],
    shippingMethodId: shippingA.id,
  });
  expectStatus(discountedRejectedPreview, 422, 'POST /storefront/coupons/validate (discounted cart)');
  expectCode(
    discountedRejectedPreview,
    'coupon_not_allowed_on_discounted',
    'A coupon that refuses discounted products must be rejected on a struck-through cart',
  );

  const stockBeforeDiscountedAttempt = (await getProduct(tokenA, discountedLatte.id)).stock;
  const discountedRejectedCheckout = await request(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    token: customerTokenA,
    idempotencyKey: `v030c-${crypto.randomUUID()}`,
    body: {
      items: [{ productId: discountedLatte.id, quantity: 1 }],
      addressId: addressTehran.id,
      shippingMethodId: shippingA.id,
      paymentMethod: 'PayOnDelivery',
      phone: '+989123456789',
      couponCode: COUPON_NO_DISCOUNT,
    },
  });
  expectStatus(discountedRejectedCheckout, 422, 'POST /storefront/orders (discounted cart)');
  expectCode(
    discountedRejectedCheckout,
    'coupon_not_allowed_on_discounted',
    'Checkout must enforce the same discounted-products gate as the preview',
  );
  eq(
    (await getProduct(tokenA, discountedLatte.id)).stock,
    stockBeforeDiscountedAttempt,
    'A refused checkout must not reserve stock for a struck-through cart',
  );

  // Mixed cart: one plain line and one struck-through line — the gate is cart-wide.
  const mixedCartRejected = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_NO_DISCOUNT,
    items: [
      { productId: espresso.id, quantity: 1 },
      { productId: discountedLatte.id, quantity: 1 },
    ],
    shippingMethodId: shippingA.id,
  });
  expectStatus(mixedCartRejected, 422, 'POST /storefront/coupons/validate (mixed cart)');
  expectCode(
    mixedCartRejected,
    'coupon_not_allowed_on_discounted',
    'One struck-through line anywhere in the cart must reject the coupon',
  );

  // Allowed cases: the same coupon on a plain cart, and a coupon that permits discounts.
  const plainPreview = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_NO_DISCOUNT,
    items: [{ productId: espresso.id, quantity: 1 }],
    shippingMethodId: shippingA.id,
  });
  expectStatus(plainPreview, 200, 'POST /storefront/coupons/validate (plain cart, same coupon)');
  eq(
    plainPreview.json.discountAmount,
    COUPON_NO_DISCOUNT_VALUE,
    'The same coupon must discount a cart without a struck-through line',
  );

  const plainCheckout = await placeOrder({
    token: customerTokenA,
    shopSlug,
    items: [{ productId: espresso.id, quantity: 1 }],
    addressId: addressTehran.id,
    shippingMethodId: shippingA.id,
    couponCode: COUPON_NO_DISCOUNT,
  });
  eq(
    (await getOrder(tokenA, plainCheckout.id)).couponDiscountAmount,
    COUPON_NO_DISCOUNT_VALUE,
    'The allowed checkout must record the coupon discount',
  );

  const allowsDiscountPreview = await previewCoupon({
    token: customerTokenA,
    shopSlug,
    code: COUPON_ANY,
    items: [{ productId: discountedLatte.id, quantity: 1 }],
    shippingMethodId: shippingA.id,
  });
  expectStatus(allowsDiscountPreview, 200, 'POST /storefront/coupons/validate (discount-allowed coupon)');
  eq(
    allowsDiscountPreview.json.discountAmount,
    COUPON_ANY_VALUE,
    'A coupon that allows discounted products must be accepted on a struck-through cart',
  );
  step('5/6 Coupon tag + discounted-product gates (preview and checkout parity) passed.');

  // -------------------------------------------------------------------------------------------
  // 6. Cross-block invariants
  // -------------------------------------------------------------------------------------------
  const finalOptions = await request('/api/v1/merchant/orders/filter-options', { token: tokenA });
  expectStatus(finalOptions, 200, 'GET /merchant/orders/filter-options (final)');
  ok(
    !finalOptions.json.provinces.includes(PROVINCE_B),
    'Tenant A’s facets must still exclude tenant B after every block',
    `provinces: ${JSON.stringify(finalOptions.json.provinces)}`,
  );

  const tenantBList = await listOrders(tokenB);
  expectStatus(tenantBList, 200, 'GET /merchant/orders (tenant B)');
  eq(tenantBList.json.total, 1, 'Tenant B must still hold exactly its own single order');
  eq(
    itemIds(tenantBList),
    [foreignOrder.id],
    'Tenant B must see exactly its own order and nothing from tenant A',
  );
  step('6/6 Cross-tenant invariants passed.');

  console.log(`[V030C] PASSED — ${checks} assertions across 6 blocks.`);
}

run().catch((error) => {
  console.error(`\n[V030C] FAILED against ${BASE_URL}\n`);
  console.error(error?.stack ?? error);
  process.exit(1);
});
