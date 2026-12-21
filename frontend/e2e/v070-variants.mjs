import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// v0.7.0 — product variants, end to end against the real stack.
//
// What this proves (docs/requests/v0.7.0-product-variants.md §7/§10 and
// docs/architecture/v0.7.0-contract.md):
//   1. A merchant creates two variants through the real UI panel (label, price, stock, one
//      option axis) — the panel POSTs to `/merchant/products/{id}/variants` and the rows
//      render straight from the API.
//   2. The storefront PDP exposes a `radiogroup` of chips; nothing is preselected, the price
//      follows the selected chip, and the same product two variants = two cart lines.
//   3. A real checkout (verify → place order) creates an order whose every line carries the
//      variant caption ("Option: …"), on the cart, on the order page, and in the API.
//   4. Placing the order decrements the *variant* stock (never a product-level number) and
//      the storefront detail reports the effective sum.
//   5. The panel's «Adjust variant stock» row POSTs to
//      `/merchant/products/{id}/variants/{variantId}/stock-adjust` — the variant-level stock
//      adjustment is wired, not a product-level call.
//
// Everything is generated in-spec with a unique suffix; nothing another module owns is read
// or mutated.

const API = '/api/v1';

function step(index, message) {
  console.log(`[E2E] v070 ${index} — ${message}`);
}

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v070-${crypto.randomUUID()}`],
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

/** One HTTP round-trip with the burst retry nginx's `api_limit` zone needs (502/503/504 = retry). */
async function request(baseUrl, pathname, { token, method = 'GET', body, headers = {} } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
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

export async function runV070Variants({
  browser,
  baseUrl,
  botToken,
  stubTelegramBootstrap,
  attachErrorListeners,
}) {
  assert.ok(botToken, 'v070 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');

  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v070-${suffix}`;
  const merchantTelegramId = 770000000 + crypto.randomInt(9_000_000);
  const buyerTelegramId = merchantTelegramId + 10_000_000;
  const merchantInit = signedInitData(
    { id: merchantTelegramId, first_name: 'V070', last_name: 'Merchant', language_code: 'en' },
    botToken,
  );
  const buyerInit = signedInitData(
    { id: buyerTelegramId, first_name: 'V070', last_name: 'Buyer', language_code: 'en' },
    botToken,
  );

  // -------------------------------------------------------------------------------------------
  // 1. Seed: shop (PayOnDelivery), category, a product with base price/stock, shipping, address.
  //    Variants are NOT seeded here — the merchant UI creates them (step 2).
  // -------------------------------------------------------------------------------------------
  let token = await checked(
    baseUrl,
    `${API}/auth/telegram`,
    { method: 'POST', body: { initData: merchantInit } },
    200,
  ).then((body) => body.accessToken);
  const shop = await checked(
    baseUrl,
    `${API}/merchants`,
    { token, method: 'POST', body: { name: `V070 Shop ${suffix}`, slug, defaultLanguage: 'en', currency: 'IRT' } },
    201,
  );
  token = await checked(
    baseUrl,
    `${API}/auth/switch-tenant`,
    { token, method: 'POST', body: { tenantId: shop.id } },
    200,
  ).then((body) => body.accessToken);
  await checked(
    baseUrl,
    `${API}/merchant/shop`,
    { token, method: 'PATCH', body: { enablePayOnDelivery: true, enableCardToCard: false, lowStockThreshold: 0 } },
    200,
  );
  const category = await checked(
    baseUrl,
    `${API}/merchant/categories`,
    {
      token,
      method: 'POST',
      body: { name: 'دسته و۰٫۷', nameEn: 'V070 category', slug: `v070c-${suffix}`, isActive: true },
    },
    201,
  );
  const productName = `V070 Espresso ${suffix}`;
  const product = await checked(
    baseUrl,
    `${API}/merchant/products`,
    {
      token,
      method: 'POST',
      body: {
        categoryId: category.id,
        name: productName,
        nameEn: `V070 Espresso ${suffix}`,
        description: 'v0.7.0 variants e2e',
        price: 500000,
        stock: 3,
        isActive: true,
      },
    },
    201,
  );
  await checked(
    baseUrl,
    `${API}/merchant/shipping-methods`,
    {
      token,
      method: 'POST',
      body: { name: 'پست و۰٫۷', price: 0, isPayAtDestination: false, estimatedDaysText: '۲ روز', isActive: true },
    },
    201,
  );

  const buyerToken = await checked(
    baseUrl,
    `${API}/auth/telegram`,
    { method: 'POST', body: { initData: buyerInit } },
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
        recipientName: 'گیرنده و۰٫۷',
        phone: '09121234567',
        province: 'تهران',
        city: 'تهران',
        addressLine: 'خیابان و۰٫۷ ۷',
        postalCode: '1111111117',
        isDefault: true,
      },
    },
    201,
  );

  const merchantVariantsPath = () => `${API}/merchant/products/${product.id}/variants`;
  const listMerchantVariants = () => checked(baseUrl, merchantVariantsPath(), { token }, 200);

  // -------------------------------------------------------------------------------------------
  // 2. Merchant UI: create the two variants through the real panel.
  // -------------------------------------------------------------------------------------------
  const merchantContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await stubTelegramBootstrap(merchantContext);
  await merchantContext.addInitScript((rawInitData) => {
    try {
      window.localStorage.setItem('telegram-crm:lang', 'en');
    } catch {
      /* restricted WebView */
    }
    window.Telegram = {
      WebApp: { initData: rawInitData, colorScheme: 'dark', ready: () => {}, expand: () => {} },
    };
  }, merchantInit);
  const merchantPage = await merchantContext.newPage();
  attachErrorListeners(merchantPage);

  const variantsPathPattern = `${API}/merchant/products/${product.id}/variants`;

  await merchantPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await merchantPage.waitForURL('**/merchant', { timeout: 15000 });
  await merchantPage.getByRole('link', { name: 'Products' }).first().click();
  await merchantPage.waitForURL('**/merchant/products', { timeout: 15000 });
  await merchantPage.getByRole('button', { name: 'Edit product' }).first().click();
  await merchantPage.locator('#product-name').waitFor({ state: 'visible', timeout: 10000 });
  await merchantPage.getByRole('button', { name: 'Manage variants' }).click();

  const panel = merchantPage.getByRole('dialog').last();
  await panel.waitFor({ state: 'visible', timeout: 10000 });
  await panel.getByRole('button', { name: 'Add variant' }).first().waitFor({ timeout: 10000 });
  const panelGeometry = await merchantPage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    buttons: [...document.querySelectorAll('[role="dialog"] button')]
      .filter((button) => {
        const style = window.getComputedStyle(button);
        return button.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      })
      .map((button) => {
        const rect = button.getBoundingClientRect();
        return { name: button.textContent?.trim(), width: rect.width, height: rect.height };
      }),
  }));
  assert.ok(panelGeometry.scrollWidth <= panelGeometry.viewportWidth, `Variant panel overflows horizontally: ${panelGeometry.scrollWidth} > ${panelGeometry.viewportWidth}`);
  for (const button of panelGeometry.buttons) {
    assert.ok(button.width >= 44 && button.height >= 44, `Variant panel button must meet 44×44 CSS px: ${JSON.stringify(button)}`);
  }

  const created = [
    { label: '250 g', price: 1850000, stock: 5, option: '250 g' },
    { label: '500 g', price: 3200000, stock: 2, option: '500 g' },
  ];

  for (const [index, variant] of created.entries()) {
    // The first variant is created through the empty-state "Add variant" action; after a save
    // the editor stays open on a fresh draft, so the second one only needs the fields.
    if (index === 0) {
      await panel.getByRole('button', { name: 'Add variant' }).first().click();
    } else if (!(await panel.locator('#variant-label').isVisible().catch(() => false))) {
      await panel.getByRole('button', { name: 'Add variant' }).first().click();
    }
    await panel.locator('#variant-label').waitFor({ state: 'visible', timeout: 5000 });
    await panel.locator('#variant-label').fill(variant.label);
    await panel.getByRole('button', { name: 'Set a custom price' }).click();
    await panel.locator('#variant-price').fill(String(variant.price));
    await panel.locator('#variant-stock').fill(String(variant.stock));
    await panel.locator('input[id^="variant-option-name-"]').first().fill('Weight');
    await panel.locator('input[id^="variant-option-value-"]').first().fill(variant.option);
    const [response] = await Promise.all([
      merchantPage.waitForResponse(
        (res) =>
          res.request().method() === 'POST' && res.url().endsWith(variantsPathPattern),
        { timeout: 15000 },
      ),
      panel.getByRole('button', { name: 'Save variant' }).click(),
    ]);
    assert.equal(
      response.status(),
      201,
      `POST ${variantsPathPattern} from the variants panel must be 201, got ${response.status()}`,
    );
  }

  const rows = panel.locator('ul.mb-4.space-y-2 > li');
  await rows.nth(1).waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await rows.count(), 2, 'The variants panel must list the two created variants');

  const afterCreate = await listMerchantVariants();
  assert.equal(afterCreate.length, 2, 'API must report the two variants created through the panel');
  const byLabel = (variants, label) => variants.find((variant) => variant.label === label);
  const v250 = byLabel(afterCreate, '250 g');
  const v500 = byLabel(afterCreate, '500 g');
  assert.ok(v250 && v500, `Expected both variant labels, got ${JSON.stringify(afterCreate.map((v) => v.label))}`);
  assert.equal(v250.price, 1850000);
  assert.equal(v250.stock, 5);
  assert.equal(v500.price, 3200000);
  assert.equal(v500.stock, 2);
  assert.deepEqual(
    (v250.options ?? []).map((option) => [option.name, option.value]),
    [['Weight', '250 g']],
    'The option axis typed in the panel must round-trip through the API',
  );
  void address;
  step(1, 'Merchant created two variants (label/price/stock/option) through the real panel.');

  await merchantContext.close();

  // -------------------------------------------------------------------------------------------
  // 3. Storefront: PDP chip rail → select → add to cart (two variants = two lines) → checkout.
  // -------------------------------------------------------------------------------------------
  const buyerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await stubTelegramBootstrap(buyerContext);
  await buyerContext.addInitScript((rawInitData) => {
    try {
      window.localStorage.setItem('telegram-crm:lang', 'en');
    } catch {
      /* restricted WebView */
    }
    window.Telegram = {
      WebApp: { initData: rawInitData, colorScheme: 'dark', ready: () => {}, expand: () => {} },
    };
  }, buyerInit);
  const buyerPage = await buyerContext.newPage();
  attachErrorListeners(buyerPage);

  const pdpUrl = `${baseUrl}/s/${slug}/products/${product.id}`;
  await buyerPage.goto(pdpUrl, { waitUntil: 'networkidle' });

  const chips = buyerPage.locator('[role="radiogroup"] [role="radio"]');
  await chips.first().waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await chips.count(), 2, 'The PDP must render one chip per active variant');

  const checkedChips = await buyerPage.locator('[role="radio"][aria-checked="true"]').count();
  assert.equal(checkedChips, 0, 'A variant product must not preselect a variant (no silent default price)');
  const chooseCta = buyerPage.getByRole('button', { name: 'Choose an option for this product.' });
  assert.equal(await chooseCta.isVisible(), true, 'Without a selected variant the primary CTA must ask to choose an option');
  assert.equal(await chooseCta.isDisabled(), true, 'The choose-option CTA must be disabled until a chip is picked');

  const priceNode = buyerPage.locator('bdi.text-kpi').first();
  // Before a chip is picked the PDP shows the effective (min) variant price.
  assert.match(
    (await priceNode.innerText()).trim(),
    /1,850,000/,
    'Before any selection the PDP must show the minimum active-variant price',
  );

  await buyerPage.getByRole('radio', { name: '250 g' }).click();
  assert.equal(
    await buyerPage.getByRole('radio', { name: '250 g' }).getAttribute('aria-checked'),
    'true',
    'Clicking a chip must check that radio',
  );
  assert.match(
    (await priceNode.innerText()).trim(),
    /1,850,000/,
    'The 250 g chip must price at 1,850,000',
  );

  await buyerPage.getByRole('radio', { name: '500 g' }).click();
  assert.equal(
    await buyerPage.getByRole('radio', { name: '500 g' }).getAttribute('aria-checked'),
    'true',
    'Selecting another chip must move the checked radio',
  );
  assert.equal(
    await buyerPage.getByRole('radio', { name: '250 g' }).getAttribute('aria-checked'),
    'false',
    'Only the selected chip may stay checked',
  );
  assert.match(
    (await priceNode.innerText()).trim(),
    /3,200,000/,
    'Switching the chip must switch the displayed price to that variant',
  );

  await buyerPage.getByRole('button', { name: 'Add to cart' }).click();
  await buyerPage.getByRole('link', { name: 'View cart' }).click();
  await buyerPage.waitForURL(`**/s/${slug}/cart`, { timeout: 15000 });

  const cartLines = buyerPage.locator('[data-testid="cart-line"]');
  await cartLines.first().waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await cartLines.count(), 1, 'One variant in the cart must be exactly one line');
  assert.match(
    (await cartLines.first().innerText()).replace(/\s+/g, ' '),
    /Option: 500 g/,
    'The cart line must carry the variant caption',
  );

  // Second variant → a second, distinct cart line (same product, different variantId).
  await buyerPage.goto(pdpUrl, { waitUntil: 'networkidle' });
  await buyerPage.getByRole('radio', { name: '250 g' }).click();
  await buyerPage.getByRole('button', { name: 'Add to cart' }).click();
  await buyerPage.getByRole('link', { name: 'View cart' }).click();
  await buyerPage.waitForURL(`**/s/${slug}/cart`, { timeout: 15000 });
  await buyerPage.waitForFunction(
    () => document.querySelectorAll('[data-testid="cart-line"]').length === 2,
    null,
    { timeout: 10000 },
  );
  const cartText = (await cartLines.allInnerTexts()).join('\n').replace(/\s+/g, ' ');
  assert.match(cartText, /Option: 250 g/, 'Cart must show the 250 g caption');
  assert.match(cartText, /Option: 500 g/, 'Cart must show the 500 g caption');
  assert.equal(
    await buyerPage.locator('[data-testid="cart-line"][data-variant-id]').count(),
    2,
    'Both cart lines must be variant lines',
  );

  // Checkout: the seeded address must auto-select; verify → phone → place order.
  await buyerPage.getByRole('button', { name: 'Verify stock & prices' }).waitFor({ timeout: 10000 });
  await buyerPage.waitForFunction(
    () => document.querySelector('li[data-step="1"]')?.getAttribute('data-step-state') === 'done',
    null,
    { timeout: 15000 },
  );
  await buyerPage.getByRole('button', { name: 'Verify stock & prices' }).click();
  await buyerPage.getByText('All items and prices are verified.').waitFor({ timeout: 10000 });
  await buyerPage.getByRole('button', { name: /Advanced settings|تنظیمات پیشرفته/i }).click();
  await buyerPage.getByLabel('Mobile number').fill('09121234567');
  await buyerPage.getByRole('button', { name: 'Place order' }).click();
  await buyerPage.getByText('Your order has been placed!').waitFor({ timeout: 15000 });
  const placedUrl = new URL(buyerPage.url());
  assert.match(
    placedUrl.pathname,
    new RegExp(`^/s/${slug}/orders/[0-9a-f-]{36}$`),
    `Order confirmation must land on the order page, got ${placedUrl.pathname}`,
  );
  step(2, 'PDP chips, two-variant cart, verified checkout and order placement passed.');

  // Order page: every line shows its variant caption, and the API agrees on both labels.
  const variantCaptions = buyerPage.locator('main [data-testid="order-item-variant"]');
  await variantCaptions.first().waitFor({ state: 'visible', timeout: 10000 });
  const captionTexts = (await variantCaptions.allInnerTexts()).join('\n').replace(/\s+/g, ' ');
  assert.match(captionTexts, /Option: 250 g/, 'Order page must show the 250 g variant caption');
  assert.match(captionTexts, /Option: 500 g/, 'Order page must show the 500 g variant caption');

  const orderId = placedUrl.pathname.split('/').pop();
  const order = await checked(baseUrl, `${API}/storefront/${slug}/orders/${orderId}`, { token: buyerToken }, 200);
  const orderItems = order.items ?? [];
  assert.equal(orderItems.length, 2, `Order must carry two variant lines, got ${orderItems.length}`);
  for (const item of orderItems) {
    assert.ok(
      (item.variantId === v250.id || item.variantId === v500.id),
      `Order item must reference a variant id, got ${JSON.stringify(item.variantId)}`,
    );
    const expectedLabel = item.variantId === v250.id ? '250 g' : '500 g';
    assert.equal(item.variantLabel, expectedLabel, 'Order item must persist the variant label');
    assert.deepEqual(
      (item.variantOptions ?? []).map((option) => option.value),
      [expectedLabel],
      'Order item must persist the variant option values',
    );
  }
  step(3, 'Order page and order API carry the variant caption for both lines.');

  // -------------------------------------------------------------------------------------------
  // 4. Variant stock decrement + effective storefront stock.
  // -------------------------------------------------------------------------------------------
  const afterOrder = await listMerchantVariants();
  assert.equal(byLabel(afterOrder, '250 g').stock, 4, 'Order must decrement the 250 g variant stock to 4');
  assert.equal(byLabel(afterOrder, '500 g').stock, 1, 'Order must decrement the 500 g variant stock to 1');
  assert.equal(
    afterOrder.find((v) => v.label === '250 g').id,
    v250.id,
    'Variant identity must be stable across reads',
  );

  const detail = await checked(baseUrl, `${API}/storefront/${slug}/products/${product.id}`, { token: buyerToken }, 200);
  assert.equal(
    detail.stock,
    5,
    `Storefront effective stock must be the active-variant sum (4 + 1), got ${detail.stock}`,
  );
  assert.equal(
    detail.variants.find((variant) => variant.id === v250.id).stock,
    4,
    'Storefront variant DTO must carry the decremented 250 g stock',
  );
  step(4, 'Order decremented each variant stock and the storefront effective stock is the active sum.');

  await buyerContext.close();

  // -------------------------------------------------------------------------------------------
  // 5. Panel «Adjust variant stock» → POST /{id}/variants/{variantId}/stock-adjust (wiring proof).
  // -------------------------------------------------------------------------------------------
  const adjustContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await stubTelegramBootstrap(adjustContext);
  await adjustContext.addInitScript((rawInitData) => {
    try {
      window.localStorage.setItem('telegram-crm:lang', 'en');
    } catch {
      /* restricted WebView */
    }
    window.Telegram = {
      WebApp: { initData: rawInitData, colorScheme: 'dark', ready: () => {}, expand: () => {} },
    };
  }, merchantInit);
  const adjustPage = await adjustContext.newPage();
  attachErrorListeners(adjustPage);

  await adjustPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await adjustPage.waitForURL('**/merchant', { timeout: 15000 });
  await adjustPage.getByRole('link', { name: 'Products' }).first().click();
  await adjustPage.waitForURL('**/merchant/products', { timeout: 15000 });
  await adjustPage.getByRole('button', { name: 'Edit product' }).first().click();
  await adjustPage.locator('#product-name').waitFor({ state: 'visible', timeout: 10000 });
  await adjustPage.getByRole('button', { name: 'Manage variants' }).click();
  const adjustPanel = adjustPage.getByRole('dialog').last();
  await adjustPanel.locator('ul.mb-4.space-y-2 > li').nth(1).waitFor({ state: 'visible', timeout: 10000 });

  const row250 = adjustPanel.locator('ul.mb-4.space-y-2 > li').filter({ hasText: '250 g' }).first();
  const managedAdjustButton = row250.getByRole('button', { name: 'Adjust variant stock' });
  assert.equal(
    await managedAdjustButton.isDisabled(),
    true,
    'The variant stock-adjust control must be disabled while code-pool sync manages stock',
  );
  assert.equal(
    await managedAdjustButton.getAttribute('aria-describedby'),
    `variant-stock-managed-${v250.id}`,
    'The disabled variant stock-adjust control must point to its code-pool management note',
  );
  assert.equal(
    await row250.getByRole('note').isVisible(),
    true,
    'The managed variant row must explain that its stock comes from the code pool',
  );

  const adjustUrl = `/api/v1/merchant/products/${product.id}/variants/${v250.id}/stock-adjust`;
  await row250.getByRole('button', { name: 'Manage digital delivery' }).click();
  const digitalSheet = adjustPage.getByRole('dialog').last();
  await digitalSheet.getByRole('button', { name: /Automatic digital delivery/ }).click();
  await digitalSheet.getByRole('switch', { name: 'Sync stock with the code count' }).waitFor({ state: 'visible', timeout: 10000 });
  const syncSwitch = digitalSheet.getByRole('switch', { name: 'Sync stock with the code count' });
  await digitalSheet.getByRole('radio', { name: 'Code pool' }).click();
  assert.equal(await syncSwitch.isChecked(), true, 'The variant digital sheet must expose code-pool sync as enabled');

  const digitalConfigUrl = `${API}/merchant/products/${product.id}/digital-delivery?variantId=${v250.id}`;
  const [digitalEnableResult] = await Promise.all([
    adjustPage.waitForResponse(
      (response) => response.url().includes(digitalConfigUrl) && response.request().method() === 'PUT',
      { timeout: 15000 },
    ),
    digitalSheet.getByRole('button', { name: 'Save digital delivery' }).click(),
  ]);
  assert.equal(
    digitalEnableResult.status(),
    200,
    `PUT ${digitalConfigUrl} enabling code-pool sync: expected 200, got ${digitalEnableResult.status()}`,
  );
  const enabledDigitalConfig = await checked(baseUrl, digitalConfigUrl, { token }, 200);
  assert.equal(
    enabledDigitalConfig.syncStockWithCodePool,
    true,
    `The variant digital config must report syncStockWithCodePool: true before the guard check, got ${JSON.stringify(enabledDigitalConfig)?.slice(0, 300)}`,
  );

  const blockedVariantAdjust = await request(baseUrl, adjustUrl, {
    token,
    method: 'POST',
    body: { delta: 1, reason: 'must be refused while code-pool sync is on' },
  });
  assert.equal(
    blockedVariantAdjust.status,
    422,
    `Variant-level stock-adjust while sync is on must be 422, got ${blockedVariantAdjust.status}`,
  );
  assert.equal(
    blockedVariantAdjust.body.code,
    'stock_managed_by_code_pool',
    `Variant-level stock-adjust must preserve the v0.9 stock guard code, got ${JSON.stringify(blockedVariantAdjust.body)?.slice(0, 300)}`,
  );

  await syncSwitch.click();
  assert.equal(await syncSwitch.isChecked(), false, 'The variant digital sheet must allow code-pool sync to be disabled');
  const [digitalSaveResult] = await Promise.all([
    adjustPage.waitForResponse(
      (response) => response.url().includes(digitalConfigUrl) && response.request().method() === 'PUT',
      { timeout: 15000 },
    ),
    digitalSheet.getByRole('button', { name: 'Save digital delivery' }).click(),
  ]);
  assert.equal(
    digitalSaveResult.status(),
    200,
    `PUT ${digitalConfigUrl} disabling code-pool sync: expected 200, got ${digitalSaveResult.status()}`,
  );
  const savedDigitalConfig = await checked(baseUrl, digitalConfigUrl, { token }, 200);
  assert.equal(
    savedDigitalConfig.syncStockWithCodePool,
    false,
    `The variant digital config must report syncStockWithCodePool: false, got ${JSON.stringify(savedDigitalConfig)?.slice(0, 300)}`,
  );

  await digitalSheet.getByRole('button', { name: 'Close' }).first().click();
  await adjustPanel.getByRole('button', { name: 'Close' }).first().click();
  await adjustPage.getByRole('button', { name: 'Manage variants' }).click();
  const reopenedPanel = adjustPage.getByRole('dialog').last();
  const reopenedRow250 = reopenedPanel.locator('ul.mb-4.space-y-2 > li').filter({ hasText: '250 g' }).first();
  await reopenedRow250.waitFor({ state: 'visible', timeout: 10000 });
  const manualAdjustButton = reopenedRow250.getByRole('button', { name: 'Adjust variant stock' });
  assert.equal(
    await manualAdjustButton.isDisabled(),
    false,
    'The variant stock-adjust control must re-enable after code-pool sync is turned off',
  );
  await manualAdjustButton.click();

  await reopenedRow250.locator(`#variant-delta-${v250.id}`).fill('3');
  await reopenedRow250.locator(`#variant-reason-${v250.id}`).fill('v070 e2e stock count correction');
  const [adjustResult] = await Promise.all([
    adjustPage.waitForResponse(
      (response) => response.url().includes(adjustUrl) && response.request().method() === 'POST',
      { timeout: 15000 },
    ),
    reopenedRow250.getByRole('button', { name: 'Apply' }).click(),
  ]);
  assert.equal(
    adjustResult.status(),
    200,
    `POST ${adjustUrl}: expected 200, got ${adjustResult.status()}`,
  );
  const postedHost = new URL(adjustResult.url()).pathname;
  assert.equal(
    postedHost,
    adjustUrl,
    `The panel must adjust stock on the variant endpoint, not the product one (saw ${postedHost})`,
  );

  const afterAdjust = await listMerchantVariants();
  assert.equal(
    byLabel(afterAdjust, '250 g').stock,
    7,
    'The variant stock-adjust must add the delta to the variant stock (4 + 3 = 7)',
  );
  assert.equal(byLabel(afterAdjust, '500 g').stock, 1, 'The other variant must be untouched by the adjust');

  // The product-level endpoint must refuse a variant product (the 422 the panel is designed around).
  const productLevel = await request(baseUrl, `${API}/merchant/products/${product.id}/stock-adjust`, {
    token,
    method: 'POST',
    body: { delta: 1, reason: 'must be refused' },
  });
  assert.equal(
    productLevel.status,
    422,
    `Product-level stock-adjust on a variant product must be 422, got ${productLevel.status}`,
  );
  step(5, 'Variant stock-adjust wired through the panel endpoint (delta applied on the variant).');

  await adjustContext.close();

  void address;
}
