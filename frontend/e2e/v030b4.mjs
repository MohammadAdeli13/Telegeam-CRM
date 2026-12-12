import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// Random namespaces isolate runs; all prices, selections and expected outcomes are fixed.
function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `b4-${crypto.randomUUID()}`], ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

async function request(baseUrl, path, token, method = 'GET', body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function checked(baseUrl, path, token, method, body, status) {
  const result = await request(baseUrl, path, token, method, body);
  // Never include auth responses, initData or headers in assertion output.
  assert.equal(result.status, status, `${method} ${path}: expected ${status}, got ${result.status}`);
  return result.body;
}

async function contextFor(browser, initData, stubTelegramBootstrap, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await stubTelegramBootstrap(context);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  return context;
}

async function visible(locator) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await locator.isVisible(), true);
}

async function savePanel(page, path, method, status) {
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === method);
  await page.getByRole('dialog').getByRole('button', { name: 'ذخیره', exact: true }).click();
  assert.equal((await response).status(), status);
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}

function money(value) {
  return `${new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(value).replace('٬', ',')} ریال`;
}

async function invoice(page, code) {
  // Buyer detail page: the coupon row is a `<dt>کد تخفیف</dt>` with the code + discount
  // beside it; «مبلغ کل» is the total row. Merchant list-detail: the coupon line shares
  // the shipping block and the total is the ROW-1 money `<bdi>` (no label) — so both
  // assertions are label/value based, structure agnostic.
  const couponRow = page.getByText('کد تخفیف', { exact: true }).first();
  await visible(couponRow);
  const couponBlock = couponRow.locator('xpath=ancestor::div[1]');
  assert.match(await couponBlock.innerText(), new RegExp(`−${money(50000)}`));
  assert.match(await couponBlock.innerText(), new RegExp(code));
  // The discounted total appears verbatim on both surfaces (row-1 bdi on merchant).
  await visible(page.getByText(money(267000)).first());
}

async function openOrderDetail(page) {
  // The list's chevron «جزئیات» button (aria-label) expands the inline detail region.
  await page.getByRole('button', { name: 'جزئیات', exact: true }).first().click();
  await page.getByText('کد تخفیف', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });
}

