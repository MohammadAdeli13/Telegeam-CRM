// Full-stack E2E — coupon validation through the real stack (v0.4.0 QA sweep, lane E2E).
//
// What this proves (docs/requests/2026-12-14-v0.4.0-qa-sweep.md §1):
//   * a coupon whose window is expressed as a *Jalali* period (today → +30d in Asia/Tehran) is stored as
//     the exact instants the merchant meant: the API round-trips them byte-for-byte, and rendering them
//     back in the Persian calendar lands in this century (the wave's bug was «۱۱ دی -۶۲۱، ۰۳:۲۵» — a
//     621-year epoch drift, which this assertion catches by construction);
//   * that coupon is accepted by `POST /storefront/{slug}/coupons/validate` and its discount is the
//     documented percentage of the subtotal;
//   * the wire format is ISO-8601: sending a Jalali string as `startsAt` is refused (400), never silently
//     stored as a wrong instant;
//   * a code with an inner space is a 422 `coupon_code_whitespace` on create, on update and on validate —
//     the actionable code the Mini App keys its Persian copy off, not a generic validation_failed;
//   * an expired and a not-yet-started window are refused with `coupon_expired` / `coupon_not_started`.
//
// Pure HTTP against the compose stack: no browser, no Bot API, no new dependency. Every fixture is created
// under a fresh tenant so the assertions never depend on another spec's data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveOtherProductsLeafId } from './taxonomy-leaf.mjs';

const API = '/api/v1';
const PERSIAN = new Intl.DateTimeFormat('en-u-ca-persian', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});
const TEHRAN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function step(index, message) {
  console.log(`[E2E] v040-coupons ${index} — ${message}`);
}

/** «۱۴۰۵/۹/۲۳» — the merchant-facing rendering of an instant, as the panel prints it. */
function jalaliOf(iso) {
  const parts = Object.fromEntries(
    PERSIAN.formatToParts(new Date(iso)).map((part) => [part.type, part.value]),
  );
  return `${parts.year}/${parts.month}/${parts.day}`;
}

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `coupons-${crypto.randomUUID()}`],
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

/**
 * One HTTP round-trip, with the burst retry the nginx `api_limit` zone needs: a 502/503/504 here means
 * "come back in a moment", never "the feature is broken".
 */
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
    `${options?.method ?? 'GET'} ${pathname}: expected ${expectedStatus}, got ${result.status} ${JSON.stringify(result.body)?.slice(0, 400)}`,
  );
  return result.body;
}

