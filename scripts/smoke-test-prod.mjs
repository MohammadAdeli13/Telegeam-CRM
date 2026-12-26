import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// Safety gate (audit M-16): this script MUTATES its target — it creates a
// shop, a category, a product with an uploaded image, and orders. It must
// never default to a production domain again.
//   - Default target is the local compose stack (proxy on 127.0.0.1:8080).
//   - A non-local target requires BOTH an explicit SMOKE_BASE_URL (or the
//     legacy E2E_BASE_URL) AND explicit mutation confirmation:
//     SMOKE_CONFIRM_MUTATION=YES or the --confirm-prod flag.
//   - Without both, the script exits non-zero before any network request.
const EXPLICIT_BASE_URL = process.env.SMOKE_BASE_URL || process.env.E2E_BASE_URL || '';
const RAW_BASE_URL = (EXPLICIT_BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const CONFIRM_MUTATION =
  process.env.SMOKE_CONFIRM_MUTATION === 'YES' || process.argv.includes('--confirm-prod');

let parsedBaseUrl;
try {
  parsedBaseUrl = new URL(RAW_BASE_URL);
} catch {
  console.error(`[SMOKE] Refusing to run: target is not a valid URL: ${RAW_BASE_URL}`);
  process.exit(2);
}
if (!['http:', 'https:'].includes(parsedBaseUrl.protocol)) {
  console.error(`[SMOKE] Refusing to run: target must be http(s), got ${parsedBaseUrl.protocol}`);
  process.exit(2);
}
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const IS_LOCAL_TARGET = LOCAL_HOSTNAMES.has(parsedBaseUrl.hostname);
if (!IS_LOCAL_TARGET && (!EXPLICIT_BASE_URL || !CONFIRM_MUTATION)) {
  console.error(
    `[SMOKE] Refusing to run against non-local target ${RAW_BASE_URL}. ` +
      'This script creates real records. Set SMOKE_BASE_URL explicitly AND confirm the mutation ' +
      'with SMOKE_CONFIRM_MUTATION=YES (or pass --confirm-prod). No request was sent.',
  );
  process.exit(2);
}
const BASE_URL = RAW_BASE_URL;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

assert.ok(BOT_TOKEN, 'TELEGRAM_BOT_TOKEN env var is required.');
assert.ok(WEBHOOK_SECRET, 'TELEGRAM_WEBHOOK_SECRET env var is required.');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
  'base64',
);