export async function runV030b4({ browser, baseUrl, botToken, stubTelegramBootstrap, attachErrorListeners, sameOriginConsoleErrors, scratchDir }) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const slug = `b4-${suffix}`;
  const code = `B4${suffix.toUpperCase()}`;
  const id = 800000000 + crypto.randomInt(10000000);
  const merchantInit = signedInitData({ id, first_name: 'B4', last_name: 'Merchant', language_code: 'fa' }, botToken);
  const buyerInit = signedInitData({ id: id + 20000000, first_name: 'B4', last_name: 'Buyer', language_code: 'fa' }, botToken);
  let token = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: merchantInit }, 200)).accessToken;
  const shop = await checked(baseUrl, '/api/v1/merchants', token, 'POST', { name: 'B4 QA Shop', slug, defaultLanguage: 'fa', currency: 'IRR' }, 201);
  token = (await checked(baseUrl, '/api/v1/auth/switch-tenant', token, 'POST', { tenantId: shop.id }, 200)).accessToken;
  const buyerToken = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: buyerInit }, 200)).accessToken;
  await checked(baseUrl, '/api/v1/merchant/shipping-methods', token, 'POST', {
    name: 'B4 digital delivery', price: 17000, requiresAddress: false, isActive: true,
    isPayAtDestination: false, sortOrder: 0,
  }, 201);
  const merchantContext = await contextFor(browser, merchantInit, stubTelegramBootstrap, baseUrl);
  const buyerContext = await contextFor(browser, buyerInit, stubTelegramBootstrap, baseUrl);
  const merchant = await merchantContext.newPage();
  const buyer = await buyerContext.newPage();
  attachErrorListeners(merchant);
  attachErrorListeners(buyer);
  try {
    await merchant.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
    await merchant.getByRole('button', { name: /^دسته‌بندی‌ها/ }).click();
    await merchant.getByRole('button', { name: 'دسته جدید', exact: true }).first().click();
    await merchant.locator('#cat-name-fa').fill('دسته آزمون رنگ');
    const draft = merchant.getByTestId('template-draft-row');
    await draft.locator('#category-template-draft').fill('رنگ');
    await draft.getByRole('combobox').selectOption('choice');
    for (const [index, option] of ['آبی', 'سبز', 'سفید'].entries()) {
      await draft.locator('#category-template-option-draft').fill(option);
      if (index === 1) await draft.locator('#category-template-option-draft').press('Enter');
      else await draft.getByRole('button', { name: /افزودن گزینه/ }).click();
    }
    assert.deepEqual(await draft.locator('ul > li > span').allTextContents(), ['آبی', 'سبز', 'سفید']);
    await draft.getByRole('button', { name: /افزودن ویژگی/ }).click();
    await savePanel(merchant, '/api/v1/merchant/categories', 'POST', 201);
    await merchant.reload({ waitUntil: 'networkidle' });
    await merchant.getByRole('button', { name: /^دسته‌بندی‌ها/ }).click();
    await merchant.getByRole('listitem').filter({ hasText: 'دسته آزمون رنگ' }).getByRole('button', { name: 'ویرایش', exact: true }).click();
    const rows = merchant.getByTestId('template-row');
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.getByRole('combobox').inputValue(), 'choice');
    assert.deepEqual(await rows.locator('ul > li > span').allTextContents(), ['آبی', 'سبز', 'سفید']);
    const categories = await checked(baseUrl, '/api/v1/merchant/categories', token, 'GET', undefined, 200);
    const category = categories.items.find((item) => item.name === 'دسته آزمون رنگ');
    assert.deepEqual(category.specificationTemplate, [{ key: 'رنگ', type: 'choice', options: ['آبی', 'سبز', 'سفید'] }]);
    await merchant.getByRole('dialog').getByRole('button', { name: 'بستن', exact: true }).click();
    await merchant.getByRole('button', { name: /^محصولات \(/ }).click();
    await merchant.getByRole('button', { name: 'محصول جدید', exact: true }).first().click();
    await merchant.locator('#product-name').fill('محصول آزمون رنگ');
    await merchant.locator('#prod-price').fill('300000');
    await merchant.locator('#prod-stock').fill('8');
    const spec = merchant.getByTestId('specification-row');
    assert.equal(await spec.count(), 1);
    assert.equal(await spec.locator('textarea').inputValue(), 'رنگ');
    assert.equal(await spec.locator('textarea').isDisabled(), true);
    assert.equal(await spec.locator('button').count(), 3, 'Inherited row exposes only three choice buttons, no removal/reorder');
    for (const option of ['آبی', 'سبز']) await spec.getByRole('button', { name: option, exact: true }).click();
    await savePanel(merchant, '/api/v1/merchant/products', 'POST', 201);
    await merchant.reload({ waitUntil: 'networkidle' });
    await merchant.getByRole('button', { name: 'ویرایش محصول', exact: true }).click();
    for (const option of ['آبی', 'سبز', 'سفید']) {
      assert.equal(await spec.getByRole('button', { name: option, exact: true }).getAttribute('aria-pressed'), option === 'سفید' ? 'false' : 'true');
    }
    assert.equal(await spec.locator('textarea').isDisabled(), true);
    const products = await checked(baseUrl, '/api/v1/merchant/products', token, 'GET', undefined, 200);
    const product = products.items.find((item) => item.name === 'محصول آزمون رنگ');
    assert.deepEqual(product.specifications.map(({ key, values }) => ({ key, values })), [{ key: 'رنگ', values: ['آبی', 'سبز'] }]);
    await buyer.goto(`${baseUrl}/s/${slug}`, { waitUntil: 'networkidle' });
    await buyer.getByRole('link', { name: 'محصول آزمون رنگ', exact: true }).first().click();
    await visible(buyer.getByTestId('pdp-spec-sheet'));
    assert.equal(await buyer.getByTestId('pdp-spec-sheet').locator('tbody tr').first().locator('td').innerText(), 'آبی، سبز');
    console.log('[E2E] B4 A PASS: category UI button/Enter options → save/reload/reopen/API; inherited product lock, two choices → save/reload/reopen/API → buyer PDP.');

    await merchant.goto(`${baseUrl}/merchant/discounts`, { waitUntil: 'networkidle' });
    await merchant.getByRole('tab', { name: 'کدهای تخفیف', exact: true }).click();
    await merchant.getByTestId('coupon-create').click();
    await merchant.getByTestId('coupon-code-input').fill(code);
    await merchant.getByTestId('coupon-value-input').fill('25');
    await merchant.getByTestId('coupon-max-discount-input').fill('50000');
    await merchant.getByTestId('coupon-usage-limit-input').fill('2');
    const create = merchant.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/merchant/coupons' && r.request().method() === 'POST');
    await merchant.getByTestId('coupon-save').click();
    const createdResponse = await create;
    assert.equal(createdResponse.status(), 201);
    const coupon = await createdResponse.json();
    assert.equal(coupon.type, 'percent');
    assert.equal(coupon.value, 25);
    assert.equal(coupon.maxDiscountAmount, 50000);
    assert.equal(coupon.usageLimit, 2);
    assert.equal(coupon.isActive, true);
    await merchant.getByTestId(`coupon-copy-${code}`).click();
    assert.equal(await merchant.evaluate(() => navigator.clipboard.readText()), code);
    await buyer.getByRole('button', { name: 'افزودن به سبد', exact: true }).click();
    await buyer.getByRole('link', { name: /مشاهده سبد خرید/ }).click();
    await visible(buyer.getByTestId('cart-coupon-box'));
    const invalid = buyer.waitForResponse((r) => r.url().endsWith('/coupons/validate') && r.request().method() === 'POST');
    await buyer.getByTestId('cart-coupon-input').fill(`INVALID${suffix}`);
    await buyer.getByTestId('cart-coupon-apply').click();
    const invalidResponse = await invalid;
    assert.equal(invalidResponse.status(), 422);
    assert.equal((await invalidResponse.json()).code, 'coupon_not_found');
    // The browser logs this deliberate negative request as a console error; the shared
    // tracker expects zero console errors, so the exact asserted entry is accounted for.
    const expectedConsole = 'Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)';
    const errorIndex = sameOriginConsoleErrors.indexOf(expectedConsole);
    assert.notEqual(errorIndex, -1, 'The invalid-coupon 422 must be the only new console entry');
    sameOriginConsoleErrors.splice(errorIndex, 1);
    await visible(buyer.getByTestId('cart-coupon-error'));
    assert.equal(await buyer.getByTestId('cart-coupon-error').innerText(), 'کد تخفیف نامعتبر است.');
    async function applyCoupon(enter) {
      await buyer.getByTestId('cart-coupon-input').fill(code);
      const response = buyer.waitForResponse((r) => r.url().endsWith('/coupons/validate') && r.request().method() === 'POST');
      if (enter) await buyer.getByTestId('cart-coupon-input').press('Enter');
      else await buyer.getByTestId('cart-coupon-apply').click();
      const result = await response;
      assert.equal(result.status(), 200);
      const preview = await result.json();
      assert.deepEqual([preview.code, preview.subtotalAmount, preview.discountAmount, preview.shippingAmount, preview.totalAmount], [code, 300000, 50000, 17000, 267000]);
      await visible(buyer.getByTestId('cart-coupon-applied'));
      assert.match(await buyer.getByTestId('cart-coupon-applied').innerText(), new RegExp(`−${money(50000)}`));
      const total = buyer.locator('dl > div').last().locator('dd');
      assert.equal((await total.innerText()).trim(), money(267000));
    }
    await applyCoupon(false);
    await buyer.getByTestId('cart-coupon-applied').getByRole('button', { name: 'حذف کد' }).click();
    await visible(buyer.getByTestId('cart-coupon-input'));
    assert.equal(await buyer.getByTestId('cart-coupon-applied').count(), 0);
    assert.equal((await buyer.locator('dl > div').last().locator('dd').innerText()).trim(), money(317000));
    await applyCoupon(true);
    await buyer.getByRole('button', { name: 'بررسی موجودی و قیمت', exact: true }).click();
    await visible(buyer.getByText('موجودی و قیمت همه اقلام تأیید شد.', { exact: true }));
    const placement = buyer.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/storefront/${slug}/orders` && r.request().method() === 'POST');
    // v0.5.0 — the buyer phone is mandatory; the CTA stays disabled until a valid mobile is typed.
    await buyer.getByLabel('شماره موبایل').fill('09121234567');
    await buyer.getByRole('button', { name: 'ثبت نهایی سفارش', exact: true }).click();
    const placed = await placement;
    assert.equal(placed.status(), 201);
    assert.equal(placed.request().postDataJSON().couponCode, code);
    const order = await placed.json();
    await buyer.waitForURL(`**/orders/${order.id}?placed=1`);
    await invoice(buyer, code);
    const assertSnapshot = async () => {
      for (const [path, auth] of [[`/api/v1/storefront/${slug}/orders/${order.id}`, buyerToken], [`/api/v1/merchant/orders/${order.id}`, token]]) {
        const snapshot = await checked(baseUrl, path, auth, 'GET', undefined, 200);
        assert.deepEqual([snapshot.couponCode, snapshot.couponDiscountAmount, snapshot.totalAmount], [code, 50000, 267000]);
      }
    };
    await assertSnapshot();
    await merchant.goto(`${baseUrl}/merchant/orders`, { waitUntil: 'networkidle' });
    await openOrderDetail(merchant);
    await invoice(merchant, code);
    await merchant.goto(`${baseUrl}/merchant/discounts`, { waitUntil: 'networkidle' });
    await merchant.getByRole('tab', { name: 'کدهای تخفیف', exact: true }).click();
    const couponRow = merchant.getByTestId('coupon-list').getByRole('listitem').filter({ hasText: code });
    // §2.1 (v0.3.0-b5) — the counter is a dir="ltr" isolate with a per-locale run order: fa paints
    // limit-then-used, so limit 2 / used 1 reads «۲ / ۱» and an RTL reader still says «۱ از ۲».
    await visible(couponRow.getByTestId(/^coupon-usage-/).getByText('۲ / ۱', { exact: true }));
    const couponList = await checked(baseUrl, '/api/v1/merchant/coupons', token, 'GET', undefined, 200);
    assert.equal(couponList.items.find((item) => item.id === coupon.id).usedCount, 1);
    await merchant.getByTestId(`coupon-delete-${code}`).click();
    const confirm = merchant.getByRole('dialog');
    await visible(confirm.getByText(`کد «${code}» حذف شود؟ سفارش‌های قبلی بدون تغییر می‌مانند.`, { exact: true }));
    assert.equal((await checked(baseUrl, '/api/v1/merchant/coupons', token, 'GET', undefined, 200)).items.length, 1, 'Opening confirmation must not delete');
    const deletion = merchant.waitForResponse((r) => r.url().endsWith(`/coupons/${coupon.id}`) && r.request().method() === 'DELETE');
    await confirm.getByRole('button', { name: 'حذف', exact: true }).click();
    assert.equal((await deletion).status(), 204);
    await couponRow.waitFor({ state: 'detached' });
    assert.deepEqual((await checked(baseUrl, '/api/v1/merchant/coupons', token, 'GET', undefined, 200)).items, []);
    await buyer.reload({ waitUntil: 'networkidle' });
    await invoice(buyer, code);
    await merchant.goto(`${baseUrl}/merchant/orders`, { waitUntil: 'networkidle' });
    await openOrderDetail(merchant);
    await invoice(merchant, code);
    await assertSnapshot();
    assert.equal(await buyer.evaluate(() => localStorage.length), 0);
    assert.equal(await merchant.evaluate(() => localStorage.length), 0);
    console.log('[E2E] B4 B PASS: UI coupon 25%/50000 cap/limit 2, exact clipboard, Persian invalid error, apply/remove/Enter reapply totals, real checkout, buyer + merchant invoices, usage 1/2, confirmed delete and durable snapshots.');
  } catch (error) {
    // Deterministic DOM evidence instead of screenshots: the actionable surface of the
    // failing page (visible text, buttons, links) is what locates a selector drift.
    for (const [name, page] of [['merchant', merchant], ['buyer', buyer]]) {
      try {
        const state = await page.evaluate(() => ({
          url: location.href,
          visibleText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1500),
          buttons: [...document.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim()).filter(Boolean).slice(0, 30),
          links: [...document.querySelectorAll('a')].filter((a) => a.offsetParent !== null).map((a) => (a.getAttribute('aria-label') || a.textContent || '').trim()).filter(Boolean).slice(0, 30),
        }));
        console.error(`[E2E] B4 failure evidence (${name}): ${JSON.stringify(state)}`);
      } catch (evidenceError) {
        console.error(`[E2E] B4 evidence capture failed for ${name}: ${evidenceError.message}`);
      }
    }
    throw error;
  } finally {
    await merchantContext.close();
    await buyerContext.close();
  }
}
