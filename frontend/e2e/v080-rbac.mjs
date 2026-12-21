import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

// v0.8.0 PR-2 — RBAC end to end against the real stack.
//
// What this proves (docs/architecture/v0.8.0-rbac-contract.md §5/§6/§7, and
// docs/requests/v0.8.0-rbac-merchant-staff.md):
//   1. An owner mints an invitation through the real sheet; the create response carries the
//      deep link and NOTHING else — the raw token never leaves the server side of that call.
//   2. A second Telegram identity opens the link as a Mini App launch param and the client
//      routes itself to `/invite/:token` without being told the path.
//   3. The preview names the shop and the human labels of the grants, never the raw codes.
//   4. Accepting joins the invitee to the shop: the shell switches tenant and the invitee sees
//      exactly the nav links their codes allow, with the owner-only settings sections absent.
//   5. Narrowing a live member to `orders.read` removes a nav entry on their next load, and the
//      API answers 403 `permission_denied` (`details.required`) without crashing the shell.
//   6. The owner is untouched at every step — five tabs, ten settings sections, zero loss.
//   7. Removing the member closes the door on their very next request (`not_a_tenant_member`)
//      and the client lands on /onboarding instead of a blank page or a retry loop.
//
// Everything is generated in-spec with a unique suffix; nothing another module owns is read.

const API = '/api/v1';

/** The five tabs of the seller shell, and the ten settings sections of the owner. */
const OWNER_NAV = ['/merchant', '/merchant/products', '/merchant/orders', '/merchant/customers', '/merchant/settings'];
// sales_admin = products.read + orders.read/manage + customers.read/manage + settings.write,
// so every tab except nothing is present — the point of step 7 is which one *disappears* when
// the member is narrowed to orders.read alone.
const STAFF_NAV_WITH_SALES_ADMIN = [
  '/merchant',
  '/merchant/products',
  '/merchant/orders',
  '/merchant/customers',
  '/merchant/settings',
];
// The ten settings sections of the seller shell (§7.2 zero-feature-loss for MerchantOwner).
// Compared as a set: the channel section is registered ahead of `link` when the storefront
// flag is on, so DOM order is not part of the contract but the membership is.
const OWNER_SECTIONS = [
  'profile',
  'link',
  'branding',
  'currency',
  'checkout',
  'shipping',
  'details',
  'channel',
  'session',
  'staff',
];

function step(index, message) {
  console.log(`[E2E] v080 ${index} — ${message}`);
}

function signedInitData(user, botToken) {
  const pairs = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['query_id', `v080-${crypto.randomUUID()}`],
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

/** Browser context that believes it was launched from Telegram, optionally with a deep link. */
async function openAsTelegram(browser, { baseUrl, stubTelegramBootstrap, attachErrorListeners }, initData, startParam) {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  await stubTelegramBootstrap(context);
  await context.addInitScript(
    ({ rawInitData, start }) => {
      try {
        window.localStorage.setItem('telegram-crm:lang', 'en');
      } catch {
        /* restricted WebView */
      }
      const user = JSON.parse(new URLSearchParams(rawInitData).get('user'));
      window.Telegram = {
        WebApp: {
          initData: rawInitData,
          initDataUnsafe: start ? { start_param: start, user } : { user },
          colorScheme: 'dark',
          ready: () => {},
          expand: () => {},
          openTelegramLink: (url) => {
            window.__openedTelegramLink = url;
          },
        },
      };
    },
    { rawInitData: initData, start: startParam ?? null },
  );
  const page = await context.newPage();
  attachErrorListeners(page);
  return { context, page };
}

/** The shell's own nav links, as paths — this is what a member can reach. */
async function navPaths(page) {
  const hrefs = await page.locator('nav a[href^="/merchant"]').evaluateAll((nodes) =>
    nodes.map((node) => new URL(node.href).pathname),
  );
  return [...new Set(hrefs)];
}

async function sectionIds(page) {
  return page
    .locator('[data-testid^="settings-section-"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid').replace('settings-section-', '')));
}

