import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { hasDarkClass, selectThemeMode } from './theme-picker.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `b2-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

async function request(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { response, body };
}

async function seedMerchant(baseUrl, botToken) {
  const id = 700000000 + crypto.randomInt(1000000);
  const user = { id, first_name: 'B2', last_name: 'QA', language_code: 'fa' };
  const auth = await request(baseUrl, '/api/v1/auth/telegram', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: signedInitData(user, botToken) }),
  });
  assert.equal(auth.response.status, 200, `B2 isolated merchant auth: ${JSON.stringify(auth.body)}`);
  let token = auth.body.accessToken;
  const slug = `b2-qa-${crypto.randomBytes(5).toString('hex')}`;
  const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
  const shop = await request(baseUrl, '/api/v1/merchants', {
    method: 'POST', headers: headers(), body: JSON.stringify({ name: 'B2 QA Shop', slug, defaultLanguage: 'fa', currency: 'IRR' }),
  });
  assert.equal(shop.response.status, 201, `B2 shop creation: ${JSON.stringify(shop.body)}`);
  const switched = await request(baseUrl, '/api/v1/auth/switch-tenant', {
    method: 'POST', headers: headers(), body: JSON.stringify({ tenantId: shop.body.id }),
  });
  assert.equal(switched.response.status, 200, `B2 tenant switch: ${JSON.stringify(switched.body)}`);
  token = switched.body.accessToken;
  // v0.11.0 PR-3: every product must link to a global taxonomy leaf; the legacy tenant
  // category CRUD route is gone, so the fixture resolves the seeded catch-all leaf first.
  const leaves = await request(baseUrl, '/api/v1/taxonomy/leaves?search=', { headers: headers() });
  assert.equal(leaves.response.status, 200, `B2 taxonomy leaves: ${JSON.stringify(leaves.body)}`);
  const leafSummary = leaves.body.find((entry) => entry.slug === 'other-products') ?? leaves.body[0];
  assert.ok(leafSummary?.slug, 'B2 taxonomy leaves must expose a selectable leaf');
  const leaf = await request(baseUrl, `/api/v1/taxonomy/leaves/${leafSummary.slug}`, { headers: headers() });
  assert.equal(leaf.response.status, 200, `B2 taxonomy leaf: ${JSON.stringify(leaf.body)}`);
  const product = await request(baseUrl, '/api/v1/merchant/products', {
    method: 'POST', headers: headers(), body: JSON.stringify({ globalCategoryId: leaf.body.id, name: 'B2 QA Product', nameEn: 'B2 QA Product', description: 'Durable refinement test fixture', price: 25000, stock: 8, isActive: true }),
  });
  assert.equal(product.response.status, 201, `B2 product creation: ${JSON.stringify(product.body)}`);
  return { token, slug, product: product.body, user, initData: signedInitData(user, botToken) };
}

async function assertQrDownload(page, url) {
  const absolute = new URL(url);
  assert.ok(['http:', 'https:'].includes(absolute.protocol), `QR must use an absolute network URL: ${url}`);
  assert.equal(absolute.origin, new URL(page.url()).origin, 'QR artifact must be same-origin');
  assert.ok(!url.startsWith('blob:'), 'QR bridge/download must not receive a blob URL');
  const response = await page.request.get(`${url}${url.includes('?') ? '&' : '?'}download=1`);
  assert.equal(response.status(), 200, `QR attachment request failed: ${url}`);
  assert.match(response.headers()['content-type'] ?? '', /image\/png/);
  assert.match(response.headers()['content-disposition'] ?? '', /attachment/i);
  const bytes = await response.body();
  assert.deepEqual(bytes.subarray(0, 8), PNG_SIGNATURE, 'QR response must be a PNG');
  assert.ok(bytes.readUInt32BE(16) >= 256, 'QR PNG must be legible');
  assert.equal(bytes.readUInt32BE(20), bytes.readUInt32BE(16), 'QR PNG must be square');
}

