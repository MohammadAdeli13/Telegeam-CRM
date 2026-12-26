import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveOtherProductsLeafId } from './taxonomy-leaf.mjs';

const API = '/api/v1';

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['user', JSON.stringify(user)],
  ]);
  const dataCheckString = [...pairs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return [...pairs.entries()].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
}

async function request(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function checked(baseUrl, pathname, options, expectedStatus) {
  const result = await request(baseUrl, pathname, options);
  assert.equal(result.status, expectedStatus, `${options?.method ?? 'GET'} ${pathname}: ${JSON.stringify(result.body)}`);
  return result.body;
}

export async function runV090Verification({ baseUrl, botToken }) {
  assert.ok(botToken, 'v090 requires TELEGRAM_BOT_TOKEN to sign Mini App initData');
  const suffix = crypto.randomBytes(5).toString('hex');
  const telegramId = 900000000 + crypto.randomInt(9_000_000);
  let token = await checked(baseUrl, `${API}/auth/telegram`, {
    method: 'POST',
    body: { initData: signedInitData({ id: telegramId, first_name: 'V090', last_name: 'Audit', language_code: 'en' }, botToken) },
  }, 200).then((body) => body.accessToken);
  const shop = await checked(baseUrl, `${API}/merchants`, {
    token, method: 'POST', body: { name: `V090 ${suffix}`, slug: `v090-${suffix}`, defaultLanguage: 'en', currency: 'IRT' },
  }, 201);
  token = await checked(baseUrl, `${API}/auth/switch-tenant`, { token, method: 'POST', body: { tenantId: shop.id } }, 200).then((body) => body.accessToken);
  // v0.11.0 PR-3: products require globalCategoryId (422 global_category_required).
  const otherLeafId = await resolveOtherProductsLeafId(baseUrl, token);
  const product = await checked(baseUrl, `${API}/merchant/products`, {
    token,
    method: 'POST',
    body: { globalCategoryId: otherLeafId, name: `V090 ${suffix}`, nameEn: `V090 ${suffix}`, description: 'v0.9.0 verification', price: 125000, stock: 0, isActive: true },
  }, 201);

  const variants = await checked(baseUrl, `${API}/merchant/products/${product.id}/variants/bulk`, {
    token,
    method: 'POST',
    body: {
      variants: [
        { label: 'Inherited A', price: null, stock: 2, isActive: true, options: [{ name: 'Edition', value: 'A' }] },
        { label: 'Inherited B', price: null, stock: 3, isActive: true, options: [{ name: 'Edition', value: 'B' }] },
      ],
    },
  }, 201);
  assert.equal(variants.length, 2, 'Bulk variant create must return both variants');
  for (const variant of variants) {
    assert.ok(!Object.hasOwn(variant, 'price') || variant.price === null, 'Inherited variant price must be omitted or null on the wire');
    assert.equal(variant.effectivePrice, product.price, 'Inherited variant effectivePrice must equal the product base price');
    assert.equal(variant.inheritsBasePrice, true, 'Inherited variant must identify its base-price inheritance');
  }

  const publicProduct = await checked(baseUrl, `${API}/storefront/${shop.slug}/products/${product.id}`, {}, 200);
  const raw = JSON.stringify(publicProduct);
  for (const forbidden of ['variantSku', 'sku', 'costPrice']) {
    assert.equal(Object.hasOwn(publicProduct, forbidden), false, `Storefront product must not expose ${forbidden}`);
    assert.equal(raw.includes(`"${forbidden}"`), false, `Nested storefront DTO must not expose ${forbidden}`);
  }
  const storefrontVariants = publicProduct.variants;
  assert.ok(Array.isArray(storefrontVariants), 'Storefront product variants must be an array');
  assert.ok(storefrontVariants.length > 0, 'Storefront product must include variants');
  assert.equal(storefrontVariants.length, 2, 'Storefront product must return both variants');
  assert.deepEqual(storefrontVariants.map((variant) => variant.label), ['Inherited A', 'Inherited B']);
  for (const variant of storefrontVariants) {
    assert.equal(variant.effectivePrice, product.price, 'Storefront inherited variant should expose its effective price');
    assert.equal(variant.inheritsBasePrice, true);
  }
  console.log('[E2E] v090 bulk variant inheritance and storefront DTO privacy passed.');
}
