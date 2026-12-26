import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { captionSignature } from './caption-signature.mjs';

// v0.4.0-f3 — order operations and the channel loop, end to end against the real stack.
//
// What this proves (contract v0.4.0 §2.1, §2.4, §2.5, §4.2, §4.4):
//   §2.1  the six tenant flags ship ON for every new shop, remain gated by the manual off and the
//         global kill switch, and hide the merchant controls while off; the dependency graph refuses
//         a dependant whose dependency is off.
//   §2.4  order filters, the read-only bulk preview and the atomic bulk apply (all-or-nothing,
//         idempotent replay, 409 on a rejected batch with applied: 0).
//   §2.5  tracking import: preview matches without writing, apply writes carrier + tracking code
//         onto a shipped order, an unreadable workbook is refused as import_invalid_file.
//   §4.2  a real channel_post album is ingested through the webhook into one draft with two media,
//         a redelivery adds nothing, completing it creates one product with two images.
//   §4.4  publishing reaches the mock Bot API and the caption sync edits that same message when the
//         price changes — proven by the caption hash the API stores, recomputed independently here.
//
// Environment invariants this spec depends on (all satisfied by infrastructure/docker-compose.yml
// with the `e2e` profile):
//   * Telegram__ApiBaseUrl points at the telegram-mock service and the outbox worker is ON, so a
//     publish is actually delivered instead of staying `queued`;
//   * the mock answers getChat with a fixed chat id, so exactly one shop per stack may link that
//     channel. A stack that already has the channel linked (a previous run) answers
//     409 channel_already_linked — recreate the volumes before re-running.

const CHANNEL_CHAT_ID = -1001234567890;
const CHANNEL_TITLE = 'Mock Channel';
const FEATURE_KEYS = [
  'orders.quickTable',
  'orders.bulkAtomic',
  'orders.trackingImport',
  'channel.ingestion',
  'channel.publishing',
  'channel.captionSync',
];
const ALL_FLAGS_ON = Object.fromEntries(FEATURE_KEYS.map((key) => [key, true]));

// Merchant order page controls that only exist behind a flag (verified live against the built app).
const CONTROL_QUICK_TABLE = { role: 'radio', name: 'نمای جدول' };
// v0.7.0 renamed the bulk-tracking entry point to «ثبت گروهی رهگیری» (copy key
// merchant.orders.bulkTrackingAction); the old «ورود رهگیری» string no longer exists in the panel.
const CONTROL_TRACKING_IMPORT = { role: 'button', name: 'ثبت گروهی رهگیری' };
const CONTROL_BULK_SELECT = { role: 'button', name: 'انتخاب گروهی' };
const CONTROL_PAGE_READY = { role: 'button', name: 'فیلترها' };

const CURRENCY_LABEL_IRT = 'تومان';

function step(index, message) {
  console.log(`[E2E] v040 ${index} — ${message}`);
}

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v040-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

/**
 * Mirrors CurrencyDisplay.FormatAmount for an integral currency (IRT/IRR) in Persian: invariant grouping
 * (ASCII `,` between groups) with the digits mapped to Persian (U+06F0..U+06F9) — the wave's §1 price shape,
 * e.g. ۲۵۰,۰۰۰ تومان. Formatting with `en-US` alone was the drift that made the caption-hash assertion fail
 * even though the channel carried the right price.
 */
function irtLabel(amount) {
  const grouped = amount.toLocaleString('en-US');
  const persianDigits = grouped.replace(/\d/g, (digit) => String.fromCodePoint(0x06f0 + Number(digit)));
  return `${persianDigits} ${CURRENCY_LABEL_IRT}`;
}

async function request(baseUrl, pathname, { token, method = 'GET', body, headers = {}, form } = {}) {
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
  return { status: response.status, body: parsed, headers: response.headers };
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

/**
 * Releases the mock channel link this phase owns, so `v040` can run again against the same database.
 *
 * v040 links the fixed mock chat on purpose — phases 5–7 ingest, publish into and isolate a real channel post —
 * but the row used to stay active, and because the mock always answers `getChat` with one chat id a second run
 * died `409 channel_already_linked` and the whole full-stack suite was single-shot per database. The contract
 * already exposes the right tool: `DELETE /api/v1/merchant/channel/link` is tenant-scoped, idempotent (204 even
 * when nothing is linked) and soft — it sets `IsActive = false` and keeps the audit row (ChannelDraftService
 * .UnlinkAsync), so nothing is destroyed and no row is deleted.
 *
 * `strict` is passed only when the phase itself succeeded: a failed run must surface its own error, not a
 * cleanup error, so the same non-204 answer is a warning there and a hard failure otherwise.
 */
async function releaseChannelLink({ token, baseUrl }, { strict }) {
  if (!token) {
    if (strict) {
      throw new Error('v040 cleanup: no tenant token, so the channel link cannot be released.');
    }

    return;
  }

  let result;
  try {
    result = await request(baseUrl, '/api/v1/merchant/channel/link', { token, method: 'DELETE' });
  } catch (error) {
    const detail = `DELETE /api/v1/merchant/channel/link threw ${error?.message ?? error}`;
    if (strict) {
      throw new Error(`v040 cleanup failed: ${detail}. The next run would hit 409 channel_already_linked.`);
    }

    console.warn(`[E2E] v040 cleanup WARN: ${detail}; the mock chat may still be linked.`);
    return;
  }

  if (result.status === 204) {
    console.log(
      '[E2E] v040 cleanup: channel link released (204 — soft: the row is kept, IsActive = false, audit trail intact).',
    );
    return;
  }

  // 403 feature_disabled is the expected answer when the run died before the flags were restored; anything else
  // means the phase cannot be repeated, which is a failure of the phase's own contract.
  const detail = `DELETE /api/v1/merchant/channel/link → ${result.status} ${JSON.stringify(result.body ?? null)}`;
  if (strict) {
    throw new Error(`v040 cleanup failed: ${detail}. The next run would hit 409 channel_already_linked.`);
  }

  console.warn(`[E2E] v040 cleanup WARN: ${detail}; the mock chat may still be linked.`);
}

function csvForm(rows) {
  const form = new FormData();
  form.append('file', new Blob([`order_number,tracking_code,carrier\n${rows.join('\n')}\n`], { type: 'text/csv' }), 'tracking.csv');
  return form;
}

function fileForm(buffer, filename, type) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type }), filename);
  return form;
}