export async function runB2Refinements({ browser, baseUrl, botToken, stubTelegramBootstrap, attachErrorListeners, pageErrors, sameOriginConsoleErrors, scratchDir }) {
  const fixture = await seedMerchant(baseUrl, botToken);
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, acceptDownloads: true });
  await stubTelegramBootstrap(context);
  await context.addInitScript((rawInitData) => {
    const calls = { openTelegramLink: [], downloadFile: [] };
    window.__b2BridgeCalls = calls;
    window.Telegram = { WebApp: {
      initData: rawInitData, colorScheme: 'light',
      ready() {}, expand() {},
      openTelegramLink(url) { calls.openTelegramLink.push(url); },
      isVersionAtLeast() { return true; },
      downloadFile(options, callback) { calls.downloadFile.push(options); callback?.(false); },
    } };
  }, fixture.initData);
  const page = await context.newPage();
  attachErrorListeners(page);
  page.on('download', async (download) => {
    const path = await download.path();
    assert.ok(path, `Download ${download.suggestedFilename()} must produce bytes`);
    const fs = await import('node:fs/promises');
    const bytes = await fs.readFile(path);
    assert.deepEqual(bytes.subarray(0, 8), PNG_SIGNATURE);
    assert.ok(bytes.readUInt32BE(16) >= 256, 'downloaded QR PNG must be legible');
    assert.equal(bytes.readUInt32BE(20), bytes.readUInt32BE(16), 'downloaded QR PNG must be square');
  });
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.waitForURL('**/merchant', { timeout: 15000 });
  await page.getByText('نمای کلی فروشگاه').waitFor({ timeout: 10000 });

  // KPI geometry is sampled at the contracted 375px width; repeat per locale/theme.
  for (const language of ['fa', 'en']) {
    for (const theme of ['light', 'dark']) {
      const currentLanguage = await page.locator('html').getAttribute('lang');
      if (currentLanguage !== language) {
        await page.getByRole('button', { name: /تغییر زبان|Change language/ }).click();
      }
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      // v0.4.1 §B: the header control is a two-state toggle again (light ⇄ dark), so
      // reaching a mode is one click. The `.dark` class the Tailwind `dark:` variant
      // keys on is still a projection of that mode and must follow it.
      await selectThemeMode(page, theme, language);
      assert.equal(await hasDarkClass(page), theme === 'dark', `${language}: the .dark projection must follow the ${theme} mode`);
      const cards = page.locator('ul.grid.grid-cols-2 > li > a > div');
      assert.equal(await cards.count(), 4, 'Dashboard must expose exactly four KPI cards');
      const result = await cards.evaluateAll((nodes) => nodes.map((card) => {
        const rows = [...card.children].filter((child) => child.getBoundingClientRect().height > 0);
        const data = rows[1];
        const icon = rows[0]?.querySelector('svg')?.getBoundingClientRect();
        const label = data?.querySelector('p:first-child')?.getBoundingClientRect();
        const value = data?.querySelector('p:last-child')?.getBoundingClientRect();
        const content = card.getBoundingClientRect();
        const style = data ? getComputedStyle(data) : null;
        return {
          rowCount: rows.length,
          icon: icon?.toJSON(),
          label: label?.toJSON(),
          value: value?.toJSON(),
          row: data?.getBoundingClientRect().toJSON(),
          contentRight: content.right - (parseFloat(getComputedStyle(card).paddingRight) || 0),
          justifyBetween: style?.justifyContent === 'space-between',
          overflow: card.scrollWidth > card.clientWidth,
        };
      }));
      for (const [index, card] of result.entries()) {
        assert.ok(card.rowCount >= 2, `${language}/${theme} KPI ${index + 1} needs icon + data rows`);
        assert.ok(card.icon && card.label && card.value, `${language}/${theme} KPI ${index + 1} needs icon, label and value`);
        assert.ok(card.icon.y + card.icon.height <= card.row.y + 1, `${language}/${theme} KPI ${index + 1} icon and label/value must be distinct vertical rows`);
        assert.ok(card.justifyBetween, `${language}/${theme} KPI ${index + 1} label/value row must justify-between`);
        // A shared space-between flex parent is the row contract; different font sizes need not have equal top edges.
        assert.ok(card.justifyBetween && card.label.top < card.row.bottom && card.value.top < card.row.bottom, `${language}/${theme} KPI ${index + 1} label/value must share one row`);
        assert.ok(language === 'fa' ? card.value.right <= card.label.left : card.label.right <= card.value.left, `${language}/${theme} KPI ${index + 1} label and value overlap`);
        const endEdge = language === 'fa' ? card.row.left : card.row.right;
        assert.ok(Math.abs((language === 'fa' ? card.value.left : card.value.right) - endEdge) <= 1, `${language}/${theme} KPI ${index + 1} value must align to logical content end`);
        assert.equal(card.overflow, false, `${language}/${theme} KPI ${index + 1} overflows`);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${language}/${theme} dashboard document overflow`);
    }
  }

  await page.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
  await page.getByText('B2 QA Product').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: /بیشتر.*B2 QA Product|More.*B2 QA Product/i }).click();
  await page.getByRole('button', { name: /QR code محصول|Product QR code/ }).click();
  await page.getByRole('img', { name: /QR code محصول|Product QR code/ }).waitFor({ state: 'visible', timeout: 10000 });
  const productQr = page.getByRole('img', { name: /QR code محصول|Product QR code/ });
  const productQrUrl = await productQr.getAttribute('src');
  await assertQrDownload(page, productQrUrl);
  const productDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /بارگیری تصویر|Download image/ }).click();
  const productDownloadEvent = await productDownload;
  assert.match(productDownloadEvent.suggestedFilename(), /product-.*-qr\.png$/);
  const bridgeCalls = await page.evaluate(() => window.__b2BridgeCalls);
  assert.ok(bridgeCalls.downloadFile.every(({ url }) => /^https?:\/\//.test(url)), 'Telegram download bridge must receive only absolute HTTP(S) URLs');
  assert.ok(bridgeCalls.downloadFile.every(({ url }) => !url.startsWith('blob:')));

  // Product action is a real navigation to the prepared post; no business API is fulfilled/mocked.
  await page.getByRole('button', { name: /بستن|Close/ }).last().click().catch(() => {});
  await page.getByRole('button', { name: /بیشتر.*B2 QA Product|More.*B2 QA Product/i }).click();
  await page.getByRole('button', { name: /پست آماده محصول|Prepared product post|Product post preview/ }).click();
  // F3 — the preview renders the outgoing caption once; the description lives inside it.
  await page
    .getByTestId('channel-caption')
    .filter({ hasText: 'Durable refinement test fixture' })
    .waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[role="dialog"] img[src*="qr"]').count(), 0, 'Prepared post must not contain QR markup');
  const share = page.getByRole('button', { name: /ارسال به تلگرام|Send to Telegram/ });
  await share.click();
  const opened = await page.evaluate(() => window.__b2BridgeCalls.openTelegramLink);
  assert.equal(opened.length, 1, 'Telegram share bridge must be called once in the tap handler');
  assert.match(opened[0], /^https:\/\/t\.me\/share\/url\?/);
  assert.equal(await page.evaluate(() => window.__b2BridgeCalls.downloadFile.length), bridgeCalls.downloadFile.length, 'Sharing must not invoke download bridge or clipboard path');

  const expectedErrorText = 'Failed to load resource: the server responded with a status of 409 (Conflict)';
  let expectedConsoleMessage;
  const expectedChannelError = new Promise((resolve) => {
    const listener = (message) => {
      if (message.type() === 'error' && message.text() === expectedErrorText) {
        expectedConsoleMessage = message.text();
        page.off('console', listener);
        resolve(message.text());
      }
    };
    page.on('console', listener);
  });
  // v0.5.0 item 2 — the second «ارسال به کانال» button is gone. Publishing now happens exactly once,
  // through the unified «نوشتهٔ کانال» panel, so the refusal is proven there.
  const missingChannelResponse = page.waitForResponse((response) =>
    response.url().endsWith('/channel/posts/publish'),
  );
  await page.getByRole('button', { name: /انتشار در کانال|Publish to channel/ }).click();
  const channelResponse = await missingChannelResponse;
  assert.equal(channelResponse.status(), 409);
  assert.equal((await channelResponse.json()).code, 'channel_not_connected');
  assert.equal(await expectedChannelError, expectedErrorText);
  const expectedIndex = sameOriginConsoleErrors.indexOf(expectedErrorText);
  assert.notEqual(expectedIndex, -1, 'expected publish 409 must be recorded by global console tracker');
  sameOriginConsoleErrors.splice(expectedIndex, 1);
  assert.ok(expectedConsoleMessage);
  const expectedChannelCopy = await page.locator('html').getAttribute('lang') === 'fa'
    ? 'هنوز کانالی وصل نیست؛ اول یک کانال وصل کنید.'
    : 'No channel is linked yet; connect one first.';
  assert.equal(await page.getByText(expectedChannelCopy, { exact: true }).count(), 1);

  // Preserve local evidence only; screenshots are deliberately not captured or transmitted.
  assert.ok(typeof scratchDir === 'string');
  console.log('[E2E] B2: isolated live shop, dashboard KPI geometry (fa/en × light/dark), product QR PNG/download and prepared-post Telegram bridge passed.');
  await context.close();
}
