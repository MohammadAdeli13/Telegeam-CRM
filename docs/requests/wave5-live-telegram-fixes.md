# Wave 5 — live-Telegram defect wave (5 items)

| Field | Value |
| --- | --- |
| Request | Wave 5 — five defects observed in the real Telegram Android client during a live run |
| Base | `main` @ `c209161` (merge of PR #30) |
| Branch | `fix/wave5-live-telegram-fixes` |
| Scope | 5 items (W5-1 … W5-5). No merge, no deploy. |
| Budget baseline (measured on `main`, `pnpm build && pnpm bundle:check`) | entry 112,102 / 128,000 B (**15,898 B** headroom) · total JS 284,171 / 291,840 B (**7,669 B** headroom) · CSS 8,516 / 8,704 B (**188 B** headroom) |

## Global constraints

- **CSS headroom is 188 B.** Every UI change reuses classes that already appear in the built stylesheet. A new
  Tailwind class family (new spacing step, new colour/opacity variant, new arbitrary value) is out of scope.
  `pnpm bundle:check` on the built tree is the only proof; a negative CSS delta is fine, a positive one that
  crosses 8,704 B blocks the wave.
- No hardcoded colours, no physical directional classes, no emoji icons, no `100vh`, persistent `<Label>` on
  every field, 44×44 touch targets with `shrink-0` inside flex rows.
- Contract is generated (`dotnet run --project backend/src/TelegramCrm.Api -c Release -- --generate-openapi
  contracts/openapi.json` then `pnpm --dir frontend gen:api`), never hand-edited.
- Every user-visible string exists in `fa` **and** `en` (i18n parity test).
- Worktree sharing: only the orchestrator runs `pnpm build` and the full `pnpm test`. Specialists run
  `tsc --noEmit -p tsconfig.app.json` and targeted `pnpm vitest run <file>` only.
- Exactly one writer per file set. Locale JSON (`frontend/src/locales/{fa,en}.json`) is written by the
  orchestrator before dispatch; a specialist that needs a new key reports it instead of editing the locale.

---

## W5-1 — inverted «ارسال آنی / بدون نیاز به آدرس» switch (merchant shipping sheet)

**File.** `frontend/src/features/merchant/ShippingMethodModal.tsx`

**Defect.** The switch is bound straight to `requiresAddress`, defaults **on** for a new method, and its hint
reads «برای محصولات دیجیتال یا تحویل حضوری خاموش کنید» — the exact opposite of the label. A merchant who
turns on «ارسال آنی / بدون نیاز به آدرس» is thereby *saving* `requiresAddress: true`, so the storefront still
asks for an address.

**Contract.**

- The form field is `instantDelivery: boolean`; the request body keeps `requiresAddress: !instantDelivery`.
- New method: `instantDelivery` defaults to `false` (`requiresAddress: true` on save).
- Existing method: `instantDelivery = !editing.requiresAddress`; the sheet round-trips
  (open → save without touching the switch → same `requiresAddress`).
- Label stays «ارسال آنی / بدون نیاز به آدرس» / “Instant delivery / no address needed”.
- Hint becomes «برای محصولات دیجیتال یا تحویل حضوری روشن کنید» /
  “Turn on for digital products or in-person pickup.”
- No new utility classes: the block keeps `flex items-start justify-between gap-2 rounded-control border
  border-border bg-background p-3`.

**Tests** (`frontend/src/test/shipping-sheet-validation.test.tsx`), both directions:
1. new method, switch left off → `POST` body carries `requiresAddress: true`;
2. new method, switch turned on → body carries `requiresAddress: false`;
3. round-trip of an existing instant method (`requiresAddress: false` → switch on → `PATCH` keeps `false`).

---

## W5-2 — remove the contact-phone field from the address form (full stack)

**Defect.** The phone number is captured twice: inside the address form and again in the checkout «شماره تماس»
section. Only the checkout section survives.

### Backend

Targets: `Application/Storefront/StorefrontDtos.cs`, `StorefrontValidators.cs`, `CustomerAddressService.cs`,
`StorefrontService.cs` (order snapshot), plus tests.

- `CreateCustomerAddressRequest.Phone` → optional (`string? Phone = null`). Validator: E.164 rule only
  `When(!string.IsNullOrWhiteSpace(x.Phone))`; no `NotEmpty()`.
- `UpdateCustomerAddressRequest.Phone` unchanged in shape (`string?`), validator drops any `NotEmpty()` and
  keeps `When(!string.IsNullOrWhiteSpace(...))`.
- `CustomerAddressDto.Phone` → `string?`; the service projects `null` for a blank stored value.
- **No migration, no column change.** `CustomerAddress.Phone` stays `NOT NULL DEFAULT ''`; a blank request
  persists `string.Empty` and reads back as `null`. Old rows and old orders are untouched.
- `CustomerAddressService`: `request.Phone?.Trim()` everywhere; `GetOrCreateCustomerAsync(..., phone)` accepts
  null (a null phone must not overwrite an existing customer phone).
- Order snapshot (`StorefrontService` line ~590): `RecipientPhone` becomes `null` when the chosen address phone
  is blank, still falling back to the request phone / customer phone as today.
- `contracts/openapi.json` + `frontend/src/types/api.d.ts` regenerated; `contract-check` must pass.
- Integration tests: `POST /storefront/{slug}/addresses` **without** `phone` → `201` with `phone: null`;
  `PATCH` an address with `{"title":"…"}` only → `200`; a malformed phone still → `400`.

### Frontend

Targets: `features/storefront/CustomerAddressModal.tsx`, `features/storefront/StorefrontCartPage.tsx`,
`features/storefront/StorefrontOrderDetailPage.tsx`, tests.

- Delete the «شماره تماس گیرنده» input **and** the «شماره من» button (`canRequestContact`, `requestContact`,
  `normalizePhoneToE164` imports leave this file). The address payload no longer carries `phone`.
- Address cards in checkout and order detail render the phone line **only** when `recipientPhone`/`phone` is a
  non-empty string — no empty line, no placeholder dash.
- Tests: `customer-address-sheet.test.tsx` (no phone field, payload without phone),
  `storefront-cart.test.tsx`, `storefront-order-detail.test.tsx` (card without a phone line when null).

---

## W5-3 — «شماره من» / `requestContact` never returns a phone on real Telegram Android

**File.** `frontend/src/shared/lib/telegram.ts` (plus its unit test).

**Root cause (protocol-level).** `WebApp.requestContact(cb)` in the official `telegram-web-app.js` posts
`web_app_request_phone` and the callback receives **only** `shared: boolean` — `contact.phone_number` is never
populated in that callback. The number reaches the Mini App through a second, two-stage protocol that
`@tma.js/sdk` used to wrap:

1. `WebApp.requestContact(cb)` (and/or the `contactRequested` event) — `shared === false` / `status ===
   'cancelled'` settles `null` immediately.
2. On `shared === true` **without** a phone in the payload, call the custom method:
   `window.Telegram.WebView.postEvent('web_app_invoke_custom_method', false, { req_id, method:
   'getRequestedContact', params: {} })`, then await `window.Telegram.WebView.onEvent('custom_method_invoked',
   handler)` filtered by the same `req_id`, and parse `payload.result` — a query string
   (`contact=%7B%22phone_number%22%3A%22%2B98…%22%7D&auth_date=…&hash=…`) whose `contact` member is JSON, but
   also accepted as raw JSON. Extract `contact.phone_number`, normalize with the exported
   `normalizeSharedPhone` (`+98`/`09`/`0098`/`989…` → `+98…`), and resolve.

**Contract.**

- A phone found directly in the callback/event payload still wins (older clients), then stage 2.
- 8 s budget for the whole request (stage 2 included); every path settles exactly once — cancel, error,
  timeout, missing `WebView`, throw — and every path removes the `custom_method_invoked` listener and
  `contactRequested` listener and clears its timers.
- `req_id` is unique per call; a `custom_method_invoked` payload with a different `req_id` is ignored.
- No throw ever escapes; `canRequestContact()` still gates on `requestContact` presence.
- Declare the bridge on the module's interfaces (`Telegram.WebView.postEvent` / `onEvent` / `offEvent`) —
  no `any`, no `@ts-expect-error`.

**Tests** (`frontend/src/test/request-contact.test.ts`): full happy path (callback `true` with no phone →
`postEvent` carries `web_app_invoke_custom_method` + `getRequestedContact` + a `req_id` → matching
`custom_method_invoked` with the query-string `result` → `+98…`); cancel (`shared === false`) settles `null`
with no `postEvent`; `custom_method_invoked` carrying `error` → `null`; timeout → `null`; wrong `req_id`
ignored; listener removal asserted via `offEvent`.

---

## W5-4 — direct-chat regression for a customer with `@username` (#30) + copy button + privacy copy

**Files.** `frontend/src/features/merchant/MerchantCustomersPage.tsx`, `frontend/src/shared/lib/telegram.ts`.

**Defect.** After PR #30 (`c209161`) the «چت مستقیم در تلگرام» action for a customer with a username such as
`@MohammadAdeli13` only vibrates and never opens the chat — in the expanded card **and** in the per-row chat
icon. `git diff c209161^..c209161` is the evidence to read: the previous handler navigated with the anchor's
own `href` / `window.open` and the new one intercepts the click, then routes `tg://` through
`WebApp.openLink`, which Android's WebView rejects (http/https only) — a rejected navigation that still fires
the haptic reads exactly as “short vibration, no chat”.

**Contract.**

- `telegramUsername` present (row and card, both surfaces): always
  `openTelegramLink('https://t.me/<username>')` at click time; `window.open(url, '_blank',
  'noopener,noreferrer')` only when the bridge is absent (desktop/browser).
- No username, phone present: `openTelegramLink('https://t.me/+<e164 digits>')` — the existing
  `Phone`-labelled button and this path share one helper.
- No username, no phone (numeric id only): `tg://user?id=<id>` reached through the anchor's native navigation
  or `window.location.href` — **never** `WebApp.openLink`, never `openTelegramLink` (it rejects the scheme).
- Copy: the large «کپی آیدی تلگرام» button is deleted. A small icon-only control (existing `Button`
  `size="icon"`… only if its 44 px box fits the row; otherwise `variant="ghost"` + `size-11 shrink-0`) sits
  immediately beside the «آیدی تلگرام» value, shows `Copy` → `Check` for ~2 s, and carries an `aria-label`
  (`merchant.customers.copyTelegramId` / `merchant.linkCopied`). No new utility family, no new size.
- Privacy hint — one identical string for every customer (username or numeric id):
  fa «اگر تلگرام چت را با آیدی باز نکرد، تنظیمات حریم خصوصی مشتری آن را مسدود کرده است.» /
  en “If Telegram didn't open the chat by ID, the customer's privacy settings have blocked it.”
  Keys: `merchant.customers.copyTelegramIdHint` (replaced in both locales).

**Tests** (`frontend/src/test/merchant-customers.test.tsx`): username row click → `openTelegramLink` called
with `https://t.me/<username>` in the same tick and `openLink` never called; card CTA the same; numeric-id
customer → no `openLink` call, href is `tg://user?id=…`; phone-only → `https://t.me/+98…`; copy button copies
the id and flips to `Check`; privacy hint rendered for both customer shapes.

---

## W5-5 — checkout step numbering skips a number when the address step is hidden

**File.** `frontend/src/features/storefront/StorefrontCartPage.tsx`.

**Defect.** With an instant method (`requiresAddress === false`) the address step is not rendered, but the
remaining steps keep their absolute indices — «شماره تماس» shows **۲** as its badge, the sequence reads
2, 3, 4 … and never starts at ۱.

**Contract.**

- Rendered steps are numbered `1…N` over the **visible** list: `address?` → `contact` → `shipping` →
  `payment`. Build the visible list once (`[{ key, done }]`), derive `ordinal = index + 1` and
  `currentStep` from that list, and pass the ordinal to `CheckoutStep` so both the badge and `data-step`
  agree. `data-step` becomes the ordinal (tests/fixtures that select `[data-step="2"]` for contact are
  updated to the new ordinal).
- With an address step hidden: contact = ۱, shipping = ۲, payment = ۳, and exactly one `aria-current="step"`.
- With a physical method the numbering is unchanged (address = ۱ … payment = ۴).

**Tests** (`frontend/src/test/cart-checkout-steps.test.tsx`): instant method → badges 1,2,3 and contact is ۱;
physical method → 1,2,3,4; `data-step` equals the badge number.

---

## Gates (all must pass on the delivered tree)

`dotnet build -c Release` (0 warnings) · `dotnet format --verify-no-changes` · `dotnet test` with a real
PostgreSQL 16 (`TEST_POSTGRES_CONNECTION_STRING`) · openapi regen idempotent · `typecheck` · `lint` ·
`tokens:check` · `test` · `build` · `bundle:check` (entry / total JS / CSS inside the ceilings) ·
`ui:audit` in fa/en × light/dark on `/merchant/customers` (list + expanded card fixture), `/merchant/settings`
(shipping sheet fixture) and `/s/:slug/cart` (instant-method fixture) · full-stack `e2e` over `docker compose`
· `qasec` diff + visual review. Then: commit, push, open the PR. **No merge, no deploy.**
