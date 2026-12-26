import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveOtherProductsLeafId } from './taxonomy-leaf.mjs';

// v0.3.0-b7 — runtime bot identity, the share surface and the stock ledger, plus the three
// geometry proofs the wave contract asks for (PDP clearance, flush sticky footer, 44 px presets).
// Every check drives the real API or the real UI; nothing is stubbed.

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `b7-${crypto.randomUUID()}`],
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

async function contextFor(browser, initData, stubTelegramBootstrap) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await stubTelegramBootstrap(context);
  await context.addInitScript((raw) => {
    window.Telegram = { WebApp: { initData: raw, colorScheme: 'light', ready() {}, expand() {} } };
  }, initData);
  return context;
}

export async function runV030b7({ browser, baseUrl, botToken, stubTelegramBootstrap, attachErrorListeners }) {
  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `b7-${suffix}`;
  const id = 830000000 + crypto.randomInt(10000000);
  const merchantInit = signedInitData({ id, first_name: 'B7', last_name: 'Merchant', language_code: 'fa' }, botToken);
  const buyerInit = signedInitData({ id: id + 20000000, first_name: 'B7', last_name: 'Buyer', language_code: 'fa' }, botToken);

  let token = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: merchantInit }, 200)).accessToken;
  const shop = await checked(baseUrl, '/api/v1/merchants', token, 'POST', { name: 'B7 QA Shop', slug, defaultLanguage: 'fa', currency: 'IRT' }, 201);
  token = (await checked(baseUrl, '/api/v1/auth/switch-tenant', token, 'POST', { tenantId: shop.id }, 200)).accessToken;
  const buyerToken = (await checked(baseUrl, '/api/v1/auth/telegram', null, 'POST', { initData: buyerInit }, 200)).accessToken;

  // v0.11.0 PR-3: no legacy tenant category and no legacy `specifications` rows — the product is
  // linked to the `other-products` catch-all leaf (required on create) with custom spec rows.
  const otherLeafId = await resolveOtherProductsLeafId(baseUrl, token);
  const product = await checked(baseUrl, '/api/v1/merchant/products', token, 'POST', {
    globalCategoryId: otherLeafId,
    name: 'ماگ آزمون ب۷',
    nameEn: 'B7 test mug',
    price: 120000,
    stock: 20,
    isActive: true,
    customSpecifications: [
      { title: 'جنس', value: 'سرامیک' },
      { title: 'ظرفیت', value: '۳۵۰ میلی‌لیتر' },
      { title: 'رنگ', value: 'مشکی' },
    ],
  }, 201);

  // --- API: runtime identity + the public share page --------------------------------------
  const config = await checked(baseUrl, '/api/v1/public/config', null, 'GET', undefined, 200);
  assert.equal(config.botUsername, 'jarasapp_bot', 'the identity must come from runtime config');
  assert.equal(config.miniAppShortName, 'shop');
  assert.equal(config.miniAppBaseLink, 'https://t.me/jarasapp_bot/shop');

  const sharePage = await fetch(`${baseUrl}/share/s/${slug}`, { headers: { 'User-Agent': 'TelegramBot (like TwitterBot)' } });
  assert.equal(sharePage.status, 200, 'the crawler must get the OG page');
  assert.match(sharePage.headers.get('content-type') ?? '', /text\/html/);
  const shareHtml = await sharePage.text();
  assert.match(shareHtml, /property="og:title"/);
  assert.match(shareHtml, /\/share\/assets\/jaras-default\.png/, 'no logo set means the JARAS default icon');
  assert.doesNotMatch(shareHtml, /http-equiv="refresh"/, 'a redirect here would kill the Telegram preview');

  const browserView = await fetch(`${baseUrl}/share/s/${slug}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14)' } });
  assert.match(await browserView.text(), /http-equiv="refresh"/, 'real browsers bounce into the Mini App');

  const prepared = await checked(baseUrl, '/api/v1/merchant/shop/prepared-share', token, 'POST', undefined, 200);
  assert.ok(prepared.shareUrl.endsWith(`/share/s/${slug}`), 'the share URL is the public page, not a deep link');
  assert.equal(typeof prepared.shareUrl, 'string');

  // --- API: the ledger records a manual adjustment -----------------------------------------
  await checked(baseUrl, `/api/v1/merchant/products/${product.id}/stock-adjust`, token, 'POST', { delta: 5, reason: 'قفسه‌شماری' }, 200);
  const history = await checked(baseUrl, `/api/v1/merchant/products/${product.id}/stock-history?filter=manual&pageSize=10`, token, 'GET', undefined, 200);
  assert.equal(history.total, 1, 'exactly one manual movement so far');
  assert.equal(history.items[0].source, 'ManualAdjustment');
  assert.equal(history.items[0].stockBefore, 20);
  assert.equal(history.items[0].stockAfter, 25);
  assert.equal(history.items[0].reason, 'قفسه‌شماری');
  console.log('[E2E] B7 A PASS: runtime bot identity, crawler OG page + browser redirect, prepared share, ledger row.');

  const merchantContext = await contextFor(browser, merchantInit, stubTelegramBootstrap);
  const buyerContext = await contextFor(browser, buyerInit, stubTelegramBootstrap);
  const merchant = await merchantContext.newPage();
  const buyer = await buyerContext.newPage();
  attachErrorListeners(merchant);
  attachErrorListeners(buyer);
  try {
    // --- Proof 1: the sticky footer ends exactly at the sheet edge ------------------------
    await merchant.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
    await merchant.getByRole('button', { name: 'ویرایش محصول' }).first().click();
    const dialog = merchant.getByRole('dialog').first();
    await dialog.waitFor({ state: 'visible' });
    const footerGeometry = await merchant.evaluate(() => {
      const panel = document.querySelector('[role="dialog"]');
      if (!panel) return null;
      const footer = [...panel.querySelectorAll('*')].find((node) => {
        const cls = node.getAttribute('class') ?? '';
        return cls.includes('sticky') && (cls.includes('bottom-0') || cls.includes('bottom-[calc'));
      });
      if (!footer) return null;
      const panelBox = panel.getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      return {
        gap: Math.round((panelBox.bottom - footerBox.bottom) * 10) / 10,
        innerPadding: Math.round(parseFloat(getComputedStyle(footer).paddingBottom)),
        footerHeight: Math.round(footerBox.height),
      };
    });
    assert.ok(footerGeometry, 'the sticky footer must exist inside the product sheet');
    assert.ok(Math.abs(footerGeometry.gap) <= 1, `footer must sit flush on the sheet edge (gap ${footerGeometry.gap}px)`);
    assert.ok(footerGeometry.innerPadding >= 12, `safe-area padding belongs inside the footer (got ${footerGeometry.innerPadding}px)`);
    assert.ok(footerGeometry.footerHeight >= 44, 'the footer must keep a 44 px touch target');
    console.log(`[E2E] B7 B PASS: sticky footer flush (gap ${footerGeometry.gap}px, inner padding ${footerGeometry.innerPadding}px).`);

    // The product sheet stays open above the grid, so its backdrop would intercept the card
    // actions that Proof 2/3 need — close it through the sheet's own cancel action.
    const editDialog = merchant.getByRole('dialog', { name: 'ویرایش محصول' });
    await editDialog.getByRole('button', { name: 'انصراف', exact: true }).click();
    await editDialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // --- Proof 2: five presets, all 44 px, and the toggle owns the sign ------------------
    await merchant.getByRole('button', { name: 'موجودی', exact: true }).first().click();
    const stockSheet = merchant.getByRole('dialog').filter({ hasText: 'تغییر موجودی انبار' }).first();
    await stockSheet.waitFor({ state: 'visible' });
    const presets = stockSheet.locator('button.min-w-11[aria-pressed]');
    const presetLabels = await presets.allTextContents();
    assert.deepEqual(
      presetLabels.map((label) => label.trim()),
      ['۱', '۵', '۱۰', '۵۰', '۱۰۰'],
      'exactly the five positive presets, in Persian digits, and nothing negative',
    );
    const presetBoxes = await presets.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height) };
      }),
    );
    for (const box of presetBoxes) {
      assert.ok(box.height >= 44, `every preset must be ≥44 px tall (got ${box.height})`);
    }
    await stockSheet.getByRole('button', { name: 'کاهش (−)', exact: true }).click();
    await presets.nth(3).click();
    const preview = (await stockSheet.locator('p[aria-live="polite"]').first().textContent()) ?? '';
    // The sheet clamps at zero: a decrease larger than the current stock must never preview a
    // negative value (the API would reject it anyway, but the UI must not offer it).
    const previewValue = preview.split(':').pop()?.trim() ?? '';
    assert.ok(!previewValue.includes('−'), `preview must never go negative, got "${preview}"`);
    assert.match(previewValue, /^[۰-۹]+$/u, `preview must be a Persian digit count, got "${preview}"`);
    assert.equal(previewValue, '۰', `decrease + ۵۰ from ≤۲۰ must clamp to ۰, got "${previewValue}"`);
    console.log('[E2E] B7 C PASS: five presets, all ≥44 px, sign owned by the toggle, preview clamps at ۰.');

    // --- Proof 3: the last spec row clears the buy bar -----------------------------------
    await buyer.goto(`${baseUrl}/s/${shop.slug}/products/${product.id}`, { waitUntil: 'networkidle' });
    const scroller = buyer.getByTestId('pdp-scroll-content');
    await scroller.waitFor({ state: 'visible' });
    await buyer.evaluate(() => {
      const node = document.querySelector('[data-testid="pdp-scroll-content"]');
      if (node) node.scrollTop = node.scrollHeight;
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await buyer.waitForTimeout(600);
    const geometry = await buyer.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="pdp-spec-sheet"] dl > div')];
      const last = rows[rows.length - 1];
      const bar = document.querySelector('[data-testid="product-buy-bar"]');
      const container = document.querySelector('[data-testid="pdp-scroll-content"]');
      if (!last || !bar) return null;
      const barBox = bar.getBoundingClientRect();
      const lastBox = last.getBoundingClientRect();
      return {
        clearance: Math.round((barBox.top - lastBox.bottom) * 10) / 10,
        barHeight: Math.round(barBox.height),
        barTop: Math.round(barBox.top),
        lastBottom: Math.round(lastBox.bottom),
        scrollTop: container ? Math.round(container.scrollTop) : null,
        scrollHeight: container ? container.scrollHeight : null,
        clientHeight: container ? container.clientHeight : null,
        paddingBottom: container ? getComputedStyle(container).paddingBottom : null,
        windowScrollY: Math.round(window.scrollY),
        documentHeight: document.documentElement.scrollHeight,
      };
    });
    console.log(`[E2E] B7 geometry ${JSON.stringify(geometry)}`);
    assert.ok(geometry !== null, 'the PDP must expose the spec rows and the buy bar');
    const clearance = geometry.clearance;
    assert.ok(clearance >= 0, `the last spec row must end above the buy bar (overlap ${-clearance}px)`);
    console.log(`[E2E] B7 D PASS: last spec row clears the buy bar by ${clearance}px.`);
  } finally {
    await merchantContext.close();
    await buyerContext.close();
  }
}