async function waitFor(read, predicate, { label, timeoutMs = 90_000, intervalMs = 2_000 }) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await read();
    if (predicate(last)) return last;
    if (Date.now() > deadline) {
      assert.fail(`${label}: timed out after ${timeoutMs}ms, last value ${JSON.stringify(last)?.slice(0, 600)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function openMerchantOrders({ browser, baseUrl, initData, stubTelegramBootstrap, attachErrorListeners }) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await stubTelegramBootstrap(context);
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  const page = await context.newPage();
  attachErrorListeners(page);
  await page.goto(`${baseUrl}/merchant/orders`, { waitUntil: 'networkidle' });
  await page.getByRole(CONTROL_PAGE_READY.role, { name: CONTROL_PAGE_READY.name }).waitFor({ state: 'visible', timeout: 45_000 });
  return { context, page };
}

async function controlCount(page, control) {
  return page.getByRole(control.role, { name: control.name }).count();
}

/**
 * v0.4.0 §4.1 — the phase links the mock channel and needs it active through publish and tenant isolation, so the
 * release happens here, in a `finally`, instead of at the end of the body: a mid-run throw must not leave the row
 * active behind a failed suite.
 */
export async function runV040(options) {
  const scope = { token: null, baseUrl: options.baseUrl };
  let phaseFailed = false;
  try {
    await runV040Phases(options, scope);
  } catch (error) {
    phaseFailed = true;
    throw error;
  } finally {
    await releaseChannelLink(scope, { strict: !phaseFailed });
  }
}

async function runV040Phases({
  browser,
  baseUrl,
  botToken,
  stubTelegramBootstrap,
  attachErrorListeners,
  sameOriginConsoleErrors,
  scratchDir,
}, scope) {
  assert.ok(botToken, 'v040 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  const scratch = scratchDir ?? process.env.HERMES_AGENT_WORKSPACE ?? process.env.TMPDIR ?? os.tmpdir();
  await fs.mkdir(scratch, { recursive: true });

  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v040-${suffix}`;
  const merchantUserId = 840000000 + crypto.randomInt(10_000_000);
  const merchantInit = signedInitData({ id: merchantUserId, first_name: 'V040', last_name: 'Merchant', language_code: 'fa' }, botToken);
  const buyerInit = signedInitData({ id: merchantUserId + 20_000_000, first_name: 'V040', last_name: 'Buyer', language_code: 'fa' }, botToken);

  let token = await checked(baseUrl, '/api/v1/auth/telegram', { method: 'POST', body: { initData: merchantInit } }, 200).then((body) => body.accessToken);
  const shop = await checked(
    baseUrl,
    '/api/v1/merchants',
    { token, method: 'POST', body: { name: `V040 Shop ${suffix}`, slug, defaultLanguage: 'fa', currency: 'IRT' } },
    201,
  );
  token = await checked(baseUrl, '/api/v1/auth/switch-tenant', { token, method: 'POST', body: { tenantId: shop.id } }, 200).then((body) => body.accessToken);
  scope.token = token; // the wrapper's `finally` releases this tenant's channel link
  const buyerToken = await checked(baseUrl, '/api/v1/auth/telegram', { method: 'POST', body: { initData: buyerInit } }, 200).then((body) => body.accessToken);

  // ---------------------------------------------------------------------------------------------
  // 1. Every flag starts off, and off means off at the API and in the UI.
  // ---------------------------------------------------------------------------------------------
  step(1, 'a fresh shop ships with all six v0.4.0 features on; turning two off gates the API and hides their controls');
  const freshFlags = await checked(baseUrl, '/api/v1/merchant/features', { token }, 200);
  for (const key of FEATURE_KEYS) {
    assert.equal(freshFlags.flags?.[key], true, `flag ${key} must default to true, got ${JSON.stringify(freshFlags.flags?.[key])}`);
  }
  assert.deepEqual(Object.keys(freshFlags.flags ?? {}).sort(), [...FEATURE_KEYS].sort(), 'GET /features must report every known key');

  // v0.5.0 — the default is on now, so a "flag off" assertion has to turn the flag off first; the manual
  // off itself is part of the contract and must stick exactly for the keys asked for.
  const gatedOff = await checked(
    baseUrl,
    '/api/v1/merchant/features',
    { token, method: 'PUT', body: { flags: { 'orders.bulkAtomic': false, 'orders.trackingImport': false } } },
    200,
  );
  assert.equal(gatedOff.flags['orders.bulkAtomic'], false, 'a manual off must stick');
  assert.equal(gatedOff.flags['orders.trackingImport'], false, 'a manual off must stick');
  assert.deepEqual(
    Object.entries(gatedOff.flags ?? {}).filter(([, on]) => on).map(([key]) => key).sort(),
    FEATURE_KEYS.filter((key) => key !== 'orders.bulkAtomic' && key !== 'orders.trackingImport').sort(),
    'turning two flags off must leave the other four on',
  );

  const bulkGated = await request(baseUrl, '/api/v1/merchant/orders/bulk-status', {
    token,
    method: 'POST',
    headers: { 'Idempotency-Key': `v040-gated-${crypto.randomUUID()}` },
    body: { orderIds: [crypto.randomUUID()], targetStatus: 'Cancelled', mode: 'atomic' },
  });
  assert.equal(bulkGated.status, 403, 'bulk status must be refused while orders.bulkAtomic is off');
  assert.equal(bulkGated.body.code, 'feature_disabled', `expected feature_disabled, got ${JSON.stringify(bulkGated.body)}`);
  assert.equal(bulkGated.body.feature, 'orders.bulkAtomic');

  const importGated = await request(baseUrl, '/api/v1/merchant/orders/tracking-import/preview', {
    token,
    method: 'POST',
    form: csvForm(['1,TRKGATED1,Tipax']),
  });
  assert.equal(importGated.status, 403, 'tracking import must be refused while orders.trackingImport is off');
  assert.equal(importGated.body.code, 'feature_disabled');
  assert.equal(importGated.body.feature, 'orders.trackingImport');

  let ui = await openMerchantOrders({ browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners });
  try {
    // orders.quickTable is still on, so its control must survive while the two order flags are off.
    assert.equal(
      await controlCount(ui.page, CONTROL_QUICK_TABLE),
      1,
      'the quick-table control must render while orders.quickTable is on',
    );
    for (const control of [CONTROL_TRACKING_IMPORT, CONTROL_BULK_SELECT]) {
      assert.equal(
        await controlCount(ui.page, control),
        0,
        `${control.role} "${control.name}" must not render while its flag is off`,
      );
    }
    console.log('[E2E] v040 1 PASS: six flags default on; two explicit offs ⇒ 403 feature_disabled and no gated control in the UI.');
  } finally {
    await ui.context.close();
  }

  // ---------------------------------------------------------------------------------------------
  // 2. The dependency graph refuses a dependant first; enabling the six flags reveals the controls.
  // ---------------------------------------------------------------------------------------------
  step(2, 'channel.publishing without channel.ingestion is refused, then the full map is accepted and the UI reveals the controls');
  // v0.5.0 — the dependency only bites when the dependency is genuinely off, so build that state explicitly:
  // publishing (and its own dependant captionSync) off first, then ingestion, then the dependant tries to return.
  await checked(
    baseUrl,
    '/api/v1/merchant/features',
    { token, method: 'PUT', body: { flags: { 'channel.publishing': false, 'channel.captionSync': false } } },
    200,
  );
  await checked(
    baseUrl,
    '/api/v1/merchant/features',
    { token, method: 'PUT', body: { flags: { 'channel.ingestion': false } } },
    200,
  );
  const dependency = await request(baseUrl, '/api/v1/merchant/features', {
    token,
    method: 'PUT',
    body: { flags: { 'channel.publishing': true } },
  });
  assert.equal(dependency.status, 400, `a dependant without its dependency must be refused, got ${dependency.status}`);
  assert.equal(dependency.body.code, 'feature_dependency_unmet', `expected feature_dependency_unmet, got ${JSON.stringify(dependency.body)}`);

  const stillOff = await checked(baseUrl, '/api/v1/merchant/features', { token }, 200);
  assert.equal(stillOff.flags['channel.publishing'], false, 'a refused update must not be partially applied');
  assert.equal(stillOff.flags['channel.ingestion'], false, 'a refused update must not switch the dependency on either');

  const enabled = await checked(baseUrl, '/api/v1/merchant/features', { token, method: 'PUT', body: { flags: ALL_FLAGS_ON } }, 200);
  for (const key of FEATURE_KEYS) {
    assert.equal(enabled.flags?.[key], true, `flag ${key} must be on after the update`);
  }

  ui = await openMerchantOrders({ browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners });
  try {
    // The bulk-select trigger belongs to the table toolbar, so it only exists once rows do — it is
    // asserted at the end of block 3, after the orders are seeded.
    for (const control of [CONTROL_QUICK_TABLE, CONTROL_TRACKING_IMPORT]) {
      assert.equal(
        await controlCount(ui.page, control),
        1,
        `${control.role} "${control.name}" must render once its flag is on`,
      );
    }
    console.log('[E2E] v040 2 PASS: feature_dependency_unmet then all six on; quick table and import entry are visible.');
  } finally {
    await ui.context.close();
  }

  // ---------------------------------------------------------------------------------------------
  // Fixtures: a taxonomy leaf, a product, a shipping method, a buyer address.
  // v0.11.0 PR-2 cutover: no legacy tenant category is created anywhere; both the fixture product and the
  // channel draft are linked to a real global taxonomy leaf instead (contract §4.3/§6.2).
  // ---------------------------------------------------------------------------------------------
  const draftLeaf = (await checked(
    baseUrl,
    '/api/v1/taxonomy/leaves?search=',
    { token, method: 'GET' },
    200,
  )).find((leaf) => leaf.slug === 'other-products');
  assert.ok(draftLeaf, 'the seeded other-products catch-all leaf must exist');
  const product = await checked(
    baseUrl,
    '/api/v1/merchant/products',
    {
      token,
      method: 'POST',
      body: { globalCategoryId: draftLeaf.id, name: 'محصول و۴', nameEn: 'V040 product', price: 300000, stock: 60, isActive: true },
    },
    201,
  );
  await checked(
    baseUrl,
    '/api/v1/merchant/shipping-methods',
    { token, method: 'POST', body: { name: 'پیک و۴', price: 0, isPayAtDestination: false } },
    201,
  );
  const address = await checked(
    baseUrl,
    `/api/v1/storefront/${slug}/addresses`,
    {
      token: buyerToken,
      method: 'POST',
      body: {
        title: 'خانه',
        recipientName: 'گیرنده و۴',
        phone: '+989120000040',
        province: 'تهران',
        city: 'تهران',
        addressLine: 'خیابان و۴ ۴',
        postalCode: '1111111111',
        isDefault: true,
      },
    },
    201,
  );

  const orderBody = (overrides = {}) => ({
    items: [{ productId: product.id, quantity: 1 }],
    addressId: address.id,
    paymentMethod: 'PayOnDelivery',
    // v0.5.0 — the buyer phone is mandatory on every payment method; Persian digits must normalise.
    phone: '۰۹۱۲۳۴۵۶۷۸۹',
    ...overrides,
  });

  // The phone gate is proven before the happy path: no number and a malformed number are both refused,
  // with the stable codes the checkout copy maps, and no order is created.
  const missingPhone = await request(baseUrl, `/api/v1/storefront/${slug}/orders`, {
    token: buyerToken,
    method: 'POST',
    headers: { 'Idempotency-Key': `v050-phone-${crypto.randomUUID()}` },
    body: orderBody({ phone: null }),
  });
  assert.equal(missingPhone.status, 400, `an order without a phone must be refused, got ${missingPhone.status}`);
  assert.equal(missingPhone.body.code, 'phone_required', `expected phone_required, got ${JSON.stringify(missingPhone.body)}`);

  const badPhone = await request(baseUrl, `/api/v1/storefront/${slug}/orders`, {
    token: buyerToken,
    method: 'POST',
    headers: { 'Idempotency-Key': `v050-phone-${crypto.randomUUID()}` },
    body: orderBody({ phone: '12345' }),
  });
  assert.equal(badPhone.status, 400, `a malformed phone must be refused, got ${badPhone.status}`);
  assert.equal(badPhone.body.code, 'invalid_phone', `expected invalid_phone, got ${JSON.stringify(badPhone.body)}`);

  const placeOrder = async () =>
    checked(
      baseUrl,
      `/api/v1/storefront/${slug}/orders`,
      {
        token: buyerToken,
        method: 'POST',
        headers: { 'Idempotency-Key': `v040-order-${crypto.randomUUID()}` },
        body: orderBody(),
      },
      201,
    );

  // ---------------------------------------------------------------------------------------------
  // 3. Order operations: filters, a preview that mutates nothing, an atomic apply that is idempotent.
  // ---------------------------------------------------------------------------------------------
  step(3, 'order filters, read-only bulk preview, atomic apply with idempotent replay, and a rejected batch');
  const orders = [];
  for (let index = 0; index < 4; index += 1) {
    const placed = await placeOrder();
    assert.equal(placed.status, 'Confirmed', `a freshly placed order must be Confirmed, got ${placed.status}`);
    orders.push(placed);
  }
  const [o1, o2, o3, o4] = orders;
  console.log(`[E2E] v040 3a placed orders ${orders.map((order) => `#${order.orderNumber}`).join(', ')}`);

  const listOrders = async (query) => checked(baseUrl, `/api/v1/merchant/orders?${query}&pageSize=50`, { token }, 200);

  const byStatus = await listOrders('status=Confirmed');
  for (const order of orders) {
    assert.ok(byStatus.items.some((item) => item.id === order.id), `status=Confirmed must include #${order.orderNumber}`);
  }

  const now = Date.now();
  const byDate = await listOrders(
    `fromDate=${encodeURIComponent(new Date(now - 3_600_000).toISOString())}&toDate=${encodeURIComponent(new Date(now + 3_600_000).toISOString())}`,
  );
  for (const order of orders) {
    assert.ok(byDate.items.some((item) => item.id === order.id), `the date window must include #${order.orderNumber}`);
  }

  const byQuery = await listOrders(`q=${o3.orderNumber}`);
  assert.equal(byQuery.total, 1, `q=#${o3.orderNumber} must resolve to exactly one order, got ${byQuery.total}`);
  assert.equal(byQuery.items[0].id, o3.id, 'q must resolve to the order number it was given');

  await checked(baseUrl, `/api/v1/merchant/orders/${o4.id}/status`, { token, method: 'PATCH', body: { status: 'Preparing' } }, 200);
  const shipped = await checked(
    baseUrl,
    `/api/v1/merchant/orders/${o4.id}/status`,
    { token, method: 'PATCH', body: { status: 'Shipped', carrierName: 'Tipax' } },
    200,
  );
  assert.equal(shipped.status, 'Shipped', 'the shipped transition must land');
  assert.equal(shipped.carrierName, 'Tipax');

  const byCarrier = await listOrders('carrier=Tipax');
  assert.equal(byCarrier.total, 1, `carrier=Tipax must resolve to the shipped order only, got ${byCarrier.total}`);
  assert.equal(byCarrier.items[0].id, o4.id);

  const bulkIds = [o1.id, o2.id, o3.id];
  const beforePreview = new Map();
  for (const order of [o1, o2, o3]) {
    const detail = await checked(baseUrl, `/api/v1/merchant/orders/${order.id}`, { token }, 200);
    beforePreview.set(order.id, { status: detail.status, rowVersion: detail.rowVersion });
  }

  const preview = await checked(
    baseUrl,
    '/api/v1/merchant/orders/bulk-status/preview',
    { token, method: 'POST', body: { orderIds: bulkIds, targetStatus: 'Cancelled', mode: 'atomic' } },
    200,
  );
  assert.equal(preview.mode, 'atomic');
  assert.equal(preview.totalCount, 3);
  assert.equal(preview.invalidCount, 0, `every selected order must be a legal cancellation, got ${JSON.stringify(preview.items)}`);
  assert.ok(preview.items.every((item) => item.valid === true), 'a preview item must be marked valid');

  for (const order of [o1, o2, o3]) {
    const after = await checked(baseUrl, `/api/v1/merchant/orders/${order.id}`, { token }, 200);
    const before = beforePreview.get(order.id);
    assert.equal(after.status, before.status, `the preview must not change #${order.orderNumber}`);
    assert.equal(after.rowVersion, before.rowVersion, `the preview must not touch rowVersion of #${order.orderNumber}`);
  }

  const bulkKey = `v040-bulk-${crypto.randomUUID()}`;
  const bulkBody = { orderIds: bulkIds, targetStatus: 'Cancelled', mode: 'atomic' };
  const applied = await checked(
    baseUrl,
    '/api/v1/merchant/orders/bulk-status',
    { token, method: 'POST', headers: { 'Idempotency-Key': bulkKey }, body: bulkBody },
    200,
  );
  assert.equal(applied.mode, 'atomic');
  assert.equal(applied.applied, 3, `an atomic apply must land all three, got ${applied.applied}`);
  assert.equal(applied.rejected, 0);
  assert.equal(applied.results.filter((result) => result.succeeded).length, 3);

  const replayed = await request(baseUrl, '/api/v1/merchant/orders/bulk-status', {
    token,
    method: 'POST',
    headers: { 'Idempotency-Key': bulkKey },
    body: bulkBody,
  });
  assert.equal(replayed.status, 200, 'a replay must answer the stored result, not re-apply');
  assert.deepEqual(replayed.body, applied, 'the replay must return the same body as the first call');
  assert.equal(replayed.headers.get('idempotent-replay'), 'true', 'the replay must be marked Idempotent-Replay: true');

  for (const order of [o1, o2, o3]) {
    const detail = await checked(baseUrl, `/api/v1/merchant/orders/${order.id}`, { token }, 200);
    assert.equal(detail.status, 'Cancelled', `#${order.orderNumber} must be Cancelled after the atomic apply`);
  }

  const rejected = await request(baseUrl, '/api/v1/merchant/orders/bulk-status', {
    token,
    method: 'POST',
    headers: { 'Idempotency-Key': `v040-bulk-bad-${crypto.randomUUID()}` },
    body: { orderIds: [o4.id, crypto.randomUUID()], targetStatus: 'Cancelled', mode: 'atomic' },
  });
  assert.equal(rejected.status, 409, 'an atomic batch with an unknown order must be refused as a whole');
  assert.equal(rejected.body.code, 'bulk_atomic_rejected');
  assert.equal(rejected.body.applied, 0, 'a rejected atomic batch must apply nothing');
  assert.equal(rejected.body.mode, 'atomic');
  const notFound = rejected.body.results?.find((result) => result.errorCode === 'order_not_found');
  assert.ok(notFound, `the rejected batch must report the unknown order, got ${JSON.stringify(rejected.body.results)}`);
  const o4After = await checked(baseUrl, `/api/v1/merchant/orders/${o4.id}`, { token }, 200);
  assert.equal(o4After.status, 'Shipped', 'a rejected atomic batch must leave the other order untouched');

  console.log('[E2E] v040 3 PASS: filters, side-effect-free preview, atomic apply + replay, 409 with applied: 0.');

  // The bulk-select trigger lives in the table toolbar, so it is only assertable once rows exist.
  ui = await openMerchantOrders({ browser, baseUrl, initData: merchantInit, stubTelegramBootstrap, attachErrorListeners });
  try {
    assert.equal(
      await controlCount(ui.page, CONTROL_BULK_SELECT),
      1,
      'the bulk-select trigger must render on the table toolbar once the shop has orders',
    );
  } finally {
    await ui.context.close();
  }

  // ---------------------------------------------------------------------------------------------
  // 4. Tracking import: match in the preview, write on apply, refuse an unreadable workbook.
  // ---------------------------------------------------------------------------------------------
  step(4, 'tracking import previews a match without writing, applies carrier + code to a shipped order, refuses a bad file');
  const trackingCode = 'TRK-IMPORT-1';
  const csvPath = path.join(scratch, `v040-tracking-${suffix}.csv`);
  await fs.writeFile(csvPath, `order_number,tracking_code,carrier\n${o4.orderNumber},${trackingCode},Post\n`, 'utf8');
  const csvBuffer = await fs.readFile(csvPath);

  const uploadCsv = () => fileForm(csvBuffer, `v040-tracking-${suffix}.csv`, 'text/csv');

  const importPreview = await checked(
    baseUrl,
    '/api/v1/merchant/orders/tracking-import/preview',
    { token, method: 'POST', form: uploadCsv() },
    200,
  );
  assert.equal(importPreview.counts.total, 1, 'the preview must count one data row');
  assert.equal(importPreview.counts.matched, 1, `the shipped order must match, got ${JSON.stringify(importPreview.rows)}`);
  assert.equal(importPreview.counts.invalid, 0, `a shippable row must not be invalid, got ${JSON.stringify(importPreview.rows)}`);
  assert.equal(importPreview.rows[0].match, true);
  assert.equal(importPreview.rows[0].orderId, o4.id);
  assert.equal(importPreview.rows[0].errorCode, null);

  const beforeImport = await checked(baseUrl, `/api/v1/merchant/orders/${o4.id}`, { token }, 200);
  assert.notEqual(beforeImport.trackingCode, trackingCode, 'the preview must not have written the tracking code');

  const importApplied = await checked(
    baseUrl,
    '/api/v1/merchant/orders/tracking-import',
    { token, method: 'POST', headers: { 'Idempotency-Key': `v040-import-${crypto.randomUUID()}` }, form: uploadCsv() },
    200,
  );
  assert.equal(importApplied.applied, 1, `the apply must write one row, got ${JSON.stringify(importApplied)}`);
  assert.equal(importApplied.rejected, 0);

  const afterImport = await checked(baseUrl, `/api/v1/merchant/orders/${o4.id}`, { token }, 200);
  assert.equal(afterImport.trackingCode, trackingCode, 'the applied tracking code must be on the order');
  assert.equal(afterImport.carrierName, 'Post', 'the applied carrier must be on the order');

  const brokenWorkbook = Buffer.concat([Buffer.from('PK\u0003\u0004', 'binary'), Buffer.from('this is not a workbook', 'utf8')]);
  const broken = await request(baseUrl, '/api/v1/merchant/orders/tracking-import/preview', {
    token,
    method: 'POST',
    form: fileForm(brokenWorkbook, 'broken.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
  });
  assert.equal(broken.status, 400, 'an unreadable workbook must be refused');
  assert.equal(broken.body.code, 'import_invalid_file', `expected import_invalid_file, got ${JSON.stringify(broken.body)}`);

  console.log(`[E2E] v040 4 PASS: preview matched #${o4.orderNumber}, apply wrote ${trackingCode}/Post, bad workbook ⇒ 400 import_invalid_file.`);

  // ---------------------------------------------------------------------------------------------
  // 5. Channel ingestion: one album ⇒ one draft with two media, a redelivery adds nothing.
  // ---------------------------------------------------------------------------------------------
  step(5, 'connecting the mock channel, ingesting a channel_post album, rejecting a redelivery, completing the draft');
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  assert.ok(webhookSecret, 'v040 needs TELEGRAM_WEBHOOK_SECRET to call the webhook');

  const linkChannel = async (body) => {
    const result = await request(baseUrl, '/api/v1/merchant/channel/connect', { token, method: 'POST', body });
    if (result.status === 409 && result.body?.code === 'channel_already_linked') {
      assert.fail(
        'the telegram-mock chat id is owned by the shop of an earlier v040 run on this database. ' +
          'This phase releases its own link in a finally block (DELETE /api/v1/merchant/channel/link → 204), ' +
          'but that endpoint is soft by design — it keeps the row and only clears IsActive — and ' +
          'ChannelDraftService.ConnectAsync looks the row up with IgnoreQueryFilters and throws ' +
          'channel_already_linked whenever it belongs to ANOTHER tenant, inactive or not. So one chat id can ' +
          'be bound by exactly one tenant for the life of the database: use a fresh database, or park the stale ' +
          'row with UPDATE "ChannelLinks" SET "ChatId" = <an unused id>, "IsActive" = false ' +
          'WHERE "ChatId" = -1001234567890;',
      );
    }
    assert.equal(
      result.status,
      200,
      `channel connect ${JSON.stringify(body)} must succeed, got ${result.status} ${JSON.stringify(result.body)}`,
    );
    return result.body;
  };

  // v0.5.0 — the production defect was a UI request carrying an @username that the API rejected as
  // channel_invalid. Both accepted reference forms are proven end to end; the mock answers any getChat
  // with the same fixed channel, so the link form is exercised after an explicit unlink.
  let connect = await linkChannel({ handle: '@jarasapp_official' });
  assert.equal(connect.chatId, CHANNEL_CHAT_ID, 'the @handle must resolve to the mock channel id');
  assert.equal(connect.isActive, true, 'a connected channel must be active');
  assert.equal(connect.title, CHANNEL_TITLE, 'the title must come from the Bot API getChat, not from the request');

  await checked(baseUrl, '/api/v1/merchant/channel/link', { token, method: 'DELETE' }, 204);
  connect = await linkChannel({ handle: 'https://t.me/jarasapp_official' });
  assert.equal(connect.chatId, CHANNEL_CHAT_ID, 'the t.me link must resolve to the same mock channel');
  assert.equal(connect.isActive, true, 'the relinked channel must be active');

  const mediaGroupId = `v040-album-${suffix}`;
  // ChannelCaptionParser takes the first digit run of the whole caption as the price, so the title must
  // stay digit-free or it would shadow the price line.
  const captionTitle = 'محصول کانالی کاوش';
  const captionBody = `${captionTitle}\nقیمت: 250000 تومان`;
  const baseChannelPost = {
    chat: { id: CHANNEL_CHAT_ID, type: 'channel', title: CHANNEL_TITLE, username: 'mock_channel' },
    date: Math.floor(Date.now() / 1000),
    media_group_id: mediaGroupId,
    caption: captionBody,
  };
  const albumPartOne = {
    update_id: crypto.randomInt(1_000_000_000),
    channel_post: {
      ...baseChannelPost,
      message_id: 4241,
      photo: [{ file_id: `v040-photo-a-${suffix}`, file_unique_id: `a-${suffix}`, width: 1280, height: 1280 }],
    },
  };
  const albumPartTwo = {
    update_id: albumPartOne.update_id + 1,
    channel_post: {
      ...baseChannelPost,
      message_id: 4242,
      photo: [{ file_id: `v040-photo-b-${suffix}`, file_unique_id: `b-${suffix}`, width: 1280, height: 1280 }],
    },
  };

  const deliver = async (update) => {
    const result = await request(baseUrl, '/api/v1/telegram/webhook', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': webhookSecret },
      body: update,
    });
    assert.equal(result.status, 200, `the webhook must ack update ${update.update_id}, got ${result.status}`);
    return result;
  };

  await deliver(albumPartOne);
  await deliver(albumPartTwo);

  const listDrafts = async () => checked(baseUrl, '/api/v1/merchant/channel/drafts?limit=50', { token }, 200);
  // Ingestion debounces an album (~2s) and the draft starts as `collecting`; wait for the state the
  // contract promises once every message of the media group has landed.
  const draftsAfterIngest = await waitFor(
    listDrafts,
    (body) => body.items?.length === 1 && body.items[0].status === 'ready',
    { label: 'the album must become one ready draft', timeoutMs: 90_000 },
  );

  // One album is one draft carrying two media rows: ChannelIngestionService aggregates by
  // media_group_id, so "two rows" in the contract are the two source messages inside the draft.
  assert.equal(draftsAfterIngest.items.length, 1, `the album must produce exactly one draft, got ${JSON.stringify(draftsAfterIngest.items)}`);
  const draftSummary = draftsAfterIngest.items[0];
  assert.equal(draftSummary.status, 'ready', `the draft must be ready after both messages, got ${draftSummary.status}`);
  assert.equal(draftSummary.mediaCount, 2, 'the draft must carry both photos of the album');
  assert.equal(draftSummary.firstMessageId, albumPartOne.channel_post.message_id);
  assert.equal(draftSummary.price, 250000, 'the price must be parsed out of the caption');
  assert.equal(draftSummary.title, captionTitle, 'the title must be the first caption line');

  const draft = await checked(baseUrl, `/api/v1/merchant/channel/drafts/${draftSummary.id}`, { token }, 200);
  assert.deepEqual(
    draft.sourceMessageIds,
    [albumPartOne.channel_post.message_id, albumPartTwo.channel_post.message_id],
    'the draft must remember both source messages',
  );
  assert.equal(draft.media.length, 2, 'both photos must be recorded');
  assert.ok(draft.media.every((item) => item.stored === true), 'both photos must be stored, never a bot path');
  assert.ok(draft.media.every((item) => item.kind === 'photo'), 'the album items are photos');

  const channelStatus = await checked(baseUrl, '/api/v1/merchant/channel', { token }, 200);
  assert.equal(channelStatus.session?.status, 'open', 'the ingestion session must be open');
  assert.equal(channelStatus.session?.draftCount, 1, 'the session must count the one draft of the album');
  assert.equal(channelStatus.flags?.captionSync, true, 'the channel must report caption sync as enabled');

  await deliver(albumPartOne);
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const draftsAfterReplay = await listDrafts();
  assert.equal(
    draftsAfterReplay.items.length,
    1,
    `a redelivered update must not create a second draft, got ${JSON.stringify(draftsAfterReplay.items.map((item) => item.id))}`,
  );
  assert.equal(draftsAfterReplay.items[0].id, draftSummary.id, 'the redelivery must not replace the draft either');

  const patchedDraft = await checked(
    baseUrl,
    `/api/v1/merchant/channel/drafts/${draftSummary.id}`,
    { token, method: 'PATCH', body: { globalCategoryId: draftLeaf.id } },
    200,
  );
  assert.equal(patchedDraft.globalCategoryId, draftLeaf.id, 'the merchant must be able to attach the taxonomy leaf the draft needs');
  assert.equal(Object.hasOwn(patchedDraft, 'categoryId'), false, 'the draft must not expose a legacy tenant category field');

  const completion = await checked(
    baseUrl,
    '/api/v1/merchant/channel/drafts/complete',
    { token, method: 'POST', body: { ids: [draftSummary.id] } },
    200,
  );
  assert.equal(completion.failed.length, 0, `completing a ready draft must not fail, got ${JSON.stringify(completion.failed)}`);
  assert.equal(completion.completed.length, 1);
  const createdProductId = completion.completed[0].productId;
  assert.equal(completion.completed[0].draftId, draftSummary.id);

  const createdProduct = await checked(baseUrl, `/api/v1/merchant/products/${createdProductId}`, { token }, 200);
  assert.equal(createdProduct.price, 250000, 'the product must inherit the parsed price');
  assert.ok(createdProduct.primaryImageUrl, 'the product must have a primary image');
  // v0.11.0 PR-2 §4.3: the completion must carry the taxonomy leaf the draft was patched with, and the
  // product must end up on that leaf — never on a legacy tenant category.
  assert.equal(createdProduct.globalCategoryId, draftLeaf.id, 'the completed product must inherit the draft taxonomy leaf');
  assert.equal(Object.hasOwn(createdProduct, 'categoryId'), false, 'the completed product must not expose a legacy tenant category field');
  const storefrontProduct = await checked(baseUrl, `/api/v1/storefront/${slug}/products/${createdProductId}`, { token: buyerToken }, 200);
  assert.equal(storefrontProduct.images.length, 2, `the product must carry both album photos, got ${storefrontProduct.images.length}`);

  console.log(`[E2E] v040 5 PASS: album ⇒ one draft (2 media, dedup on replay) ⇒ product ${createdProductId} with 2 images.`);

  // ---------------------------------------------------------------------------------------------
  // 6. Publishing and caption sync against the mock Bot API.
  // ---------------------------------------------------------------------------------------------
  step(6, 'publishing the drafted product, then proving the price change edits the same post');
  const publishKey = `v040-publish-${crypto.randomUUID()}`;
  const published = await checked(
    baseUrl,
    '/api/v1/merchant/channel/posts/publish',
    { token, method: 'POST', headers: { 'Idempotency-Key': publishKey }, body: { productId: createdProductId } },
    202,
  );
  assert.equal(published.queued, true, 'publish must answer 202 with queued: true');
  assert.equal(published.idempotencyKey, publishKey);
  assert.ok(Number.isInteger(published.revision) && published.revision >= 0, `the first publish must carry a revision, got ${published.revision}`);

  const readPost = async () => request(baseUrl, `/api/v1/merchant/channel/posts?productId=${createdProductId}`, { token });
  const livePost = await waitFor(
    async () => readPost().then((result) => result.body),
    (body) => body?.status === 'published',
    { label: 'the post must reach the channel', timeoutMs: 120_000 },
  );

  assert.equal(livePost.chatId, CHANNEL_CHAT_ID, 'the post must land in the connected channel');
  assert.ok(Array.isArray(livePost.messageIds) && livePost.messageIds.length >= 1, 'a delivered post must record its message ids');
  // null is omitted from the JSON when there is no error, so "absent" and "null" are the same success state.
  assert.ok(livePost.lastError == null, `a delivered post must not carry an error, got ${livePost.lastError}`);
  const initialPriceLabel = irtLabel(250000);
  // The fingerprint covers the whole rendered caption — format version, title, price, compare-at, sold-out
  // label, every spec row, the description and the CTA — so the expectation has to be built from the same
  // inputs the server hashes. The recipe itself (field order, U+001F join, labels, SHA-256) lives in exactly
  // one place, frontend/e2e/caption-signature.mjs, because a second hand-written copy is what drifted when
  // v0.4.1 changed ChannelPostCaption.Signature. Never inline it here again.
  const expectedCaptionHash = (price, priceLabel, descriptionText) => {
    // ChannelPublishCaption.Describe: compare-at is `DiscountBasePrice ?? CompareAtPrice`, and only counts
    // when it is strictly above the selling price.
    const compareBase = createdProduct.discountBasePrice ?? createdProduct.compareAtPrice;
    return captionSignature({
      title: captionTitle,
      priceLabel,
      compareAtLabel: compareBase != null && compareBase > price ? irtLabel(compareBase) : '',
      // ChannelPublishCaption.IsSoldOut — a product with no stock shows «ناموجود» instead of a price line,
      // and that label participates in the fingerprint.
      isSoldOut: (createdProduct.stock ?? 0) <= 0,
      specifications: createdProduct.specifications ?? [],
      description: descriptionText,
      isPersian: shop.defaultLanguage === 'fa',
    });
  };
  const draftDescription = createdProduct.description ?? '';
  assert.equal(
    livePost.captionHash,
    expectedCaptionHash(createdProduct.price, initialPriceLabel, draftDescription),
    `the stored caption hash must be the hash of title + "${initialPriceLabel}" + the sold-out/spec/description/CTA fields — that is how the next assertions prove the caption body`,
  );
  // The row the merchant sees must be a real post, not a placeholder: a 0001-01-01 timestamp is the signature of an
  // entity written without a clock.
  const publishedAt = Date.parse(livePost.updatedAt);
  assert.ok(Number.isFinite(publishedAt), `the post must carry a parseable updatedAt, got ${livePost.updatedAt}`);
  assert.ok(publishedAt > Date.parse('2024-01-01T00:00:00Z'), `the post timestamp must be real, got ${livePost.updatedAt}`);
  assert.ok(Date.now() - publishedAt < 15 * 60_000, `the post timestamp must be this run's, got ${livePost.updatedAt}`);

  // ---------------------------------------------------------------------------------------------
  // 6b. Description-only edit (the wave's caption fix): the description is part of the fingerprint, so
  //     changing nothing else must produce exactly the next revision on the same message.
  // ---------------------------------------------------------------------------------------------
  const descriptionEdit = `توضیح ویرایش‌شده و۰٫۴ ${suffix} — پیشنهاد ویژه`;
  const patched = await checked(
    baseUrl,
    `/api/v1/merchant/products/${createdProductId}`,
    // v0.11.0 PR-3 (contract §9.8 A7): globalCategoryId is required on update too — echo the
    // unchanged leaf so this stays a description-only write.
    { token, method: 'PATCH', body: { globalCategoryId: createdProduct.globalCategoryId, description: descriptionEdit } },
    200,
  );
  assert.equal(patched.description, descriptionEdit, 'the PATCH must be a description-only write');
  assert.equal(patched.price, 250000, 'the description edit must not move the price');
  assert.equal(patched.name, createdProduct.name, 'the description edit must not move the title');

  const descriptionPost = await waitFor(
    async () => readPost().then((result) => result.body),
    (body) => (body?.publishedRevision ?? 0) === livePost.publishedRevision + 1,
    { label: 'a description-only edit must produce exactly the next revision', timeoutMs: 120_000 },
  );
  assert.equal(descriptionPost.status, 'edited', `the description sync must edit the post, got ${descriptionPost.status}`);
  assert.deepEqual(descriptionPost.messageIds, livePost.messageIds, 'the description edit must target the existing message');
  assert.ok(descriptionPost.lastError == null, `the description edit must be accepted, got ${descriptionPost.lastError}`);
  assert.equal(
    descriptionPost.captionHash,
    expectedCaptionHash(createdProduct.price, initialPriceLabel, descriptionEdit),
    'the stored fingerprint must now hash title + price + spec rows + the NEW description',
  );
  assert.notEqual(descriptionPost.captionHash, livePost.captionHash, 'the description must participate in the caption fingerprint');

  const beforeEdit = descriptionPost;
  const newPrice = 275000;
  await checked(
    baseUrl,
    `/api/v1/merchant/products/${createdProductId}`,
    {
      token,
      method: 'PATCH',
      body: {
        globalCategoryId: createdProduct.globalCategoryId,
        name: createdProduct.name,
        nameEn: createdProduct.nameEn ?? '',
        // Keep the description the previous step just wrote: sending the draft's old text here would silently
        // revert it and make the hash assertion below pass for the wrong reason.
        description: descriptionEdit,
        price: newPrice,
        isActive: true,
      },
    },
    200,
  );

  const editedPost = await waitFor(
    async () => readPost().then((result) => result.body),
    (body) => (body?.publishedRevision ?? 0) > beforeEdit.publishedRevision,
    { label: 'the caption sync must edit the post', timeoutMs: 120_000 },
  );

  // A caption sync is its own terminal state in the post lifecycle: the message is edited in place, so the
  // row moves published → edited while keeping the same message ids.
  assert.equal(editedPost.status, 'edited', `a synced caption must move the post to edited, got ${editedPost.status}`);
  assert.deepEqual(editedPost.messageIds, beforeEdit.messageIds, 'the edit must target the existing message, not a new one');
  assert.ok(editedPost.lastError == null, `the caption edit must be accepted by the Bot API, got ${editedPost.lastError}`);
  const newPriceLabel = irtLabel(newPrice);
  assert.equal(
    editedPost.captionHash,
    expectedCaptionHash(newPrice, newPriceLabel, descriptionEdit),
    `the caption must now carry "${newPriceLabel}" on top of the edited description: the stored hash is the hash of the whole rendered body`,
  );
  assert.notEqual(editedPost.captionHash, beforeEdit.captionHash, 'the price change must change the caption fingerprint');

  console.log(
    `[E2E] v040 6 PASS: published as ${JSON.stringify(beforeEdit.messageIds)}, caption hash ${beforeEdit.captionHash.slice(0, 12)} → ${editedPost.captionHash.slice(0, 12)} (${newPriceLabel}).`,
  );

  // ---------------------------------------------------------------------------------------------
  // 7. Tenant isolation: the second shop sees neither the draft, the post nor the order.
  // ---------------------------------------------------------------------------------------------
  step(7, 'a second tenant cannot read the first tenant draft, post or order');
  const otherUserId = merchantUserId + 40_000_000;
  const otherInit = signedInitData({ id: otherUserId, first_name: 'V040', last_name: 'Other', language_code: 'fa' }, botToken);
  let otherToken = await checked(baseUrl, '/api/v1/auth/telegram', { method: 'POST', body: { initData: otherInit } }, 200).then((body) => body.accessToken);
  const otherShop = await checked(
    baseUrl,
    '/api/v1/merchants',
    { token: otherToken, method: 'POST', body: { name: `V040 Other ${suffix}`, slug: `v040o-${suffix}`, defaultLanguage: 'fa', currency: 'IRT' } },
    201,
  );
  otherToken = await checked(baseUrl, '/api/v1/auth/switch-tenant', { token: otherToken, method: 'POST', body: { tenantId: otherShop.id } }, 200).then((body) => body.accessToken);
  await checked(
    baseUrl,
    '/api/v1/merchant/features',
    { token: otherToken, method: 'PUT', body: { flags: { 'channel.ingestion': true, 'channel.publishing': true } } },
    200,
  );

  const otherDraftList = await checked(baseUrl, '/api/v1/merchant/channel/drafts?limit=50', { token: otherToken }, 200);
  assert.equal(otherDraftList.items.length, 0, `the second tenant must have no drafts, got ${JSON.stringify(otherDraftList.items)}`);

  const otherDraft = await request(baseUrl, `/api/v1/merchant/channel/drafts/${draftSummary.id}`, { token: otherToken });
  assert.equal(otherDraft.status, 404, `a foreign draft id must be 404, got ${otherDraft.status}`);
  assert.equal(otherDraft.body.code, 'draft_not_found');

  const otherPost = await request(baseUrl, `/api/v1/merchant/channel/posts?productId=${createdProductId}`, { token: otherToken });
  assert.equal(otherPost.status, 404, `a foreign product id must not return the post, got ${otherPost.status} ${JSON.stringify(otherPost.body)}`);

  const otherOrder = await request(baseUrl, `/api/v1/merchant/orders/${o1.id}`, { token: otherToken });
  assert.equal(otherOrder.status, 404, `a foreign order id must be 404, got ${otherOrder.status}`);
  assert.equal(otherOrder.body.code, 'order_not_found');

  console.log('[E2E] v040 7 PASS: drafts, posts and orders are tenant scoped (404, never the row).');
  console.log('[E2E] v040 ALL CHECKS PASSED');
}

// -----------------------------------------------------------------------------------------------
// Standalone entry point. The CI harness imports runV040; running this file directly runs it alone.
// -----------------------------------------------------------------------------------------------
async function main() {
  const baseUrl = (process.env.E2E_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  assert.ok(botToken, 'TELEGRAM_BOT_TOKEN is required to run this spec standalone');
  assert.ok(process.env.TELEGRAM_WEBHOOK_SECRET, 'TELEGRAM_WEBHOOK_SECRET is required to run this spec standalone');

  const { chromium } = await import('playwright');

  const pageErrors = [];
  const consoleErrors = [];
  const attachErrorListeners = (page) => {
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
  };
  // The harness stubs the Telegram SDK by intercepting the official script; mirror that here so the
  // module works without the harness. It must never overwrite window.Telegram: the init script sets
  // the signed initData before the page scripts run.
  const stubTelegramBootstrap = async (context) => {
    await context.route('**/telegram-web-app.js', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: [
          'window.Telegram = window.Telegram || {};',
          'window.Telegram.WebApp = window.Telegram.WebApp || {};',
          'Object.assign(window.Telegram.WebApp, {',
          '  ready() {}, expand() {}, onEvent() {}, offEvent() {},',
          '  themeParams: {}, colorScheme: "light",',
          '  MainButton: { show() {}, hide() {}, setText() {}, onClick() {} },',
          '  BackButton: { show() {}, hide() {}, onClick() {} },',
          '  HapticFeedback: { impactOccurred() {}, notificationOccurred() {} },',
          '});',
        ].join('\n'),
      }),
    );
  };

  const browser = await chromium.launch();
  try {
    await runV040({
      browser,
      baseUrl,
      botToken,
      stubTelegramBootstrap,
      attachErrorListeners,
      sameOriginConsoleErrors: consoleErrors,
      scratchDir: process.env.HERMES_AGENT_WORKSPACE ?? os.tmpdir(),
    });
  } finally {
    await browser.close();
  }

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);
  console.log(`[E2E] v040 console errors observed: ${consoleErrors.length}${consoleErrors.length ? ` (${consoleErrors.slice(0, 3).join(' | ')})` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[E2E] v040 FAILED:', error);
    process.exit(1);
  });
}
