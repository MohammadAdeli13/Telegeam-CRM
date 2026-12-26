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

const GUID_EMPTY = '00000000-0000-0000-0000-000000000000';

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
    `${API}/taxonomy/leaves?search=`,
    { token },
    200,
  );
  assert.ok(Array.isArray(leafSearch) && leafSearch.length > 0, 'Leaf search must return leaves');

  // PR-2: the leaf id comes straight from the taxonomy read (PR-1c made it authoritative) — no
  // uuidV5 derivation. The search term matches TitleFa (ILIKE) only, never the slug, so this walks
  // the full leaf list and resolves the details by slug.
  let leaf;
  let leafId;
  let otherProductsLeaf;
  let otherProductsLeafId;
  let variantAttribute;
  let unitAttribute;
  let customAttribute;
  for (const candidate of leafSearch) {
    const detail = await checked(
      baseUrl,
      `${API}/taxonomy/leaves/${encodeURIComponent(candidate.slug)}`,
      { token },
      200,
    );
    if (candidate.slug === 'other-products') {
      otherProductsLeaf = detail;
      otherProductsLeafId = detail.id;
      continue;
    }
    if (leaf) continue;
    const attrs = flattenAttributes(detail);
    const variant = attrs.find((attribute) => attribute.isVariant && attribute.dataType === 'select' && attribute.options?.length);
    const unitBearing = attrs.find((attribute) => attribute.dataType === 'number' && attribute.unitCode && attribute.unit?.code === attribute.unitCode);
    const freeText = attrs.find((attribute) =>
      attribute.allowCustom && attribute.dataType === 'select' && !attribute.isVariant,
    );
    const requiredAreBuildable = attrs.filter((attribute) => attribute.isRequired).every((attribute) =>
      attribute.dataType !== 'select' || attribute.options?.length,
    );
    // The leaf must also be a predefined-attribute leaf (allowCustomAttributes false) so the relink
    // below can prove the custom-spec rows are dropped.
    if (variant && unitBearing && freeText && requiredAreBuildable && detail.allowCustomAttributes === false) {
      leaf = detail;
      leafId = detail.id;
      variantAttribute = variant;
      unitAttribute = unitBearing;
      customAttribute = freeText;
    }
  }
  assert.ok(leaf && variantAttribute && unitAttribute && customAttribute && leafId, 'No seeded predefined leaf carries a variant select, a unit-bearing number, and an allow_custom select attribute');
  assert.ok(otherProductsLeaf && otherProductsLeafId, 'Seed must contain the other-products catch-all leaf');
  assert.ok(leaf.depth === undefined || leaf.depth === 3, 'Taxonomy detail must be a leaf');
  assert.notEqual(leafId, otherProductsLeafId, 'The structured leaf and the other-products leaf must differ');

  // PR-2: zero legacy merchant category creation. The product is filed by `globalCategoryId` only.
  const product = await checked(baseUrl, `${API}/merchant/products`, {
    token,
    method: 'POST',
    body: {
      globalCategoryId: leafId,
      name: `V100 product ${suffix}`,
      nameEn: `V100 product ${suffix}`,
      description: `taxonomy e2e ${suffix}`,
      price: 500000,
      stock: 5,
      isActive: true,
    },
  }, 201);
  assert.equal(product.globalCategoryId, leafId, 'The created product must link to the structured leaf');
  // PR-3: the legacy tenant category field is gone from the DTO entirely.
  assert.equal(Object.hasOwn(product, 'categoryId'), false, 'The created product must not expose a legacy tenant category field');

  const requiredAttributes = flattenAttributes(leaf).filter((attribute) => attribute.isRequired);
  const structuredAttributeValues = requiredAttributes.map(valueFor);
  if (!structuredAttributeValues.some((value) => value.attributeCode === variantAttribute.code)) {
    structuredAttributeValues.push(valueFor(variantAttribute));
  }
  if (!structuredAttributeValues.some((value) => value.attributeCode === unitAttribute.code)) {
    structuredAttributeValues.push(valueFor(unitAttribute));
  }
  // One predefined optionCode plus one allow_custom value (customText) in the same payload.
  const customValue = 'V100 custom brand';
  structuredAttributeValues.push({ attributeCode: customAttribute.code, customText: customValue });

  const linkAndSave = await checked(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    // v0.11.0 PR-3 (§9.8 A7): globalCategoryId is required on update — echo the unchanged leaf.
    body: { globalCategoryId: leafId, structuredAttributeValues },
  }, 200);
  assert.equal(linkAndSave.globalCategoryId, leafId, 'Product must stay linked to the selected taxonomy leaf');
  assert.equal(Object.hasOwn(linkAndSave, 'categoryId'), false, 'The edited product must not expose a legacy tenant category field');
  assert.equal(linkAndSave.hasStructuredValues, true, 'Structured attribute submission must persist values');
  const savedCustom = (linkAndSave.structuredAttributeValues ?? [])
    .find((value) => value.attributeCode === customAttribute.code);
  assert.equal(savedCustom?.customText, customValue, 'An allow_custom attribute must persist its free-text value');
  assert.equal(savedCustom?.optionCode ?? null, null, 'A custom value must not also bind a predefined option');

  const updated = await checked(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    body: {
      globalCategoryId: leafId,
      structuredAttributeValues: structuredAttributeValues.map((value) => {
        if (value.attributeCode === variantAttribute.code) {
          return { ...value, optionCode: variantAttribute.options[1]?.code ?? variantAttribute.options[0].code };
        }
        return value;
      }),
    },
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

  // ---- 1b. other-products: ProductCustomSpecifications, ZERO legacy merchant categories -----------------
  const customSpecifications = [
    { title: 'جنس', value: 'سرامیک' },
    { title: 'ظرفیت', value: '۳۵۰ میلی‌لیتر' },
  ];
  const customProduct = await checked(baseUrl, `${API}/merchant/products`, {
    token,
    method: 'POST',
    body: {
      globalCategoryId: otherProductsLeafId,
      name: `V100 custom product ${suffix}`,
      nameEn: `V100 custom product ${suffix}`,
      description: `taxonomy e2e custom ${suffix}`,
      price: 300000,
      stock: 4,
      isActive: true,
      customSpecifications,
    },
  }, 201);
  assert.equal(customProduct.globalCategoryId, otherProductsLeafId, 'The custom-spec product must link to other-products');
  assert.equal(Object.hasOwn(customProduct, 'categoryId'), false, 'The custom-spec product must not expose a legacy tenant category field');
  assert.ok(
    Array.isArray(customProduct.customSpecifications)
      && customProduct.customSpecifications.length === 2
      && customProduct.customSpecifications[0].position === 0
      && customProduct.customSpecifications[1].position === 1,
    'ProductCustomSpecifications must come back with dense server-assigned positions',
  );

  // Editing other-products custom specs replaces the set atomically.
  const customEdited = await checked(baseUrl, `${API}/merchant/products/${customProduct.id}`, {
    token,
    method: 'PATCH',
    body: {
      globalCategoryId: otherProductsLeafId,
      customSpecifications: [
        { title: 'جنس', value: 'سرامیک' },
        { title: 'ظرفیت', value: '۵۰۰ میلی‌لیتر' },
      ],
    },
  }, 200);
  assert.equal(customEdited.customSpecifications?.[1]?.value, '۵۰۰ میلی‌لیتر', 'Custom specification edit must persist');
  assert.equal(Object.hasOwn(customEdited, 'categoryId'), false, 'The edited custom-spec product must not expose a legacy tenant category field');

  // ---- 1c. A1/A3/A4: populated-only merchant categories + legacy CRUD stays gone ------------------------
  const legacyCategories = await request(baseUrl, `${API}/merchant/categories`, { token });
  assert.equal(legacyCategories.status, 404, 'The legacy tenant-category CRUD route must stay 404');
  const usedCategories = await checked(baseUrl, `${API}/merchant/taxonomy/used-categories`, { token }, 200);
  assert.ok(Array.isArray(usedCategories.categories), 'used-categories must return a categories array');
  const usedStructured = usedCategories.categories.find((category) => category.globalCategoryId === leafId);
  assert.ok(usedStructured, 'used-categories must include the populated structured leaf');
  assert.equal(usedStructured.slug, leaf.slug, 'used-categories must expose the leaf slug');
  assert.equal(usedStructured.pathFa, leaf.pathFa, 'used-categories must expose the Persian path');
  assert.ok(usedStructured.totalProductCount >= 1, 'used-categories must report the populated product count');
  assert.equal(
    Number(usedStructured.totalProductCount),
    Number(usedStructured.activeProductCount) + Number(usedStructured.inactiveProductCount),
    'used-categories total must equal active + inactive',
  );
  assert.deepEqual(
    Object.keys(usedStructured).sort(),
    [
      'activeProductCount',
      'globalCategoryId',
      'inactiveProductCount',
      'pathFa',
      'rootTitleFa',
      'slug',
      'titleFa',
      'totalProductCount',
    ],
    'used-categories rows must expose exactly the eight contract fields',
  );
  const usedOther = usedCategories.categories.find((category) => category.globalCategoryId === otherProductsLeafId);
  assert.ok(usedOther, 'used-categories must include the populated other-products leaf');
  const usedIds = new Set(usedCategories.categories.map((category) => category.globalCategoryId));
  const unpopulatedLeaf = leafSearch.find(
    (candidate) => candidate.id && candidate.id !== leafId && candidate.id !== otherProductsLeafId,
  );
  assert.ok(unpopulatedLeaf, 'Seed must contain an unpopulated leaf for the empty-category checks');
  assert.equal(usedIds.has(unpopulatedLeaf.id), false, 'used-categories must omit leaves without products');
  const emptyDiscount = await request(baseUrl, `${API}/merchant/products/discount`, {
    token,
    method: 'POST',
    // Contract §4.3: exactly one target — sending productIds alongside globalCategoryId is a
    // 400 discount_target_required, so the empty-category probe addresses the leaf alone.
    body: { mode: 'percent', value: 10, globalCategoryId: unpopulatedLeaf.id },
  });
  assert.equal(emptyDiscount.status, 422, 'Discounting an empty global category must be rejected');
  assert.equal(emptyDiscount.body?.code, 'discount_category_empty', 'The rejection must carry discount_category_empty');
  assert.equal(emptyDiscount.body?.field, 'globalCategoryId', 'The 422 must point at globalCategoryId');

  // ---- 2. Storefront category-groups chips + ?globalCategoryId=... filter + PDP ------------------------
  const storefrontRoot = `${API}/storefront/${slug}`;
  const categoryGroups = await checked(baseUrl, `${storefrontRoot}/category-groups`, {}, 200);
  const chips = (categoryGroups.groups ?? []).flatMap((group) => group.categories ?? []);
  const structuredChip = chips.find((chip) => chip.id === leafId);
  assert.ok(structuredChip, 'Storefront category-groups must expose a chip for the structured leaf');
  assert.ok(structuredChip.activeProductCount >= 1, 'The structured chip must report its active product count');
  const customChip = chips.find((chip) => chip.id === otherProductsLeafId);
  assert.ok(customChip, 'Storefront category-groups must expose a chip for the other-products leaf');
  assert.ok(typeof structuredChip.rootTitleFa === 'string' && structuredChip.rootTitleFa.length > 0,
    'Every chip must carry its depth-1 root header for the chip panel');

  const filtered = await checked(baseUrl, `${storefrontRoot}/products?globalCategoryId=${leafId}`, { token }, 200);
  assert.ok(
    Array.isArray(filtered.items) && filtered.items.some((item) => item.id === product.id),
    'Storefront products filtered by ?globalCategoryId= must return the structured product',
  );
  const customFiltered = await checked(baseUrl, `${storefrontRoot}/products?globalCategoryId=${otherProductsLeafId}`, { token }, 200);
  assert.ok(
    Array.isArray(customFiltered.items) && customFiltered.items.some((item) => item.id === customProduct.id),
    'Storefront products filtered by ?globalCategoryId= must return the other-products product',
  );
  assert.ok(
    !customFiltered.items.some((item) => item.id === product.id),
    'The other-products filter must not return a structured-leaf product',
  );

  const storefrontPath = `${storefrontRoot}/products/${product.id}`;
  const storefrontProduct = await checked(baseUrl, storefrontPath, { token }, 200);
  assertNoPrivateKeys(storefrontProduct);
  assert.equal(storefrontProduct.globalCategoryId, leafId, 'Storefront PDP must expose the global leaf id');
  assert.equal(Object.hasOwn(storefrontProduct, 'categoryId'), false, 'Storefront PDP must not expose a legacy tenant category field');
  assert.ok(
    (storefrontProduct.categoryPath ?? []).length === 0,
    'Storefront PDP must expose zero legacy category-path rows',
  );
  assert.ok(
    (storefrontProduct.specifications ?? []).length === 0,
    'Storefront PDP must expose zero legacy specification rows',
  );
  const groups = storefrontProduct.globalSpecificationGroups ?? [];
  const groupFa = groups.find((group) => typeof group.groupFa === 'string' && group.groupFa.length > 0)?.groupFa;
  assert.ok(groupFa, 'Storefront PDP must expose a Persian specification group');
  const renderedItems = groups.flatMap((group) => group.items ?? []);
  assert.ok(renderedItems.length > 0, 'Storefront PDP must expose specification items');
  assert.ok(renderedItems.some((item) => item.optionLabelFa || item.displayValue), 'PDP must render a Persian option label or display value');
  assert.ok(renderedItems.some((item) => item.unitSymbol), 'PDP must expose a unit symbol for a unit-bearing spec');
  assert.ok(
    renderedItems.some((item) => item.attributeCode === customAttribute.code && item.displayValue === customValue),
    'PDP must render the allow_custom attribute value as a display value',
  );

  const customPDP = await checked(baseUrl, `${storefrontRoot}/products/${customProduct.id}`, { token }, 200);
  assertNoPrivateKeys(customPDP);
  assert.equal(Object.hasOwn(customPDP, 'categoryId'), false, 'The custom-spec PDP must not expose a legacy tenant category field');
  assert.ok((customPDP.categoryPath ?? []).length === 0, 'The custom-spec PDP must expose zero legacy category-path rows');
  assert.ok((customPDP.specifications ?? []).length === 0, 'The custom-spec PDP must expose zero legacy specification rows');
  assert.ok(
    (customPDP.customSpecifications ?? []).length === 2
      && customPDP.customSpecifications[0].title === 'جنس'
      && customPDP.customSpecifications[1].value === '۵۰۰ میلی‌لیتر',
    'The other-products PDP must render its customSpecifications rows in order',
  );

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
    assert.ok(visibleDom.includes(customValue), 'Visible PDP text must include the allow_custom attribute value');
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

    // The other-products PDP must render its custom specification rows.
    await page.goto(`${baseUrl}/s/${slug}/products/${customProduct.id}`, { waitUntil: 'networkidle' });
    await page.getByText(customProduct.name).waitFor({ timeout: 15000 });
    const customVisible = await page.getByTestId('pdp-custom-specifications').innerText();
    assert.ok(customVisible.includes('جنس'), 'Custom-spec PDP section must render the custom title');
    assert.ok(customVisible.includes('۵۰۰ میلی‌لیتر'), 'Custom-spec PDP section must render the edited custom value');
    assert.equal(
      await page.getByTestId('pdp-global-specifications').count(),
      0,
      'The other-products PDP must render no global structured specification block',
    );

    // A5 — the Persian category path must stay root→leaf under an English LTR UI too.
    const breadcrumbNav = page.locator('nav[dir="rtl"]');
    assert.equal(await breadcrumbNav.count(), 1, 'The storefront breadcrumb must isolate the Persian path with dir="rtl"');

    // A3 — /merchant/products exposes a READ-ONLY populated Categories tab that filters the Products tab.
    await page.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: /محصولات و دسته‌بندی‌ها|Products & categor/i }).waitFor({ timeout: 15000 });
    await page.getByRole('tab', { name: /دسته‌بندی‌ها|Categories/ }).click();
    const categoriesRegion = page.getByRole('region', { name: /دسته‌بندی‌های فروشگاه|Shop categories/ });
    await categoriesRegion.waitFor({ timeout: 15000 });
    assert.ok(
      (await categoriesRegion.innerText()).includes(leaf.pathFa),
      'The Categories tab must list the populated global leaf path',
    );
    const categoryButtons = categoriesRegion.getByRole('button');
    assert.equal(
      await categoryButtons.count(),
      usedCategories.categories.length,
      'The Categories tab must render exactly one read-only row per populated category',
    );
    const filteredResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/v1/merchant/products?')
        && response.url().includes(`globalCategoryId=${leafId}`),
      { timeout: 15000 },
    );
    await categoryButtons.filter({ hasText: leaf.pathFa }).first().click();
    await filteredResponse;
    await page.getByRole('tab', { name: /محصولات|Products/, selected: true }).waitFor({ timeout: 15000 });

    // A4 — /merchant/discounts offers only populated categories and defaults to a clean empty state otherwise.
    await page.goto(`${baseUrl}/merchant/discounts`, { waitUntil: 'networkidle' });
    const discountCategory = page.locator('#discount-category');
    await discountCategory.waitFor({ timeout: 15000 });
    const optionTexts = await discountCategory.locator('option').allTextContents();
    assert.ok(
      optionTexts.some((text) => text.includes(leaf.titleFa)),
      'The discount category selector must list the populated global leaf',
    );
    assert.equal(
      await discountCategory.locator('option').count(),
      usedCategories.categories.length + 1,
      'The discount category selector must list populated categories plus the placeholder only',
    );

    assert.deepEqual(listeners?.pageErrors ?? [], [], 'Uncaught page errors were recorded');
    assert.deepEqual(listeners?.sameOriginConsoleErrors ?? [], [], 'Console errors were recorded');
  } finally {
    await context.close();
  }

  // A product is always linked to a taxonomy leaf now: PATCH null is rejected, not a silent unlink.
  const clearRejected = await request(baseUrl, `${API}/merchant/products/${product.id}`, {
    token,
    method: 'PATCH',
    body: { globalCategoryId: null },
  });
  assert.equal(clearRejected.status, 422, 'An explicit null globalCategoryId must be rejected');
  // Contract §9.8 A7 reconciliation: the canonical code for omitted/null/Guid.Empty is
  // global_category_required; invalid_global_category_id is reserved for a malformed UUID string.
  assert.equal(clearRejected.body?.code, 'global_category_required', 'The rejection must carry global_category_required');

  // Relinking to a leaf that does not allow custom attributes drops the custom-spec rows (§3.6).
  const relinked = await checked(baseUrl, `${API}/merchant/products/${customProduct.id}`, {
    token,
    method: 'PATCH',
    body: { globalCategoryId: leafId },
  }, 200);
  assert.equal(relinked.globalCategoryId, leafId, 'Relinking must move the product to the structured leaf');
  assert.equal(
    (relinked.customSpecifications ?? []).length,
    0,
    'Relinking to a leaf without allow_custom_attributes must clear the custom specification rows',
  );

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
