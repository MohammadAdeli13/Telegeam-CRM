import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const API = '/api/v1';

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v100-${crypto.randomUUID()}`],
    ['user', JSON.stringify(user)],
  ]);
  const check = [...pairs]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  pairs.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return new URLSearchParams(pairs).toString();
}

async function request(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
    `${options?.method ?? 'GET'} ${pathname}: expected ${expectedStatus}, got ${result.status}`,
  );
  return result.body;
}

function flattenAttributes(leaf) {
  return (leaf.groups ?? []).flatMap((group) => group.attributes ?? []);
}

function uuidV5(namespace, name) {
  const namespaceBytes = Buffer.from(namespace.replaceAll('-', ''), 'hex');
  const digest = crypto.createHash('sha1').update(Buffer.concat([namespaceBytes, Buffer.from(name, 'utf8')])).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const TAXONOMY_NAMESPACE = uuidV5('00000000-0000-0000-0000-000000000000', 'telegram-crm:global-taxonomy');
function valueFor(attribute) {
  switch (attribute.dataType) {
    case 'select':
      assert.ok(attribute.options?.length, `Required select attribute ${attribute.code} has no options`);
      return { attributeCode: attribute.code, optionCode: attribute.options[0].code };
    case 'number':
      assert.ok(attribute.unitCode, `Number attribute ${attribute.code} has no unit`);
      return { attributeCode: attribute.code, numberValue: 1 };
    case 'boolean':
      return { attributeCode: attribute.code, booleanValue: true };
    case 'text':
      return { attributeCode: attribute.code, textValue: 'E2E taxonomy value' };
    default:
      assert.fail(`Unsupported taxonomy data type ${attribute.dataType}`);
  }
}

function assertNoPrivateKeys(value, path = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPrivateKeys(item, `${path}[${index}]`));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(
        !['sku', 'variantSku', 'costPrice'].includes(key),
        `Merchant-only key ${key} leaked at ${path}`,
      );
      assertNoPrivateKeys(child, `${path}.${key}`);
    }
  }
}

export async function runV100Taxonomy({
  browser,
  baseUrl,
  botToken,
  stubTelegramBootstrap,
  attachErrorListeners,
}) {
  assert.ok(baseUrl, 'v100 needs baseUrl');
  assert.ok(botToken, 'v100 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  assert.equal(typeof stubTelegramBootstrap, 'function', 'v100 needs the Telegram bootstrap stub');
  assert.equal(typeof attachErrorListeners, 'function', 'v100 needs the shared error listener');

  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v100-taxonomy-${suffix}`;
  const telegramId = 780000000 + crypto.randomInt(9_000_000);
  const initData = signedInitData(
    { id: telegramId, first_name: 'V100', last_name: 'Taxonomy', language_code: 'fa' },
    botToken,
  );
  let token = await checked(baseUrl, `${API}/auth/telegram`, {
    method: 'POST', body: { initData },
  }, 200).then((body) => body.accessToken);
  const shop = await checked(baseUrl, `${API}/merchants`, {
    token,
    method: 'POST',
    body: { name: `V100 Taxonomy ${suffix}`, slug, defaultLanguage: 'fa', currency: 'IRT' },
  }, 201);
  token = await checked(baseUrl, `${API}/auth/switch-tenant`, {
    token,
    method: 'POST',
    body: { tenantId: shop.id },
  }, 200).then((body) => body.accessToken);

  const tree = await checked(baseUrl, `${API}/taxonomy/tree`, { token }, 200);
  assert.ok(Array.isArray(tree) && tree.length > 0, 'Taxonomy tree must contain root categories');
  const leafSearch = await checked(
    baseUrl,
    `${API}/taxonomy/leaves?search=${encodeURIComponent('')}`,
    { token },
    200,
  );
  assert.ok(Array.isArray(leafSearch) && leafSearch.length > 0, 'Leaf search must return leaves');

  let leaf;
  let leafId;
  let variantAttribute;
  let unitAttribute;
  for (const candidate of leafSearch) {
    const detail = await checked(
      baseUrl,
      `${API}/taxonomy/leaves/${encodeURIComponent(candidate.slug)}`,
      { token },
      200,
    );
    const attrs = flattenAttributes(detail);
    const variant = attrs.find((attribute) => attribute.isVariant && attribute.dataType === 'select' && attribute.options?.length);
    const unitBearing = attrs.find((attribute) => attribute.dataType === 'number' && attribute.unitCode && attribute.unit?.code === attribute.unitCode);
    const requiredAreBuildable = attrs.filter((attribute) => attribute.isRequired).every((attribute) =>
      attribute.dataType !== 'select' || attribute.options?.length,
    );
    if (variant && unitBearing && requiredAreBuildable) {
      leaf = detail;
      leafId = uuidV5(TAXONOMY_NAMESPACE, `category:${candidate.slug}`);
      variantAttribute = variant;
      unitAttribute = unitBearing;
      break;
    }
  }
  assert.ok(leaf && variantAttribute && unitAttribute && leafId, 'No seeded leaf has both a selectable variant attribute and a numeric attribute with resolved unit metadata');
  assert.ok(leaf.depth === undefined || leaf.depth === 3, 'Taxonomy detail must be a leaf');

  const category = await checked(baseUrl, `${API}/merchant/categories`, {
    token,
    method: 'POST',
    body: {
      name: `V100 category ${suffix}`,
      nameEn: `V100 category ${suffix}`,
      slug: `v100c-${suffix}`,
      isActive: true,
    },
  }, 201);
  const product = await checked(baseUrl, `${API}/merchant/products`, {
    token,
    method: 'POST',
    body: {
      categoryId: category.id,
      name: `V100 product ${suffix}`,
      nameEn: `V100 product ${suffix}`,
      description: `taxonomy e2e ${suffix}`,
      price: 500000,
      stock: 5,
      isActive: true,
    },
  }, 201);

  const requiredAttributes = flattenAttributes(leaf).filter((attribute) => attribute.isRequired);
  const structuredAttributeValues = requiredAttributes.map(valueFor);
  if (!structuredAttributeValues.some((value) => value.attributeCode === variantAttribute.code)) {
    structuredAttributeValues.push(valueFor(variantAttribute));
  }
  if (!structuredAttributeValues.some((value) => value.attributeCode === unitAttribute.code)) {
    structuredAttributeValues.push(valueFor(unitAttribute));
  }
  const linkAndSave = await checked(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    body: { globalCategoryId: leafId, structuredAttributeValues },
  }, 200);
  assert.equal(linkAndSave.globalCategoryId, leafId, 'Product must link to the selected taxonomy leaf');
  assert.equal(linkAndSave.hasStructuredValues, structuredAttributeValues.length > 0);

  const updateValues = structuredAttributeValues.length
    ? structuredAttributeValues.map((value) => value.attributeCode === variantAttribute.code
      ? { ...value, optionCode: variantAttribute.options[0].code }
      : value)
    : [valueFor(variantAttribute)];
  const updated = await checked(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    body: { structuredAttributeValues: updateValues },
  }, 200);
  assert.equal(updated.hasStructuredValues, true, 'Structured attribute update must persist values');

  const axes = await checked(
    baseUrl,
    `${API}/merchant/products/${product.id}/variants/preset-axes`,
    { token },
    200,
  );
  assert.ok(axes.axes.some((axis) => axis.attributeCode === variantAttribute.code), 'Preset axes must include the leaf variant attribute');
  const variantOption = variantAttribute.options[0];
  const bulk = await checked(baseUrl, `${API}/merchant/products/${product.id}/variants/bulk`, {
    token,
    method: 'POST',
    body: {
      presetAxes: true,
      variants: [{
        label: `V100 option ${suffix}`,
        price: 510000,
        stock: 2,
        options: [{
          name: variantAttribute.titleFa,
          value: variantOption.labelFa,
          sortOrder: variantOption.sortOrder,
          attributeCode: variantAttribute.code,
          optionCode: variantOption.code,
        }],
      }],
    },
  }, 201);
  assert.ok(Array.isArray(bulk) && bulk.length > 0, 'Bulk preset variant creation must return variants');

  const storefrontPath = `${API}/storefront/${slug}/products/${product.id}`;
  const storefrontProduct = await checked(baseUrl, storefrontPath, { token }, 200);
  assertNoPrivateKeys(storefrontProduct);
  const groups = storefrontProduct.globalSpecificationGroups ?? [];
  const groupFa = groups.find((group) => typeof group.groupFa === 'string' && group.groupFa.length > 0)?.groupFa;
  assert.ok(groupFa, 'Storefront PDP must expose a Persian specification group');
  const renderedItems = groups.flatMap((group) => group.items ?? []);
  assert.ok(renderedItems.length > 0, 'Storefront PDP must expose specification items');
  assert.ok(renderedItems.some((item) => item.optionLabelFa || item.displayValue), 'PDP must render a Persian option label or display value');
  assert.ok(renderedItems.some((item) => item.unitSymbol), 'PDP must expose a unit symbol for a unit-bearing spec');

  const pageErrors = [];
  const consoleErrors = [];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await stubTelegramBootstrap(context);
    await context.addInitScript((rawInitData) => {
      window.Telegram = {
        WebApp: { initData: rawInitData, colorScheme: 'dark', ready: () => {}, expand: () => {} },
      };
    }, initData);
    const page = await context.newPage();
    const listeners = attachErrorListeners(page);
    await page.goto(`${baseUrl}/s/${slug}/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.getByText(product.name).waitFor({ timeout: 15000 });
    const visibleDom = await page.locator('body').innerText();
    assert.ok(visibleDom.includes(groupFa), 'Visible PDP text must include a specification group');
    assert.ok(visibleDom.length > 0, 'Storefront must render visible content');
    assert.doesNotMatch(visibleDom, /\b(?:sku|variantSku|costPrice)\b/i, 'Private product field names must not appear in visible text');
    const renderedForbidden = await page.locator('body').evaluate((body) => {
      const forbidden = new Set(['sku', 'variantsku', 'costprice']);
      const violations = [];
      for (const element of [body, ...body.querySelectorAll('*')]) {
        for (const attribute of element.attributes) {
          if (forbidden.has(attribute.name.toLowerCase())) violations.push(attribute.name);
        }
      }
      return violations;
    });
    assert.deepEqual(renderedForbidden, [], 'Private product keys must not appear as rendered DOM attributes');
    await page.waitForTimeout(0);
    assert.deepEqual(listeners?.pageErrors ?? [], [], 'Uncaught page errors were recorded');
    assert.deepEqual(listeners?.sameOriginConsoleErrors ?? [], [], 'Console errors were recorded');
  } finally {
    await context.close();
  }

  const cleared = await checked(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    body: { globalCategoryId: null },
  }, 200);
  assert.equal(cleared.globalCategoryId ?? null, null, 'Clearing taxonomy link must clear the category');
  assert.equal(cleared.hasStructuredValues, false, 'Clearing taxonomy link must clear structured values');

  console.log(`[E2E] v100 taxonomy passed for isolated shop ${slug}; compose down -v provides full teardown.`);
}

async function runDirect() {
  const baseUrl = (process.env.E2E_BASE_URL || 'http://localhost:8090').replace(/\/$/, '');
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  assert.ok(botToken, 'TELEGRAM_BOT_TOKEN env var is required');
  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
  const errors = { pageErrors: [], sameOriginConsoleErrors: [] };
  const stubTelegramBootstrap = async (context) => {
    await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
    );
  };
  const attachErrorListeners = (page) => {
    page.on('pageerror', (error) => errors.pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !/fonts\.(googleapis|gstatic)\.com|cloudflareinsights\.com/.test(message.text())) {
        errors.sameOriginConsoleErrors.push(message.text());
      }
    });
    return errors;
  };
  try {
    await runV100Taxonomy({ browser, baseUrl, botToken, stubTelegramBootstrap, attachErrorListeners });
    assert.deepEqual(errors.pageErrors, [], `Uncaught page errors: ${errors.pageErrors.join('; ')}`);
    assert.deepEqual(errors.sameOriginConsoleErrors, [], `Console errors: ${errors.sameOriginConsoleErrors.join('; ')}`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  runDirect().catch((error) => {
    console.error('[E2E] v100 taxonomy failed:', error.message);
    process.exitCode = 1;
  });
}