function buildSignedInitData(user) {
  const authDate = String(Math.floor(Date.now() / 1000));
  const pairs = new Map([
    ['auth_date', authDate],
    ['query_id', `smoke-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);

  const dataCheckString = [...pairs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const params = new URLSearchParams();
  for (const [k, v] of pairs.entries()) params.set(k, v);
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

// Records created by this run, for best-effort cleanup. There is no
// shop/user delete endpoint, so the smoke shop and the two synthetic
// Telegram users remain; product/category/image are deleted and the order
// is cancelled. Every run leaves that residue — run it against production
// only when that is acceptable.
const created = { merchantToken: null, customerToken: null, shopSlug: null, categoryId: null, productId: null, imageId: null, orderId: null, orderCancelled: false };

async function cleanupCreated() {
  const attempts = [];
  if (created.orderId && !created.orderCancelled && created.customerToken && created.shopSlug) {
    attempts.push([`cancel order ${created.orderId}`, () => apiJson(`/api/v1/storefront/${created.shopSlug}/orders/${created.orderId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${created.customerToken}` },
      body: JSON.stringify({ reason: 'Smoke test cleanup' }),
    })]);
  }
  if (created.productId && created.imageId && created.merchantToken) {
    attempts.push([`delete image ${created.imageId}`, () => apiJson(`/api/v1/merchant/products/${created.productId}/images/${created.imageId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${created.merchantToken}` },
    })]);
  }
  if (created.productId && created.merchantToken) {
    attempts.push([`delete product ${created.productId}`, () => apiJson(`/api/v1/merchant/products/${created.productId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${created.merchantToken}` },
    })]);
  }
  if (created.categoryId && created.merchantToken) {
    attempts.push([`delete category ${created.categoryId}`, () => apiJson(`/api/v1/merchant/categories/${created.categoryId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${created.merchantToken}` },
    })]);
  }
  for (const [label, attempt] of attempts) {
    try {
      const { response } = await attempt();
      if (response.status >= 200 && response.status < 300) {
        console.log(`[SMOKE] Cleanup: ${label} OK`);
      } else {
        console.warn(`[SMOKE] Cleanup WARNING: ${label} returned ${response.status}; record may remain.`);
      }
    } catch (err) {
      console.warn(`[SMOKE] Cleanup WARNING: ${label} failed (${err.message}); record may remain.`);
    }
  }
  if (created.shopSlug) {
    console.warn(
      `[SMOKE] Cleanup note: shop /s/${created.shopSlug} and the synthetic smoke users remain ` +
        '(no delete endpoint exists for shops/users).',
    );
  }
}

async function run() {
  console.log(`\n[SMOKE] Running mutating API smoke suite against ${BASE_URL} (${IS_LOCAL_TARGET ? 'local' : 'NON-LOCAL, mutation confirmed'})\n`);
  console.warn('[SMOKE] WARNING: this creates a shop, category, product, image and orders on the target.');

  // 1. Health & Security Headers
  const { response: healthRes, json: health } = await apiJson('/api/v1/health');
  assert.equal(healthRes.status, 200, `Health failed: ${healthRes.status}`);
  assert.equal(health.status, 'healthy');
  assert.equal(health.database, 'up');
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(healthRes.headers.get('content-security-policy') || '', /frame-ancestors/);
  console.log('✔ [1/8] Health, DB & Nginx/Cloudflare security headers OK');

  // 2. Webhook Guard & Unauthenticated Guard
  const badWebhook = await apiJson('/api/v1/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
    body: JSON.stringify({ update_id: 1 }),
  });
  assert.equal(badWebhook.response.status, 401, 'Webhook must reject invalid secret');

  const unauthMerchant = await apiJson('/api/v1/merchants/mine');
  assert.equal(unauthMerchant.response.status, 401, 'Protected endpoint must return 401 without JWT');
  console.log('✔ [2/8] Webhook secret guard & JWT auth guard OK');

  // 3. Telegram initData Auth (Merchant & Customer)
  const merchantInitData = buildSignedInitData({ id: 991001, first_name: 'Smoke', last_name: 'Merchant', language_code: 'fa' });
  const customerInitData = buildSignedInitData({ id: 992002, first_name: 'Smoke', last_name: 'Buyer', language_code: 'fa' });

  const mLogin = await apiJson('/api/v1/auth/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: merchantInitData }),
  });
  assert.equal(mLogin.response.status, 200, `Merchant auth failed: ${JSON.stringify(mLogin.json)}`);
  let merchantToken = mLogin.json.accessToken;
  created.merchantToken = merchantToken;

  const cLogin = await apiJson('/api/v1/auth/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: customerInitData }),
  });
  assert.equal(cLogin.response.status, 200, `Customer auth failed: ${JSON.stringify(cLogin.json)}`);
  const customerToken = cLogin.json.accessToken;
  created.customerToken = customerToken;
  console.log('✔ [3/8] Telegram HMAC-SHA256 initData login & JWT issuance OK');

  // 4. Create Shop & Switch Tenant
  const shopSlug = `smoke-${crypto.randomBytes(3).toString('hex')}`;
  created.shopSlug = shopSlug;
  const shopRes = await apiJson('/api/v1/merchants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${merchantToken}` },
    body: JSON.stringify({ name: 'فروشگاه تست اسموک', slug: shopSlug, defaultLanguage: 'fa', currency: 'IRR' }),
  });
  assert.equal(shopRes.response.status, 201, `Create shop failed: ${JSON.stringify(shopRes.json)}`);

  const switchRes = await apiJson('/api/v1/auth/switch-tenant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${merchantToken}` },
    body: JSON.stringify({ tenantId: shopRes.json.id }),
  });
  assert.equal(switchRes.response.status, 200, `Switch tenant failed: ${JSON.stringify(switchRes.json)}`);
  merchantToken = switchRes.json.accessToken;
  created.merchantToken = merchantToken;
  console.log(`✔ [4/8] Shop created (/s/${shopSlug}) & tenant switched OK`);

  // 5. Category, Product (stock=5) & Real Image Upload + Serving
  const catRes = await apiJson('/api/v1/merchant/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${merchantToken}` },
    body: JSON.stringify({ name: 'نوشیدنی', nameEn: 'Drinks', slug: 'drinks', sortOrder: 0, isActive: true }),
  });
  assert.equal(catRes.response.status, 201, `Create category failed: ${JSON.stringify(catRes.json)}`);
  created.categoryId = catRes.json.id;

  const prodRes = await apiJson('/api/v1/merchant/products', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${merchantToken}` },
    body: JSON.stringify({
      categoryId: catRes.json.id,
      name: 'قهوه تست',
      nameEn: 'Test Coffee',
      description: 'تست خودکار',
      price: 150000,
      stock: 5,
      isActive: true,
    }),
  });
  assert.equal(prodRes.response.status, 201, `Create product failed: ${JSON.stringify(prodRes.json)}`);
  const productId = prodRes.json.id;
  created.productId = productId;

  const form = new FormData();
  form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'test.png');
  form.append('altText', 'Smoke test image');
  const uploadRes = await fetch(`${BASE_URL}/api/v1/merchant/products/${productId}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${merchantToken}` },
    body: form,
  });
  assert.equal(uploadRes.status, 201, `Image upload failed: ${uploadRes.status}`);
  const img = await uploadRes.json();
  created.imageId = img.id ?? null;

  const servedImg = await fetch(`${BASE_URL}${img.url}`);
  assert.equal(servedImg.status, 200, `Image not served at ${img.url}: ${servedImg.status}`);
  assert.match(servedImg.headers.get('content-type') || '', /image\/png/);
  console.log(`✔ [5/8] Category, Product (stock=5), Image upload & Nginx serving (${img.url}) OK`);

  // 6. Storefront Cart Validation & Order Placement (qty=2 -> stock should become 3)
  const validateRes = await apiJson(`/api/v1/storefront/${shopSlug}/cart/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ items: [{ productId, quantity: 2 }] }),
  });
  assert.equal(validateRes.response.status, 200, `Cart validate failed: ${JSON.stringify(validateRes.json)}`);

  const orderRes = await apiJson(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({ items: [{ productId, quantity: 2 }], note: 'Smoke test order' }),
  });
  assert.equal(orderRes.response.status, 201, `Place order failed: ${JSON.stringify(orderRes.json)}`);
  const orderId = orderRes.json.id;
  created.orderId = orderId;

  const prodAfterOrder = await apiJson(`/api/v1/merchant/products/${productId}`, {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(prodAfterOrder.json.stock, 3, `Expected stock 3 after ordering 2, got ${prodAfterOrder.json.stock}`);
  console.log('✔ [6/8] Storefront cart validation, order placement & atomic stock decrement (5 -> 3) OK');

  // 7. Edge Case: Over-ordering (qty=4 when stock=3 -> must fail with 409)
  const overOrderRes = await apiJson(`/api/v1/storefront/${shopSlug}/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({ items: [{ productId, quantity: 4 }] }),
  });
  assert.equal(overOrderRes.response.status, 409, `Expected 409 insufficient_stock, got ${overOrderRes.response.status}`);
  console.log('✔ [7/8] Edge case: Over-ordering correctly rejected with 409 Conflict');

  // 8. Cancel Order & Verify Atomic Stock Restoration (3 -> 5)
  const cancelRes = await apiJson(`/api/v1/storefront/${shopSlug}/orders/${orderId}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ reason: 'Smoke test cleanup' }),
  });
  assert.equal(cancelRes.response.status, 200, `Cancel order failed: ${JSON.stringify(cancelRes.json)}`);
  created.orderCancelled = true;

  const prodAfterCancel = await apiJson(`/api/v1/merchant/products/${productId}`, {
    headers: { Authorization: `Bearer ${merchantToken}` },
  });
  assert.equal(prodAfterCancel.json.stock, 5, `Expected stock restored to 5, got ${prodAfterCancel.json.stock}`);
  console.log('✔ [8/8] Order cancellation & atomic stock restoration (3 -> 5) OK');

  console.log('\n🎉 ALL 8 SMOKE TESTS PASSED!\n');
}

run()
  .then(async () => {
    await cleanupCreated();
  })
  .catch(async (err) => {
    console.error('\n❌ [SMOKE] FAILED:', err);
    await cleanupCreated();
    process.exit(1);
  });
