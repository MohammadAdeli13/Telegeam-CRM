import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveOtherProductsLeafId } from './taxonomy-leaf.mjs';

// v0.3.0-b5 — coupon case-sensitivity / whitespace rejection and the category→products sheet.
// Every check drives the real API or the real UI; nothing is stubbed.

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `b5-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

async function request(baseUrl, path, token, method = 'GET', body, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function checked(baseUrl, path, token, method, body, status, headers) {
  const result = await request(baseUrl, path, token, method, body, headers);
  assert.equal(result.status, status, `${method} ${path}: expected ${status}, got ${result.status}`);
  return result.body;
}

async function contextFor(browser, initData, stubTelegramBootstrap, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await stubTelegramBootstrap(context);
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  return context;
}

async function visible(locator) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await locator.isVisible(), true);
}

export async function runV030b5({ browser, baseUrl, botToken, stubTelegramBootstrap, attachErrorListeners, sameOriginConsoleErrors = [] }) {
  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `b5-${suffix}`;
  const mixed = `Mix${suffix.slice(0, 4)}`;
  const lower = mixed.toLowerCase();
  const id = 810000000 + crypto.randomInt(10000000);
  const merchantInit = signedInitData({ id, first_name: 'B5', last_name: 'Merchant', language_code: 'fa' }, botToken);
  const buyerInit = signedInitData({ id: id + 20000000, first_name: 'B5', last_name: 'Buyer', language_code: 'fa' }, botToken);

  let token = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: merchantInit }, 200)).accessToken;
  const shop = await checked(baseUrl, '/api/v1/merchants', token, 'POST', { name: 'B5 QA Shop', slug, defaultLanguage: 'fa', currency: 'IRR' }, 201);
  token = (await checked(baseUrl, '/api/v1/auth/switch-tenant', token, 'POST', { tenantId: shop.id }, 200)).accessToken;
  const buyerToken = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: buyerInit }, 200)).accessToken;
  const shipping = await checked(baseUrl, '/api/v1/merchant/shipping-methods', token, 'POST', {
    name: 'B5 delivery', price: 0, requiresAddress: false, isActive: true, isPayAtDestination: false, sortOrder: 0,
  }, 201);
  // v0.11.0 PR-3: no legacy tenant category is ever created — the product links to the seeded
  // `other-products` catch-all leaf, which is now required on create (422 global_category_required).
  const otherLeafId = await resolveOtherProductsLeafId(baseUrl, token);
  const product = await checked(baseUrl, '/api/v1/merchant/products', token, 'POST', {
    globalCategoryId: otherLeafId, name: 'لیوان آزمون ب۵', nameEn: 'B5 test mug', price: 120000, stock: 25, isActive: true,
  }, 201);

  // --- API: case sensitivity + whitespace ------------------------------------------------
  const upperCoupon = await checked(baseUrl, '/api/v1/merchant/coupons', token, 'POST', {
    code: mixed, type: 'percent', value: 10, usageLimit: 5,
  }, 201);
  assert.equal(upperCoupon.code, mixed, 'the created code must be stored exactly as submitted');
  const lowerCoupon = await checked(baseUrl, '/api/v1/merchant/coupons', token, 'POST', {
    code: lower, type: 'fixed', value: 1000,
  }, 201);
  assert.notEqual(lowerCoupon.id, upperCoupon.id, 'codes differing only by case are two distinct coupons');
  const duplicate = await request(baseUrl, '/api/v1/merchant/coupons', token, 'POST', { code: lower, type: 'fixed', value: 500 });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'coupon_code_taken');

  for (const bad of [' T 66 T ', `SP ACE${suffix}`, ' lead', 'trail ']) {
    const rejected = await request(baseUrl, '/api/v1/merchant/coupons', token, 'POST', { code: bad, type: 'fixed', value: 500 });
    assert.equal(rejected.status, 422, `code "${bad}" must be refused`);
    assert.equal(rejected.body.code, 'coupon_code_whitespace');
  }
  // A whitespace code stays 422 even when another field is invalid too (class-level cascade).
  const mixedInvalid = await request(baseUrl, '/api/v1/merchant/coupons', token, 'POST', { code: 'MIX ED', type: 'percent', value: 150 });
  assert.equal(mixedInvalid.status, 422, 'whitespace must win over an invalid percent value');
  assert.equal(mixedInvalid.body.code, 'coupon_code_whitespace');
  const patchSpaced = await request(baseUrl, `/api/v1/merchant/coupons/${upperCoupon.id}`, token, 'PATCH', { code: 'bad code' });
  assert.equal(patchSpaced.status, 422);
  assert.equal(patchSpaced.body.code, 'coupon_code_whitespace');

  const lines = [{ productId: product.id, quantity: 1 }];
  const previewWrongCase = await request(baseUrl, `/api/v1/storefront/${slug}/coupons/validate`, buyerToken, 'POST', { code: lower === mixed ? mixed : lower.toUpperCase(), items: lines });
  assert.equal(previewWrongCase.status, 422, 'a wrong-case code must not match');
  assert.equal(previewWrongCase.body.code, 'coupon_not_found');
  const previewWhitespace = await request(baseUrl, `/api/v1/storefront/${slug}/coupons/validate`, buyerToken, 'POST', { code: ` ${mixed} `, items: lines });
  assert.equal(previewWhitespace.status, 422);
  assert.equal(previewWhitespace.body.code, 'coupon_code_whitespace');
  const previewExact = await checked(baseUrl, `/api/v1/storefront/${slug}/coupons/validate`, buyerToken, 'POST', { code: mixed, items: lines }, 200);
  assert.equal(previewExact.code, mixed);
  assert.ok(previewExact.discountAmount > 0);

  const checkoutWrong = await request(baseUrl, `/api/v1/storefront/${slug}/orders`, buyerToken, 'POST', {
    items: lines, shippingMethodId: shipping.id, paymentMethod: 'None', phone: '+989123456789', couponCode: lower.toUpperCase(),
  }, { 'Idempotency-Key': `b5-wrong-${suffix}` });
  assert.equal(checkoutWrong.status, 422);
  assert.equal(checkoutWrong.body.code, 'coupon_not_found');
  const checkoutSpace = await request(baseUrl, `/api/v1/storefront/${slug}/orders`, buyerToken, 'POST', {
    items: lines, shippingMethodId: shipping.id, paymentMethod: 'None', phone: '+989123456789', couponCode: ` ${mixed}`,
  }, { 'Idempotency-Key': `b5-space-${suffix}` });
  assert.equal(checkoutSpace.status, 422);
  assert.equal(checkoutSpace.body.code, 'coupon_code_whitespace');
  console.log('[E2E] B5 A PASS: exact-case create/lookup, distinct-case coupons, 409 duplicate, 422 whitespace on create/patch/validate/checkout.');

  // --- UI: merchant coupon form (verbatim case + inline whitespace block) ----------------
  const merchantContext = await contextFor(browser, merchantInit, stubTelegramBootstrap, baseUrl);
  const buyerContext = await contextFor(browser, buyerInit, stubTelegramBootstrap, baseUrl);
  const merchant = await merchantContext.newPage();
  const buyer = await buyerContext.newPage();
  attachErrorListeners(merchant);
  attachErrorListeners(buyer);
  try {
    await merchant.goto(`${baseUrl}/merchant/discounts`, { waitUntil: 'networkidle' });
    await merchant.getByRole('tab', { name: 'کدهای تخفیف', exact: true }).click();
    await merchant.getByTestId('coupon-create').click();
    await merchant.getByTestId('coupon-code-input').fill('uiSpace code');
    await visible(merchant.getByTestId('coupon-code-whitespace'));
    assert.equal(await merchant.getByTestId('coupon-save').isDisabled(), true, 'whitespace must disable the submit');
    const uiCode = `Ui${suffix.slice(0, 4).toLowerCase()}Case`;
    await merchant.getByTestId('coupon-code-input').fill(uiCode);
    await merchant.getByTestId('coupon-value-input').fill('10');
    const created = merchant.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/merchant/coupons' && r.request().method() === 'POST');
    await merchant.getByTestId('coupon-save').click();
    const createdResponse = await created;
    assert.equal(createdResponse.status(), 201);
    assert.equal((await createdResponse.json()).code, uiCode, 'the UI must send the mixed-case code verbatim');

    // --- UI: buyer cart coupon box ------------------------------------------------------
    await buyer.goto(`${baseUrl}/s/${slug}`, { waitUntil: 'networkidle' });
    await buyer.getByRole('link', { name: 'لیوان آزمون ب۵', exact: true }).first().click();
    await buyer.getByRole('button', { name: 'افزودن به سبد', exact: true }).click();
    await buyer.getByRole('link', { name: /مشاهده سبد خرید/ }).click();
    await visible(buyer.getByTestId('cart-coupon-box'));
    await buyer.getByTestId('cart-coupon-input').fill(' has space');
    await visible(buyer.getByTestId('cart-coupon-error'));
    assert.equal(await buyer.getByTestId('cart-coupon-apply').isDisabled(), true);
    const wrongCase = buyer.waitForResponse((r) => r.url().endsWith('/coupons/validate') && r.request().method() === 'POST');
    const consoleMark = sameOriginConsoleErrors.length;
    await buyer.getByTestId('cart-coupon-input').fill(uiCode.toLowerCase());
    await buyer.getByTestId('cart-coupon-apply').click();
    const wrongCaseResponse = await wrongCase;
    assert.equal(wrongCaseResponse.status(), 422);
    assert.equal((await wrongCaseResponse.json()).code, 'coupon_not_found');
    // The browser logs one "Failed to load resource … 422" line for the deliberate rejection;
    // consume exactly that line and keep anything else in the global console-error budget.
    const logged = sameOriginConsoleErrors.splice(consoleMark);
    const expected = logged.filter((text) => /status of 422/.test(text));
    sameOriginConsoleErrors.push(...logged.filter((text) => !/status of 422/.test(text)));
    assert.ok(expected.length >= 1, 'the rejected coupon request must be the only console line consumed');
    await buyer.getByTestId('cart-coupon-input').fill(uiCode);
    const applied = buyer.waitForResponse((r) => r.url().endsWith('/coupons/validate') && r.request().method() === 'POST');
    await buyer.getByTestId('cart-coupon-apply').click();
    assert.equal((await applied).status(), 200);
    await visible(buyer.getByTestId('cart-coupon-applied'));
    console.log('[E2E] B5 B PASS: merchant form blocks whitespace inline and sends mixed case verbatim; buyer wrong case → coupon_not_found, exact case applies.');
  } finally {
    await merchantContext.close();
    await buyerContext.close();
  }

  // --- UI: the products list still opens the product edit form ------------------------------
  // (v0.11.0 PR-2: the legacy «دسته‌بندی‌ها» tab and its category-products sheet are gone; the sheet's
  //  Edit action now lives on the product row itself, which is what this asserts.)
  const merchantContext2 = await contextFor(browser, merchantInit, stubTelegramBootstrap, baseUrl);
  const page = await merchantContext2.newPage();
  attachErrorListeners(page);
  try {
    await page.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
    const row = page.getByRole('listitem').filter({ hasText: 'لیوان آزمون ب۵' }).first();
    await visible(row);
    // `onEdit(product)` opens the sheet from the row already loaded by the list — no extra GET fires.
    await row.getByRole('button', { name: 'ویرایش محصول', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await visible(sheet);
    await visible(page.locator('#product-name'));
    assert.equal(await page.locator('#product-name').inputValue(), 'لیوان آزمون ب۵');
    console.log('[E2E] B5 C PASS: the product row Edit action opens the product form with the right product.');

  // --- UI geometry: the cart badge is never clipped by the bottom nav --------------------
  const buyContext = await contextFor(browser, buyerInit, stubTelegramBootstrap, baseUrl);
  const shopper = await buyContext.newPage();
  attachErrorListeners(shopper);
  try {
    await shopper.goto(`${baseUrl}/s/${slug}/cart`, { waitUntil: 'networkidle' });
    for (const quantity of [1, 9, 99, 120]) {
      await shopper.evaluate(({ key, productId, quantity: qty }) => {
        window.sessionStorage.setItem(
          key,
          JSON.stringify({
            items: [{ productId, name: 'لیوان آزمون ب۵', unitPrice: 120000, stock: 500, quantity: qty }],
            idempotencyKey: `b5-badge-${qty}`,
          }),
        );
      }, { key: `telegram-crm:cart:${slug.toLowerCase()}`, productId: product.id, quantity });
      await shopper.reload({ waitUntil: 'networkidle' });
      await shopper.waitForFunction(() => document.querySelector('nav[aria-label]') !== null, null, { timeout: 15000 });
      await shopper.waitForTimeout(300);
      const geometry = await shopper.evaluate(() => {
        const nav = document.querySelector('nav[aria-label]');
        if (!nav) return null;
        const badge = [...nav.querySelectorAll('span[aria-hidden="true"]')].find((node) =>
          /[0-9۰-۹]/.test(node.textContent ?? ''),
        );
        if (!badge) return null;
        const navBox = nav.getBoundingClientRect();
        const badgeBox = badge.getBoundingClientRect();
        let clippedBy = null;
        for (let node = badge.parentElement; node && node !== nav.parentElement; node = node.parentElement) {
          const overflow = getComputedStyle(node).overflow;
          if (overflow !== 'visible') clippedBy = `${node.tagName}.${node.className}`;
        }
        return {
          text: badge.textContent,
          navTop: navBox.top, navBottom: navBox.bottom,
          badgeTop: badgeBox.top, badgeBottom: badgeBox.bottom,
          badgeLeft: badgeBox.left, badgeRight: badgeBox.right,
          navLeft: navBox.left, navRight: navBox.right,
          clippedBy,
        };
      });
      assert.ok(geometry, `the bottom nav and its cart badge must render on ${shopper.url()} (nav=${await shopper.locator('nav[aria-label]').count()})`);
      assert.equal(geometry.clippedBy, null, `badge clipped by ${geometry.clippedBy}`);
      assert.ok(geometry.badgeTop >= geometry.navTop - 0.5, `badge top ${geometry.badgeTop} above nav ${geometry.navTop} (qty ${quantity}, text ${geometry.text})`);
      assert.ok(geometry.badgeBottom <= geometry.navBottom + 0.5, `badge bottom ${geometry.badgeBottom} below nav ${geometry.navBottom} (qty ${quantity})`);
      assert.ok(geometry.badgeLeft >= geometry.navLeft - 0.5 && geometry.badgeRight <= geometry.navRight + 0.5, `badge horizontally outside the nav (qty ${quantity})`);
    }
    console.log('[E2E] B5 D PASS: cart badge fully inside the bottom nav for 1, 9, 99 and 99+ with no clipping ancestor.');

  // --- UI geometry: the coupon usage counter, measured by the real layout engine --------
  // fa paints limit-then-used left→right so an RTL reader reads «۰ از ۵»; en paints
  // used-then-limit («0 / 5»). This is the browser proof the unit test delegates to.
  const couponContext = await contextFor(browser, merchantInit, stubTelegramBootstrap, baseUrl);
  const couponsPage = await couponContext.newPage();
  attachErrorListeners(couponsPage);
  try {
    const boxes = async () => {
      const usage = couponsPage.getByTestId(`coupon-usage-${upperCoupon.id}`);
      await usage.waitFor({ state: 'visible' });
      return usage.evaluate((element) =>
        [...element.querySelectorAll('bdi')].map((node) => {
          const rect = node.getBoundingClientRect();
          return { text: (node.textContent ?? '').trim(), left: rect.left, right: rect.right, top: rect.top };
        }),
      );
    };

    await couponsPage.goto(`${baseUrl}/merchant/discounts`, { waitUntil: 'networkidle' });
    await couponsPage.getByRole('tab', { name: /کدهای تخفیف|Coupon codes/ }).click();
    const faBoxes = await boxes();
    assert.equal(faBoxes.length, 2);
    assert.equal(faBoxes[0].text, '۵', 'fa: the limit is the first run in the isolate');
    assert.equal(faBoxes[1].text, '۰', 'fa: the used count is the second run in the isolate');
    assert.ok(
      faBoxes[0].right <= faBoxes[1].left + 0.5,
      `fa: the limit must sit LEFT of the used count (limit right=${faBoxes[0].right}, used left=${faBoxes[1].left})`,
    );
    assert.ok(Math.abs(faBoxes[0].top - faBoxes[1].top) < 2, 'fa: both runs share one baseline');

    await couponsPage.evaluate(() => window.localStorage.setItem('telegram-crm:lang', 'en'));
    await couponsPage.reload({ waitUntil: 'networkidle' });
    await couponsPage.getByRole('tab', { name: /کدهای تخفیف|Coupon codes/ }).click();
    const enBoxes = await boxes();
    assert.equal(enBoxes.length, 2);
    assert.equal(enBoxes[0].text, '0', 'en: the used count is the first run');
    assert.equal(enBoxes[1].text, '5', 'en: the limit is the second run');
    assert.ok(
      enBoxes[0].right <= enBoxes[1].left + 0.5,
      `en: the used count must sit LEFT of the limit (used right=${enBoxes[0].right}, limit left=${enBoxes[1].left})`,
    );
    console.log('[E2E] B5 E PASS: coupon usage counter measured in Chromium — fa limit-left/used-right, en used-left/limit-right.');
  } finally {
    await couponContext.close();
  }
  } finally {
    await buyContext.close();
  }
  } finally {
    await merchantContext2.close();
  }
}