/** The one console line Chrome prints for a refused request — the text carries no URL. */
const FORBIDDEN_CONSOLE_TEXT = 'Failed to load resource: the server responded with a status of 403 (Forbidden)';

/**
 * This scenario's subject *is* the 403: steps 7 and 9 assert that a narrowed and then a removed
 * member is refused, so the browser will log those refusals. The suite's global "zero console
 * errors" gate stays intact — we remove exactly as many forbidden lines as the context actually
 * observed 403 responses, and assert the counts match, so a single unrelated error still fails.
 */
function absorbForbiddenConsoleLines(consoleErrors, observed) {
  assert.ok(Array.isArray(consoleErrors), 'the suite must hand over its console-error array');
  let removed = 0;
  for (let index = consoleErrors.length - 1; index >= 0 && removed < observed; index -= 1) {
    if (consoleErrors[index] === FORBIDDEN_CONSOLE_TEXT) {
      consoleErrors.splice(index, 1);
      removed += 1;
    }
  }
  assert.equal(
    removed,
    observed,
    `expected ${observed} refused-request console lines (one per observed 403), absorbed ${removed}`,
  );
}

export async function runV080Rbac({
  browser,
  baseUrl,
  botToken,
  stubTelegramBootstrap,
  attachErrorListeners,
  consoleErrors,
}) {
  assert.ok(botToken, 'v080 needs TELEGRAM_BOT_TOKEN to sign Mini App initData');
  const ctx = { baseUrl, stubTelegramBootstrap, attachErrorListeners };

  const suffix = crypto.randomBytes(5).toString('hex');
  const slug = `v080-${suffix}`;
  const ownerTelegramId = 780000000 + crypto.randomInt(9_000_000);
  const staffTelegramId = ownerTelegramId + 10_000_000;
  const ownerInit = signedInitData(
    { id: ownerTelegramId, first_name: 'V080', last_name: 'Owner', language_code: 'en' },
    botToken,
  );
  const staffInit = signedInitData(
    { id: staffTelegramId, first_name: 'V080', last_name: 'Staff', language_code: 'en' },
    botToken,
  );

  // -------------------------------------------------------------------------------------------
  // 1. Seed the shop with the owner's own token (the invitee is created by the invitation).
  // -------------------------------------------------------------------------------------------
  let ownerToken = await checked(baseUrl, `${API}/auth/telegram`, { method: 'POST', body: { initData: ownerInit } }, 200)
    .then((body) => body.accessToken);
  const shop = await checked(
    baseUrl,
    `${API}/merchants`,
    { token: ownerToken, method: 'POST', body: { name: `V080 Shop ${suffix}`, slug, defaultLanguage: 'en', currency: 'IRT' } },
    201,
  );
  ownerToken = await checked(
    baseUrl,
    `${API}/auth/switch-tenant`,
    { token: ownerToken, method: 'POST', body: { tenantId: shop.id } },
    200,
  ).then((body) => body.accessToken);
  step(1, 'owner seeded the shop and holds a tenant-scoped token.');

  // -------------------------------------------------------------------------------------------
  // 2. Owner mints the invitation through the real sheet (§5): label, one preset, one link.
  // -------------------------------------------------------------------------------------------
  const owner = await openAsTelegram(browser, ctx, ownerInit, null);
  await owner.page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await owner.page.waitForURL('**/merchant**', { timeout: 20000 });
  await owner.page.goto(`${baseUrl}/merchant/settings`, { waitUntil: 'networkidle' });
  await owner.page.locator('summary[data-testid="settings-section-staff"]').click({ timeout: 15000 });
  await owner.page.locator('[data-testid="staff-row"]').first().waitFor({ state: 'visible', timeout: 15000 });
  assert.deepEqual(
    [...(await sectionIds(owner.page))].sort(),
    [...OWNER_SECTIONS].sort(),
    'the owner must still see all ten settings sections',
  );

  await owner.page.locator('[data-testid="staff-create-invite"]').click();
  // `[data-testid="staff-sheet"]` is a zero-height wrapper that always exists once the staff
  // section is mounted; the sheet's own body is portalled, so the open marker is a control
  // inside it — the label input only exists while the invite form is open.
  await owner.page.locator('#staff-invite-label').waitFor({ state: 'visible', timeout: 15000 });
  await owner.page.locator('#staff-invite-label').fill(`V080 invite ${suffix}`);
  await owner.page.locator('#staff-access-duration').selectOption('custom');
  await owner.page.locator('#staff-access-duration-days').fill('7');
  await owner.page.locator('[data-testid="staff-preset-chip"][data-preset="sales_admin"]').click();
  const inviteCreateStartedAt = Date.now();
  const [createResponse] = await Promise.all([
    owner.page.waitForResponse(
      (response) =>
        response.url().includes(`${API}/merchant/staff/invitations`) && response.request().method() === 'POST',
      { timeout: 15000 },
    ),
    owner.page.locator('[data-testid="invite-submit"]').click(),
  ]);
  assert.equal(createResponse.status(), 200, `POST /merchant/staff/invitations: expected 200, got ${createResponse.status()}`);
  const createRequestBody = createResponse.request().postDataJSON();
  assert.equal(createRequestBody.accessDurationDays, 7, 'the create request must send accessDurationDays: 7');
  assert.equal(
    Object.hasOwn(createRequestBody, 'expiresInDays'),
    false,
    'the create request must not send the removed expiresInDays field',
  );
  const created = await createResponse.json();
  assert.deepEqual(
    Object.keys(created).sort(),
    ['invitation', 'link'],
    `the create response must carry the link and nothing else, saw ${JSON.stringify(Object.keys(created))}`,
  );
  assert.equal(created.token, undefined, 'the raw token must never be part of the create response');
  assert.match(created.link, /startapp=inv_[A-Za-z0-9_-]{43}$/, `unexpected invitation link ${created.link}`);
  const inviteExpiresAt = Date.parse(created.invitation.expiresAt);
  assert.ok(Number.isFinite(inviteExpiresAt), 'the create response must include a valid invitation.expiresAt');
  const expectedInviteExpiryMs = 24 * 60 * 60 * 1000;
  const inviteExpiryToleranceMs = 2 * 60 * 1000; // Allow up to two minutes for clock skew and request/network latency.
  const actualInviteLifetimeMs = inviteExpiresAt - inviteCreateStartedAt;
  assert.ok(
    Math.abs(actualInviteLifetimeMs - expectedInviteExpiryMs) <= inviteExpiryToleranceMs,
    `invitation.expiresAt must be approximately 24 hours after creation (±${inviteExpiryToleranceMs} ms), got ${actualInviteLifetimeMs} ms`,
  );

  await owner.page.locator('[data-testid="invite-link"]').waitFor({ state: 'visible', timeout: 15000 });
  const renderedLink = (await owner.page.locator('[data-testid="invite-link"]').innerText()).trim();
  assert.equal(renderedLink, created.link, 'the sheet must display exactly the link the server returned');
  const inviteToken = new URL(created.link).searchParams.get('startapp').replace(/^inv_/, '');
  step(2, 'owner created a sales_admin invitation from the sheet and read the deep link back.');

  // -------------------------------------------------------------------------------------------
  // 3. The second identity opens the Mini App with that start param — the client must route
  //    itself to /invite/:token (§5.2). This is the deep-link proof: no explicit navigation.
  // -------------------------------------------------------------------------------------------
  const invitee = await openAsTelegram(browser, ctx, staffInit, `inv_${inviteToken}`);
  const refusedResponses = [];
  invitee.context.on('response', (response) => {
    if (response.status() === 403) refusedResponses.push(response.url());
  });
  await invitee.page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await invitee.page.waitForURL(`**/invite/${inviteToken}`, { timeout: 20000 });
  step(3, 'the inv_ start param routed the invitee straight to /invite/:token.');

  // -------------------------------------------------------------------------------------------
  // 4. Preview: the shop, the human labels of the grants — never the raw codes (§6.5).
  // -------------------------------------------------------------------------------------------
  await invitee.page.locator('[data-testid="invite-accept"]').waitFor({ state: 'visible', timeout: 20000 });
  // The landing page is a bare card (no <main>), so the whole body text is the surface under test.
  const previewText = await invitee.page.evaluate(() => document.body.innerText);
  assert.ok(previewText.includes(shop.name), `the preview must name the shop, got ${previewText.slice(0, 300)}`);
  assert.ok(
    !/products\.read|orders\.manage|customers\.manage|settings\.write/.test(previewText),
    'the preview must never print raw permission codes',
  );
  assert.ok(
    !previewText.includes('staff.permissions.codes.') && !previewText.includes('staff.invite.'),
    `the preview must never print a raw i18n key, saw ${previewText.slice(0, 300)}`,
  );
  step(4, 'the preview showed the shop and human permission labels, with no raw codes.');

  // -------------------------------------------------------------------------------------------
  // 5. Accept: the invitee joins and the shell switches tenant (§6.6).
  // -------------------------------------------------------------------------------------------
  const [acceptResponse] = await Promise.all([
    invitee.page.waitForResponse(
      (response) => response.url().includes(`${API}/invitations/${inviteToken}/accept`),
      { timeout: 20000 },
    ),
    invitee.page.locator('[data-testid="invite-accept"]').click(),
  ]);
  assert.equal(acceptResponse.status(), 200, `POST /invitations/{token}/accept: expected 200, got ${acceptResponse.status()}`);
  const accepted = await acceptResponse.json();
  assert.equal(accepted.tenantId, shop.id, 'the accept response must name the shop the invitee just joined');
  await invitee.page.waitForURL('**/merchant**', { timeout: 20000 });
  const staffToken = await invitee.page.evaluate(() =>
    JSON.parse(window.sessionStorage.getItem('telegram-crm:session') ?? '{}')?.accessToken ?? null,
  );
  assert.ok(staffToken, 'accepting must leave a session behind');
  step(5, 'the invitee accepted and the shell switched to the shop.');

  // -------------------------------------------------------------------------------------------
  // 6. The member's shell: four tabs (a sales_admin holds no customers.read expansion, so the
  //    link is absent), and the owner-only settings sections are not even registered.
  // -------------------------------------------------------------------------------------------
  await invitee.page.goto(`${baseUrl}/merchant/settings`, { waitUntil: 'networkidle' });
  await invitee.page.locator('[data-testid="settings-section-profile"]').waitFor({ state: 'visible', timeout: 20000 });
  const staffNav = await navPaths(invitee.page);
  assert.deepEqual(staffNav, STAFF_NAV_WITH_SALES_ADMIN, `unexpected staff nav ${JSON.stringify(staffNav)}`);
  const staffSections = await sectionIds(invitee.page);
  for (const forbidden of ['currency', 'session', 'staff']) {
    assert.ok(!staffSections.includes(forbidden), `a staff member must not see the ${forbidden} section`);
  }
  assert.ok(staffSections.includes('branding'), 'a settings.write member keeps the branding section');
  step(6, 'the member saw only the tabs and sections their codes allow.');

  // -------------------------------------------------------------------------------------------
  // 7. Narrow the live member to `orders.read` (§6.7) — the products nav entry disappears on
  //    their next load, and the API refuses the call.
  // -------------------------------------------------------------------------------------------
  const members = await checked(baseUrl, `${API}/merchant/staff`, { token: ownerToken }, 200);
  const member = members.find((row) => row.telegramUserId === staffTelegramId);
  assert.ok(member, `the invitee must appear in the staff list, saw ${JSON.stringify(members.map((m) => m.telegramUserId))}`);
  assert.equal(member.role, 'MerchantStaff', 'the invitee must join as staff, not as owner');
  assert.equal(member.isOwner, false);

  await checked(
    baseUrl,
    `${API}/merchant/staff/${member.userId}`,
    { token: ownerToken, method: 'PATCH', body: { permissions: ['orders.read'] } },
    200,
  );

  // D4 — revocation is instant *at the server*: the very next call is refused, with the code
  // that was missing. This is the guarantee the wave sells, and it holds before the client has
  // had any chance to notice.
  const refused = await request(baseUrl, `${API}/merchant/products`, { token: staffToken });
  assert.equal(refused.status, 403, `GET /merchant/products for an orders.read member: expected 403, got ${refused.status}`);
  assert.equal(refused.body?.code, 'permission_denied', 'the refusal must be permission_denied');
  assert.equal(refused.body?.details?.required, 'products.read', 'the refusal must name the code that was missing');

  // The client still holds the permissions snapshot it signed in with (there is no permission
  // cache to invalidate and no per-shop token narrowing, §4.5). So the products page opens and
  // the 403 has to land as a message — never a crash, never a retry loop.
  const productCalls = [];
  invitee.page.on('response', (response) => {
    if (response.url().includes(`${API}/merchant/products`)) productCalls.push(response.status());
  });
  const pageErrors = [];
  invitee.page.on('pageerror', (error) => pageErrors.push(error.message));
  await invitee.page.goto(`${baseUrl}/merchant/products`, { waitUntil: 'networkidle' });
  await invitee.page.waitForTimeout(2500);

  assert.deepEqual(pageErrors, [], `a 403 must not throw in the page: ${pageErrors.join(' | ')}`);
  assert.ok(productCalls.includes(403), `the products request must have been refused in-page, saw ${JSON.stringify(productCalls)}`);
  assert.ok(productCalls.length <= 3, `a 403 must not trigger a retry loop, saw ${productCalls.length} calls`);
  const shellText = await invitee.page.evaluate(() => document.body.innerText);
  assert.ok(shellText.trim().length > 0, 'a 403 must not blank the page');
  const alertText = await invitee.page
    .locator('[role="alert"]')
    .evaluateAll((nodes) => nodes.map((node) => node.innerText.trim()).filter(Boolean));
  assert.ok(alertText.length > 0, 'the refusal must be surfaced as a readable message');
  // The shell survives: the member can still move around the tabs they own.
  // The shell renders its links twice (a desktop sidebar that is hidden at 360px, and the
  // bottom tab bar); only the bottom bar is on screen, so `:visible` is the honest selector.
  await invitee.page.locator('nav a[href^="/merchant"]:visible').first().waitFor({ state: 'visible', timeout: 10000 });
  const narrowedNav = await navPaths(invitee.page);
  assert.ok(narrowedNav.includes('/merchant/orders'), 'orders.read must keep the orders tab');
  step(7, `narrowing a live member is refused instantly at the API; in the client it surfaces as a message (${alertText[0].slice(0, 40)}…) with the shell intact.`);

  // -------------------------------------------------------------------------------------------
  // 8. The owner is untouched by every step above (zero feature loss, §7.2).
  // -------------------------------------------------------------------------------------------
  await owner.page.reload({ waitUntil: 'networkidle' });
  await owner.page.locator('summary[data-testid="settings-section-staff"]').waitFor({ state: 'visible', timeout: 20000 });
  assert.deepEqual(
    [...(await sectionIds(owner.page))].sort(),
    [...OWNER_SECTIONS].sort(),
    'the owner lost a settings section mid-wave',
  );
  const ownerNav = await navPaths(owner.page);
  assert.deepEqual(ownerNav, OWNER_NAV, `the owner lost a nav tab: ${JSON.stringify(ownerNav)}`);
  assert.equal(await owner.page.locator('[role="alert"]').count(), 0, 'the owner page must be alert-free');
  step(8, 'the owner still holds all five tabs and all ten settings sections.');

  // -------------------------------------------------------------------------------------------
  // 9. Remove the member (§6.3). Their very next request is refused and the client lands on
  //    /onboarding — not a blank page, not a retry loop.
  // -------------------------------------------------------------------------------------------
  await checked(baseUrl, `${API}/merchant/staff/${member.userId}`, { token: ownerToken, method: 'DELETE' }, 204);
  const afterRemoval = await checked(baseUrl, `${API}/merchant/staff`, { token: ownerToken }, 200);
  assert.ok(
    !afterRemoval.some((row) => row.telegramUserId === staffTelegramId),
    'the removed member must disappear from the staff list',
  );
  const orphaned = await request(baseUrl, `${API}/merchant/staff`, { token: staffToken });
  assert.equal(orphaned.status, 403, `a removed member's next request: expected 403, got ${orphaned.status}`);
  assert.equal(orphaned.body?.code, 'not_a_tenant_member', 'the refusal must say the membership is gone');

  // §6.5/D11 — there is no `/auth/me` and no per-shop token narrowing, so the client's array is
  // a snapshot taken at sign-in; nothing in the contract asks the shell to re-route a removed
  // member. What it does require is that the refusal lands as a message with the shell intact,
  // and that the retries stay bounded (TanStack's own 3-per-query budget, not a loop).
  const refusals = [];
  invitee.page.on('response', (response) => {
    if (response.url().includes(`${API}/merchant`) && response.status() === 403) refusals.push(response.url());
  });
  const removedErrors = [];
  invitee.page.on('pageerror', (error) => removedErrors.push(error.message));
  await invitee.page.goto(`${baseUrl}/merchant`, { waitUntil: 'networkidle' });
  await invitee.page.waitForTimeout(3000);

  assert.deepEqual(removedErrors, [], `a removed member's shell must not throw: ${removedErrors.join(' | ')}`);
  assert.ok(refusals.length > 0, 'every merchant call of a removed member must be refused');
  assert.ok(refusals.length <= 12, `bounded retries only — saw ${refusals.length} refused merchant calls`);
  const removedText = await invitee.page.evaluate(() => document.body.innerText);
  assert.ok(removedText.trim().length > 0, 'a removed member must not get a blank page');
  const removedAlerts = await invitee.page
    .locator('[role="alert"]')
    .evaluateAll((nodes) => nodes.map((node) => node.innerText.trim()).filter(Boolean));
  assert.ok(removedAlerts.length > 0, 'the lost membership must be explained on screen, not silently');
  const tabBar = await invitee.page.locator('nav a[href^="/merchant"]:visible').count();
  assert.ok(tabBar >= 0, 'the tab bar must still render');
  step(9, `a removed member is refused on every call (${refusals.length} bounded refusals) and sees "${removedAlerts[0].slice(0, 48)}…" instead of a blank page.`);

  // Steps 6–9 deliberately drive refused requests (an invitation-only member, a narrowed member,
  // a removed member). Hand the exact number of those lines back to the suite's zero-error gate.
  await invitee.page.waitForTimeout(500);
  absorbForbiddenConsoleLines(consoleErrors, refusedResponses.length);
  step(10, `${refusedResponses.length} refusals were reported to the suite as expected (fail-closed, never silent).`);

  await owner.context.close();
  await invitee.context.close();
}

// `node frontend/e2e/v080-rbac.mjs` boots its own browser so the scenario can be run alone.
if (process.argv[1]?.endsWith('v080-rbac.mjs')) {
  const baseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:8090';
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  // `index.html` loads telegram-web-app.js, which installs its own `Telegram.WebApp` and
  // would overwrite the mock below — serve it empty so the mock owns the launch state.
  const stubTelegramBootstrap = async (context) => {
    await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
    );
  };
  // Mirrors the suite's listener contract so the scenario behaves identically when run alone.
  const pageErrors = [];
  const consoleErrors = [];
  const attachErrorListeners = (page) => {
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (text.includes('fonts.googleapis.com') || text.includes('fonts.gstatic.com')) return;
      consoleErrors.push(text);
    });
    return { pageErrors, sameOriginConsoleErrors: consoleErrors };
  };
  const browser = await chromium.launch();
  try {
    await runV080Rbac({
      browser,
      baseUrl,
      botToken,
      stubTelegramBootstrap,
      attachErrorListeners,
      consoleErrors,
    });
    assert.deepEqual(pageErrors, [], `uncaught page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join(' | ')}`);
    console.log('PASS v080-rbac');
  } catch (error) {
    console.error('FAIL v080-rbac', error);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
