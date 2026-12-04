# Wave 4 — production & live-Telegram defect wave (8 items)

| Field | Value |
| --- | --- |
| Request | Wave 4 — defects observed in the real Telegram client and in production |
| Base | `main` @ `76e5071` (merge of PR #29) |
| Branch | `fix/wave4-production-fixes` |
| Scope | 8 items (W4-1 … W4-8). No merge, no deploy. |
| Budget baseline (measured on `main`, `pnpm build && pnpm bundle:check`) | entry 110,771 / 128,000 B · total JS 281,255 / 291,840 B · CSS 8,516 / 8,704 B (**188 B headroom**) |

## Global constraints (owner-imposed)

- **CSS headroom is 188 B.** Every UI change must reuse utility classes that already appear in the built
  stylesheet. A new Tailwind class family (new spacing scale step, new colour/opacity variant, new arbitrary
  value) is out of scope. If a change cannot be expressed with existing classes, report it instead of adding
  bytes. Verified with `pnpm bundle:check` on the built tree, not by argument.
- No hardcoded colours, no physical directional classes, no emoji icons, no `100vh`, persistent `<Label>` on
  every field, 44×44 touch targets with `shrink-0` inside flex rows (see `telegram-miniapp-ui` skill).
- Contract is generated (`dotnet run … --generate-openapi` + `pnpm gen:api`), never hand-edited.
- Every new user-visible string exists in `fa` and `en` (i18n parity test).

## W4-1 — intermittent receipt-upload failure («ارتباط برقرار نشد»)

**Evidence.** Production log: backend received both uploads and answered `200`; the client still showed the
generic failure. Client layer is a Telegram Android WebView.

**Root causes to cover (all four are in scope, they are not alternatives).**

1. `infrastructure/docker/nginx.conf` — `client_max_body_size 12m` at `server` level already satisfies the
   "≥ 10m" requirement (a ≤ 5 MB photo + multipart overhead never 413s). Proof required: the directive is
   present for the `/api/` location as well (server-level inheritance is enough, state it explicitly in the
   report). No value below 10m anywhere.
2. `frontend/src/shared/api/uploads.ts` — an Android WebView can invalidate the gallery URI between
   `change` and `fetch` (`ERR_UPLOAD_FILE_CHANGED`). Read the file into memory first
   (`await file.arrayBuffer()` → `new Blob([buffer], { type: file.type || 'image/jpeg' })`) and append **that**
   blob (with the original file name) to the `FormData`. No `File` object from the picker may reach `fetch`.
3. `Content-Type: application/json` must never be set on the multipart request; the browser owns the boundary.
4. A pure network failure (`TypeError`, `Failed to fetch`, dropped connection) is retried **once** after a
   short delay; a non-JSON response is mapped by status, not by parsing:
   `413` → `{ status: 413, code: 'payload_too_large' }`, any other non-JSON → `{ status, code: 'upload_failed' }`.
   No response path may surface the raw English `statusText`.

**Localized copy.** `errors.payload_too_large` = «حجم تصویر بیش از حد مجاز است (حداکثر ۵ مگابایت).» /
"Image is too large (5 MB maximum)." Add `payload_too_large` to `PROBLEM_CODE_KEYS` (the only allow-list) and
`errors.upload_failed` = «بارگذاری انجام نشد؛ یک بار دیگر تلاش کنید.» / "Upload failed; please try again."

**Tests.** Unit: in-memory blob shape, one retry on a thrown `TypeError`, no retry on a 4xx, 413-with-HTML-body
mapping. Integration/E2E: upload a real >1.5 MB image through the proxy/API and read the stored image back.

## W4-2 — mandatory address (physical) and mandatory receipt (card-to-card) before the order is placed

### Schema
`ShippingMethod` has no digital/instant flag. Add **`RequiresAddress` (bool, NOT NULL, DEFAULT true)**:
entity + `Persistence/Configurations/ShippingConfigurations.cs` (`.IsRequired().HasDefaultValue(true)`) +
idempotent migration (`defaultValue: true`, **no** `UPDATE` backfill). Existing methods keep requiring an
address; an instant/digital method is created with the switch off.

### Backend
- `ShippingMethodDto`, `CreateShippingMethodRequest` (`bool? RequiresAddress`), `UpdateShippingMethodRequest`
  (`bool? RequiresAddress`), `StorefrontShippingMethodDto` all carry the field; `ShippingMethodService` maps it
  on create/update and the storefront projection copies it.
- `StorefrontService.PlaceOrderAsync`: after the shipping method resolves, an order whose shipping method
  requires an address **must** carry a valid `AddressId` — otherwise `DomainException("delivery_address_required",
  …)` → HTTP **400** (`ProducesProblem(400)` is already on the endpoint). `requiresAddress = shippingMethod?.RequiresAddress ?? true`
  (an order with no shipping method is treated as physical). Placing an order without an address is never allowed
  for such methods — no silent null snapshot.
- Storing `ShowsInStorefront`-style parity is **not** in scope.

### Frontend — checkout (`StorefrontCartPage.tsx`)
- Address step is hidden (not rendered) when the selected shipping method has `requiresAddress === false`;
  address selection is not sent in that case. `currentStep`/`done` maths follow the visible steps.
- For postal/courier methods the place-order button is disabled until an address is selected, with a visible
  hint under the address step (`storefront.checkout.addressRequiredHint`). The backend 400 stays the hard gate.
- CardToCard: the seller's card block (number/copy/holder/bank) **and** the receipt file picker live in the
  payment step, before the final submit. Submitting without a receipt is blocked client-side with a field-level
  message (`storefront.checkout.receiptRequired`). The final submit is one action: `POST /orders` then
  `POST /orders/{id}/receipt`; on receipt failure the customer still lands on the placed order with an inline
  hint and can re-upload there (existing `StorefrontOrderDetailPage` block stays the recovery path).
- PayOnDelivery: no receipt picker at checkout, no mandatory upload.

### Tests
Backend unit/integration: migration default, create/update roundtrip, order with a physical method and no
address → 400 `delivery_address_required`, with a digital method → 201 without an address. Frontend unit:
address step hidden for a digital method, submit blocked without address (physical) and without receipt
(card-to-card), unified submit calls both endpoints in order. E2E (`frontend/e2e/full-stack.mjs`): physical
checkout keeps the address requirement; a card-to-card checkout uploads a real receipt image through the proxy.

## W4-3 — «شماره من» (`requestContact`) never fills the phone field

`requestContact` in the real client answers through the **event**, not only the callback, and the payloads
differ per client version:
- callback: `(shared: boolean, contact?: { phone_number?: string })` — already typed, but the handler in
  `frontend/src/shared/lib/telegram.ts` must not depend on it alone;
- event `Telegram.WebApp.onEvent('contactRequested', handler)`: `event.responseUnsafe?.contact?.phone_number`
  and/or a raw query string in `event.response` (`contact={"phone_number":"+98…"}`) that must be parsed.

Implement **both** paths in one promise, `offEvent` on settle, and normalize the result: strip spaces/dashes,
accept `09…`/`9…`/`989…`/`+98…`, return the `+98…`-shaped value the checkout already feeds into
`normalizePhoneToE164`. A cancelled request resolves `null` (existing copy stays). Unit tests use real
Telegram-shaped payloads for: callback only, event `responseUnsafe` only, event query-string only, cancelled.

## W4-4 — product share falls back on the first tap

`MerchantProductsPage.tsx`: the first tap on a row whose prepared id is not cached falls back to
`t.me/share/url` immediately, so the clean sheet only appears from the second tap. Fix: keep the intent-based
warm-up (`pointerdown`/`pointerenter`/`focus`, 60 s TTL, no mount prefetch, existing rolling budget), and on a
tap with no cached id show a short inline loading state on that row's button, `await warmPreparedShare(...)`,
then call `window.Telegram.WebApp.shareMessage(id)` with the id it returns. Fall back to `shareProduct(...)`
**only** when the API fails or the bridge is unsupported (`canShareMessage() === false`, decided
synchronously). Unit tests: (a) cached id → `shareMessage` immediately, no POST; (b) uncached id → POST first,
then `shareMessage` with the returned id, no `t.me/share/url`; (c) POST failure → `shareProduct` fallback;
(d) unsupported bridge → synchronous fallback.

## W4-5 — «معرفی و ارتباط با فروشگاه» must look and behave like a control

`StorefrontCatalogPage.tsx`: the entry is a ghost link that reads as body copy. Turn it into a chip/button —
soft surface + border + `Info` icon + a directional chevron that flips with `rtl:rotate-180` — using **only**
classes already present in the built stylesheet. Keep the same route, the same accessible name
(`t('storefront.aboutLinkAria')`) and a ≥ 44 px touch target.

## W4-6 — merchant custom fields (e.g. `instagram`) never reach `/s/:slug/about`

Chain: `MerchantSettingsPage` → `PUT /api/v1/merchant/settings` → `ShopSettingService` → `GET
/api/v1/storefront/{shopSlug}` → `StorefrontAboutPage`. The frontend renders `shop.customFields` and the
projection already drops unknown keys — the silent loss points are key shape and value shape.
- `StorefrontAboutProjection`: normalize the key (trim + lower-case) **before** the reserved/public checks so a
  merchant-entered `Instagram` cannot be silently dropped, keep the reserved-segment filter (starting with `_`
  or `internal`/`secret`/`token`/`key`/`password` segment) and both caps (300 chars, 20 entries).
- `MerchantSettingsPage`: trim/normalize the key on save and reject keys that cannot be public
  (`merchant.settings.invalidKey`) instead of saving a row the storefront can never read.
- `StorefrontAboutPage`: render **every** projected field (any key), including `instagram`, `website`, `phone`,
  `address`; no whitelist.
- Integration test: save `instagram` through the merchant endpoint → read it from the anonymous storefront
  payload → render it on the About page (frontend test on the same DTO shape).

## W4-7 — shop slug misaligned in the merchant header

`MerchantLayout.tsx`: the slug lives in a `dir="ltr"` block, so in RTL it is pinned to the opposite edge of the
name. Put the name and the slug in one shared start-aligned column beside the logo; the slug's own
`dir="ltr"` + `[unicode-bidi:isolate]` must wrap **only the text**, never the block, so `text-start` keeps
resolving to the page direction. The dropdown chevron sits beside the column, not inside the name row.
Visual sign-off in `ui:audit` for fa/en × light/dark on `/merchant` (slug and name share one start edge, the
chevron does not push the name).

## W4-8 — «چت مستقیم در تلگرام» for customers without a username

`MerchantCustomersPage.tsx`: with a numeric id only, the `tg://user?id=…` anchor silently does nothing inside
the WebView. Logic:
- `telegramUsername` → `https://t.me/<username>` through `openTelegramLink`;
- no username, numeric id → `tg://user?id=<id>`, opened through `WebApp.openLink` (which accepts `tg://`)
  with a `window.location.href` fallback — **not** `openTelegramLink`;
- a registered phone additionally offers the `https://t.me/+<digits>` chat link;
- the customer card gains a copy-numeric-id button plus one short hint line explaining that Telegram privacy
  settings can still block a chat by id.
Unit tests for the href chain and for the copy affordance.

## Gates (all must pass, real output quoted)

```
dotnet build backend/TelegramCrm.sln -c Release            # 0 warnings, 0 errors
dotnet format backend/TelegramCrm.sln --verify-no-changes  # exit 0
TEST_POSTGRES_CONNECTION_STRING=… dotnet test              # unit + integration, Postgres 16, 0 skipped
pnpm --dir frontend typecheck / lint / tokens:check        # exit 0 / exit 0 / 0 errors 0 warnings
pnpm --dir frontend test                                   # all files green
pnpm --dir frontend build && pnpm --dir frontend bundle:check
ui:audit (built dist, --mock-tma)                          # changed routes × fa/en × light/dark
node frontend/e2e/full-stack.mjs                           # compose on :8090
qasec review                                               # APPROVE, no blocking finding
```

PR only: `fix/wave4-production-fixes` → `main`. No merge, no deploy.