export async function runCouponJalali({ baseUrl, botToken }) {
  assert.ok(botToken, 'the coupon spec needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v040c-${suffix}`;
  const merchantTelegramId = 940000000 + crypto.randomInt(9_000_000);
  const buyerTelegramId = merchantTelegramId + 10_000_000;

  // -------------------------------------------------------------------------------------------
  // Fixtures: a shop with one 700,000 IRT product (the cart will take two).
  // -------------------------------------------------------------------------------------------
  let token = await checked(
    baseUrl,
    `${API}/auth/telegram`,
    {
      method: 'POST',
      body: {
        initData: signedInitData(
          { id: merchantTelegramId, first_name: 'Coupon', last_name: 'Merchant', language_code: 'fa' },
          botToken,
        ),
      },
    },
    200,
  ).then((body) => body.accessToken);

  const shop = await checked(
    baseUrl,
    `${API}/merchants`,
    { token, method: 'POST', body: { name: `V040 Coupon ${suffix}`, slug, defaultLanguage: 'fa', currency: 'IRT' } },
    201,
  );
  token = await checked(baseUrl, `${API}/auth/switch-tenant`, { token, method: 'POST', body: { tenantId: shop.id } }, 200).then(
    (body) => body.accessToken,
  );
  // v0.11.0 PR-3: products require globalCategoryId (422 global_category_required).
  const otherLeafId = await resolveOtherProductsLeafId(baseUrl, token);
  const product = await checked(
    baseUrl,
    `${API}/merchant/products/`,
    {
      token,
      method: 'POST',
      body: {
        globalCategoryId: otherLeafId,
        name: `محصول کوپن ${suffix}`,
        nameEn: `Coupon product ${suffix}`,
        description: 'برای آزمون کوپن',
        price: 700_000,
        stock: 10,
        isActive: true,
      },
    },
    201,
  );
  const buyerToken = await checked(
    baseUrl,
    `${API}/auth/telegram`,
    {
      method: 'POST',
      body: {
        initData: signedInitData(
          { id: buyerTelegramId, first_name: 'Coupon', last_name: 'Buyer', language_code: 'fa' },
          botToken,
        ),
      },
    },
    200,
  ).then((body) => body.accessToken);

  const cart = { items: [{ productId: product.id, quantity: 2 }] };
  const validatePath = `${API}/storefront/${slug}/coupons/validate`;
  const createPath = `${API}/merchant/coupons/`;

  // -------------------------------------------------------------------------------------------
  // 1. A Jalali-shaped window: today (Tehran) until today + 30 days, sent as the ISO instants those
  //    Jalali dates denote. Iran dropped DST in 2022, so +03:30 is the fixed Tehran offset.
  // -------------------------------------------------------------------------------------------
  step(1, 'a coupon whose window is "today .. +30d" in the Persian calendar is stored as exactly those instants and validated today');
  const todayTehran = TEHRAN_DAY.format(new Date());
  // The Tehran midnight the merchant meant. `startsAt` is that exact instant in UTC — the same value the
  // Jalali sheet's `+03:30` form denotes; BUG-1 below proves the offset-carrying form is accepted too.
  const startsAtTehran = `${todayTehran}T00:00:00+03:30`;
  const startsAt = new Date(Date.parse(startsAtTehran)).toISOString();
  const expiresAt = new Date(Date.parse(startsAt) + 30 * 86_400_000).toISOString();
  const jalaliStart = jalaliOf(startsAtTehran);
  const jalaliEnd = jalaliOf(expiresAt);
  const jalaliYear = Number(jalaliStart.split('/')[0]);
  assert.ok(
    jalaliYear >= 1400 && jalaliYear <= 1450,
    `the start of the window must render in this century of the Persian calendar, got ${jalaliStart} — a 621-year epoch drift is the bug this guards`,
  );

  const code = `J${suffix.toUpperCase()}`;
  const coupon = await checked(
    baseUrl,
    createPath,
    {
      token,
      method: 'POST',
      body: { code, type: 'percent', value: 25, minOrderAmount: 0, usageLimit: 100, startsAt, expiresAt, isActive: true },
    },
    201,
  );
  assert.equal(coupon.code, code);
  assert.equal(coupon.type, 'percent', 'the coupon type must come back in its wire form (lowercase), matching the value the client sent');
  assert.equal(coupon.value, 25);
  assert.equal(
    Date.parse(coupon.startsAt),
    Date.parse(startsAt),
    `the stored start must be the exact instant sent (${startsAt}), got ${coupon.startsAt}`,
  );
  assert.equal(
    Date.parse(coupon.expiresAt),
    Date.parse(expiresAt),
    `the stored end must be the exact instant sent (${expiresAt}), got ${coupon.expiresAt}`,
  );
  assert.equal(jalaliOf(coupon.startsAt), jalaliStart, 'the merchant must read back the same Persian-calendar day it was entered as');
  assert.equal(jalaliOf(coupon.expiresAt), jalaliEnd, 'the merchant must read back the same Persian-calendar end day it was entered as');
  assert.notEqual(
    jalaliOf(coupon.startsAt),
    coupon.startsAt.slice(0, 10).replaceAll('-', '/'),
    'the stored instant must render differently in the Persian calendar than in the Gregorian one — otherwise the date is being echoed, not converted',
  );

  // -------------------------------------------------------------------------------------------
  // BUG-1 / BE-3 regression: the wire contract is `DateTimeOffset?`, so a client is entitled to send the
  // offset it actually means — the Jalali sheet sends `+03:30`. This used to be a Npgsql 500:
  //   System.ArgumentException: Cannot write DateTimeOffset with Offset=03:30:00 to PostgreSQL type
  //   'timestamp with time zone', only offset 0 (UTC) is supported.   at CouponService.CreateAsync
  // The boundary fix (`CouponWindow.ToUtc`) must accept it and persist the SAME instants at offset 0.
  // -------------------------------------------------------------------------------------------
  const expiresAtTehran = `${TEHRAN_DAY.format(new Date(Date.parse(expiresAt)))}T00:00:00+03:30`;
  const offsetCode = `O${suffix.toUpperCase()}`;
  const offsetProbe = await request(baseUrl, createPath, {
    token,
    method: 'POST',
    body: {
      code: offsetCode,
      type: 'percent',
      value: 5,
      startsAt: startsAtTehran,
      expiresAt: expiresAtTehran,
      isActive: true,
    },
  });
  assert.equal(
    offsetProbe.status,
    201,
    `an offset-carrying Jalali window (+03:30) must be accepted — BE-3 regression, got ${offsetProbe.status} ${JSON.stringify(offsetProbe.body)?.slice(0, 300)}`,
  );
  assert.equal(offsetProbe.body?.code, offsetCode);
  assert.equal(
    Date.parse(offsetProbe.body?.startsAt),
    Date.parse(startsAt),
    `the +03:30 start must be stored as the same instant as ${startsAt}, got ${offsetProbe.body?.startsAt}`,
  );
  assert.equal(
    Date.parse(offsetProbe.body?.expiresAt),
    Date.parse(expiresAtTehran),
    `the +03:30 end must be stored as the same instant as ${expiresAtTehran}, got ${offsetProbe.body?.expiresAt}`,
  );
  assert.ok(
    offsetProbe.body.startsAt.endsWith('+00:00') || offsetProbe.body.startsAt.endsWith('Z'),
    `the API must answer with the instant at UTC, never echo the client offset, got ${offsetProbe.body.startsAt}`,
  );
  // ...and it must be usable today, which is the whole point of the Jalali window.
  const offsetValidated = await checked(baseUrl, validatePath, { token: buyerToken, method: 'POST', body: { code: offsetCode, ...cart } }, 200);
  assert.equal(offsetValidated.code, offsetCode);
  console.log(
    `[E2E] v040-coupons BUG-1 PASS (BE-3 fixed): +03:30 Jalali window → 201, stored ${offsetProbe.body.startsAt} .. ${offsetProbe.body.expiresAt} (offset 0), validated today.`,
  );

  // -------------------------------------------------------------------------------------------
  // 2. The window is live, so the buyer's cart is priced with the discount the merchant typed.
  // -------------------------------------------------------------------------------------------
  const preview = await checked(baseUrl, validatePath, { token: buyerToken, method: 'POST', body: { code, ...cart } }, 200);
  assert.equal(preview.code, code);
  assert.equal(preview.subtotalAmount, 1_400_000, 'two units of a 700,000 IRT product must subtotal 1,400,000');
  assert.equal(preview.discountAmount, 350_000, 'a 25% coupon must take exactly 350,000 off the subtotal');
  assert.equal(preview.totalAmount, 1_050_000, 'the total must be the subtotal minus the discount');
  assert.equal(preview.currency, 'IRT');
  console.log(`[E2E] v040-coupons 1-2 PASS: ${jalaliStart} → ${jalaliEnd} stored exactly, discount 1,400,000 → 350,000.`);

  // -------------------------------------------------------------------------------------------
  // 3. The wire format is ISO-8601. A Jalali string must be refused outright, never stored as a
  //    plausible-looking instant (that silent coercion is how a 621-year drift ships).
  // -------------------------------------------------------------------------------------------
  step(2, 'a Jalali date sent as startsAt is a 400, not a silently mangled window');
  const jalaliWire = await request(baseUrl, createPath, {
    token,
    method: 'POST',
    body: { code: `K${suffix.toUpperCase()}`, type: 'percent', value: 10, startsAt: jalaliStart, isActive: true },
  });
  assert.equal(
    jalaliWire.status,
    400,
    `a Jalali-formatted startsAt must be refused, got ${jalaliWire.status} ${JSON.stringify(jalaliWire.body)?.slice(0, 300)}`,
  );
  console.log('[E2E] v040-coupons 3 PASS: Jalali text on the wire is rejected (400).');

  // -------------------------------------------------------------------------------------------
  // 4. Whitespace in the code: 422 `coupon_code_whitespace` on create, on update and on validate.
  //    The domain code must win over generic field failures (it is the only actionable message).
  // -------------------------------------------------------------------------------------------
  step(3, 'a code with an inner space is a 422 coupon_code_whitespace on create, update and validate');
  const spacedCode = 'T 66 T';
  const spacedCreate = await request(baseUrl, createPath, {
    token,
    method: 'POST',
    body: { code: spacedCode, type: 'percent', value: 10, isActive: true },
  });
  assert.equal(spacedCreate.status, 422, `a spaced code must be 422, got ${spacedCreate.status}`);
  assert.equal(spacedCreate.body?.code, 'coupon_code_whitespace', `the response must carry the actionable code, got ${JSON.stringify(spacedCreate.body)?.slice(0, 300)}`);
  console.log(`[E2E] v040-coupons wire body for the whitespace refusal: ${JSON.stringify(spacedCreate.body)}`);

  const spacedUpdate = await request(baseUrl, `${API}/merchant/coupons/${coupon.id}`, {
    token,
    method: 'PATCH',
    body: { code: `  ${code}  ` },
  });
  assert.equal(spacedUpdate.status, 422, `a padded code on update must be 422, got ${spacedUpdate.status}`);
  assert.equal(spacedUpdate.body?.code, 'coupon_code_whitespace', `update must carry the same code, got ${JSON.stringify(spacedUpdate.body)?.slice(0, 300)}`);

  const spacedValidate = await request(baseUrl, validatePath, { token: buyerToken, method: 'POST', body: { code: spacedCode, ...cart } });
  assert.equal(spacedValidate.status, 422, `validating a spaced code must be 422, got ${spacedValidate.status}`);
  assert.equal(
    spacedValidate.body?.code,
    'coupon_code_whitespace',
    `validation must fail on whitespace (not coupon_not_found), got ${JSON.stringify(spacedValidate.body)?.slice(0, 300)}`,
  );

  // The failed update must not have touched the stored code.
  const afterFailedUpdate = await checked(baseUrl, `${API}/merchant/coupons/${coupon.id}`, { token }, 200);
  assert.equal(afterFailedUpdate.code, code, 'a refused update must not rename the coupon');
  console.log('[E2E] v040-coupons 4 PASS: inner/leading/trailing whitespace → 422 coupon_code_whitespace on all three paths, stored code untouched.');

  // -------------------------------------------------------------------------------------------
  // 5. The window is enforced against those same instants: expired and not-yet-started are refused.
  // -------------------------------------------------------------------------------------------
  step(4, 'an expired window is refused with coupon_expired and a future window with coupon_not_started');
  const expiredCode = `E${suffix.toUpperCase()}`;
  await checked(
    baseUrl,
    createPath,
    {
      token,
      method: 'POST',
      body: {
        code: expiredCode,
        type: 'percent',
        value: 10,
        startsAt: new Date(Date.parse(startsAt) - 10 * 86_400_000).toISOString(),
        expiresAt: new Date(Date.parse(startsAt) - 86_400_000).toISOString(),
        isActive: true,
      },
    },
    201,
  );
  const expired = await request(baseUrl, validatePath, { token: buyerToken, method: 'POST', body: { code: expiredCode, ...cart } });
  assert.equal(expired.status, 422, `an expired coupon must be 422, got ${expired.status}`);
  assert.equal(expired.body?.code, 'coupon_expired', `an expired coupon must be coupon_expired, got ${JSON.stringify(expired.body)?.slice(0, 300)}`);

  const futureCode = `F${suffix.toUpperCase()}`;
  await checked(
    baseUrl,
    createPath,
    { token, method: 'POST', body: { code: futureCode, type: 'percent', value: 10, startsAt: expiresAt, isActive: true } },
    201,
  );
  const future = await request(baseUrl, validatePath, { token: buyerToken, method: 'POST', body: { code: futureCode, ...cart } });
  assert.equal(future.status, 422, `a not-yet-started coupon must be 422, got ${future.status}`);
  assert.equal(
    future.body?.code,
    'coupon_not_started',
    `a not-yet-started coupon must be coupon_not_started, got ${JSON.stringify(future.body)?.slice(0, 300)}`,
  );
  console.log('[E2E] v040-coupons 5 PASS: the same instants drive coupon_expired and coupon_not_started.');
  console.log('[E2E] v040-coupons ALL FIVE CHECKS PASSED');
}
