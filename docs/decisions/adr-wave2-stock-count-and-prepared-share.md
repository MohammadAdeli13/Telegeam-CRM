# ADR — Wave 2: stock-count visibility, prepared sharing, bundle recovery

- **Status:** proposed — `architect`, 2026-12-03. Ratified when the owner accepts the
  `Design review` section of `docs/requests/wave2-fullstack-ui-polish.md`.
- **Supersedes:** `docs/ui-reference/DESIGN_SPEC.md` §6 item 8 (the wave-1 4:3 + `object-contain`
  amendment of 2026-12-03) for card media, and adds the PDP frame contract (D-W2-6).
- **Contract:** `docs/requests/wave2-fullstack-ui-polish.md` (items 1–6, verification §, plus the
  design review R1–R10).
- **Measured baseline** at `feat/ui-ux-polish-wave-2` @ `adfb3f1` (`pnpm build` + `bundle:check`, gzip -9):
  entry **123,875 / 128,000 B**, total JS **290,939 / 291,840 B (901 B)**, CSS **8,530 / 8,704 B**.

## 1. Context

Wave 1 closed with 901 B of total-JS headroom and five new UI items plus one backend feature to fit.
Two facts change the shape of the wave:

1. `scripts/check-bundle-budget.mjs:151-163` sums **every emitted `.js`**, entry and lazy chunks alike.
   `TOTAL_JS_MAX = 291,840` is therefore a budget on the *sum*, not on any single file: `React.lazy`,
   manual chunks and route splitting move bytes between files and remove none. The only levers are
   deletion, a smaller dependency tree, or cheaper markup.
2. `frontend/index.html` loads no `telegram-web-app.js`, so `window.Telegram.WebApp` — the surface item 6
   wants to read directly — is **undefined in the real client**. The only live Mini App transport today is
   `@tma.js/bridge` (via `@tma.js/sdk-react`, imported only by `shared/lib/telegram.ts:1-9`).

The prepared-share endpoint must also live inside the ADR-0003 Mini App gate, whose exemption list is
deliberately small and itemised.

## 2. Decisions

### D-W2-1 — `ShowStockCount` is opt-in, defaults to `false`, and is an additive column

`Tenant.ShowStockCount` (`bool`) with `IsRequired().HasDefaultValue(false)`. Default **false**: the
storefront keeps showing «موجود / ناموجود» only, which is today's behaviour with the product code removed.
Opting in adds the exact quantity.

- **Migration:** a single `AddColumn<bool>(name:"ShowStockCount", table:"Tenants", nullable:false,
  defaultValue:false)`. It must contain **no `UPDATE`, no `AlterColumn`, and no `DROP DEFAULT`**
  (contrast `AddOrderCurrencySnapshot.cs:15-35`, where `Currency` is backfilled and the default is
  dropped on purpose). PostgreSQL 16 (`infrastructure/docker-compose.yml:18`, CI `postgres:16-alpine`)
  applies `ADD COLUMN … DEFAULT FALSE` as a catalogue change, no table rewrite — the "backfill-free"
  requirement is real and is asserted on the generated SQL, not on row counts.
- **Why not a `ShopSettings` key/value row:** the storefront read path would have to parse a JSON value on
  every `GET /storefront/{slug}`, it would not appear in the generated OpenAPI types, and it would break
  the "one typed field per shop setting" pattern the other booleans already follow.
- **Why not default `true`:** it silently changes every existing merchant's storefront copy on deploy.
- **Why not nullable:** a `NULL` would need a three-state render rule on two surfaces for no product value.
- **Consequence to respect in tests:** `HasDefaultValue(false)` marks the column store-generated, so EF
  omits it from `INSERT` when the value is `false`. No test may pin the full insert column list.
- **Snapshot discipline:** all five existing `Tenant` defaults are already recorded
  (`CrmDbContextModelSnapshot.cs:803-838`); `dotnet ef migrations add AddShopShowStockCount` must diff
  exactly one column. Any extra operation means the snapshot was stale and the migration is regenerated.

### D-W2-2 — Contract field names are frozen as `showStockCount`

| Surface | Member | Type | Notes |
| :--- | :--- | :--- | :--- |
| `MerchantShopDto` | `ShowStockCount` | `bool` (non-null) | after `RequireOrderApproval` |
| `UpdateMerchantShopRequest` | `ShowStockCount` | `bool? = null` | omitted ⇒ unchanged |
| `StorefrontShopDto` | `ShowStockCount` | `bool` (non-null) | filled from the tenant in `GetShopAsync` |
| JSON (all three) | `showStockCount` | boolean | default camelCase policy; no attribute needed |

Position in the positional records is cosmetic but fixed, because the OpenAPI diff is reviewed.
`contracts/openapi.json` and `frontend/src/types/api.d.ts` are **generated** and committed together; no
hand edits. The merchant PATCH applies the value exactly like the other booleans in
`MerchantShopService.UpdateAsync` and sets `changed = true` only when `HasValue`.

### D-W2-3 — Prepared share is Bearer-authenticated, per-user rate-limited, and fails closed

**Endpoint:** `POST /api/v1/telegram/prepared-share`, `RequireAuthorization()` (the standard JWT), tag
`Telegram`. **Not** `AllowAnonymous`, and **no new entry in the `TmaOnlyEnforcementMiddleware`
exemption list.**

**Why not "anonymous + body initData":** under `AppAccess:EnforceTelegramMiniAppOnly=true` every non-exempt
path is denied unless the principal carries `amr=tma`
(`TmaOnlyEnforcementMiddleware.cs:25-34`, `:47-55`). The endpoint would need a new exemption, and ADR-0003
§3.1 justifies the existing list item by item and relies on "the gate runs before endpoint filters, so
`StorefrontTenantFilter` never resolves a slug for an unauthenticated caller → no slug-existence oracle".
An unauthenticated endpoint that resolves shop and product slugs re-opens that oracle. The caller already
has a token: `AuthProvider` bootstraps `/auth/telegram` from `initData` on mount and
`shared/api/client.ts` attaches the bearer to every request. The JWT already carries `telegram_user_id`
(`JwtTokenService.cs:16`). `/auth/telegram` is anonymous *because it mints the token*; this endpoint mints
nothing. Reusing the token removes a second `TelegramInitDataValidator` call site (11 error codes, its own
clock and options), removes the `401`-versus-`503` ambiguity for a missing bot token, and gives the rate
limiter a trustworthy partition key.

**Request / response:**

```json
{ "kind": "product" | "shop", "shopSlug": "noor-gallery", "productId": "<guid, required for product>" }
```

```json
{ "preparedMessageId": "<string>", "expiresAt": "<ISO-8601>" }
```

`kind` and `shopSlug` are required; `productId` is required only for `kind=product` and stays a `Guid`
(the short-id path is not accepted — the detail DTO carries `id`). The response may carry `expiresAt`
because Telegram returns `expiration_date`; it is informational, and the client must not cache the id.

**Error contract (deterministic, one code per cause):**

| Status | `code` | Cause |
| :--- | :--- | :--- |
| 401 | `telegram_auth_required` | gate / missing or invalid bearer (framework + gate) |
| 403 | `forbidden_role` | reserved; not produced by this endpoint today |
| 404 | `shop_not_found` | unknown **or inactive** slug (masked identically) |
| 404 | `product_not_found` | product absent, inactive, or not in that shop |
| 422 | `invalid_share_kind` | `kind` not in `{product, shop}` |
| 422 | `product_id_required` | `kind=product` without `productId` |
| 429 | `rate_limited` | > 10 requests / 60 s for one Telegram user; `Retry-After` + `retryAfterSeconds` |
| 503 | `share_unavailable` | bot token, bot username/short name, or the Bot API call unavailable |

`share_unavailable` deliberately covers three server-side misconfigurations and one upstream failure: the
client's only correct response is the silent legacy fallback, never an error toast.

**Rate limiting.** `AddRateLimiter` + `UseRateLimiter` do not exist in `Program.cs` today, and a middleware
partition key cannot read a JSON body — therefore the per-user policy is keyed on the `telegram_user_id`
claim:

```csharp
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.AddPolicy("prepared-share", ctx =>
        RateLimitPartition.GetFixedWindowLimiter(
            ctx.User.FindFirst(JwtTokenService.TelegramUserIdClaim)?.Value ?? "anon",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 10,
                Window = TimeSpan.FromSeconds(60),
                QueueLimit = 0,
            }));
    o.OnRejected = /* ProblemDetails { status 429, code "rate_limited", retryAfterSeconds } */;
});
```

`app.UseRateLimiter()` sits after `UseAuthentication()` (the implicit `UseRouting` has already selected the
endpoint, so endpoint metadata is available) and before `TmaOnlyEnforcementMiddleware`. The endpoint carries
`.RequireRateLimiting("prepared-share")`. `Microsoft.AspNetCore.RateLimiting` is in the ASP.NET Core 10
shared framework — no package reference changes.

**Transport.** `Telegram.Bot` 22.0.0 has no `SavePreparedInlineMessage` (verified: zero symbols in the
package XML), so a dedicated `ITelegramPreparedMessageSender` lives in
`Application/Abstractions/ITelegramPreparedMessageSender.cs` (next to `ITelegramBotSender`) with its
`HttpClient` implementation in `Infrastructure/Telegram/`. It receives a typed command
(`TargetUserId`, `ArticleId`, `Title`, `MessageTextHtml`), serializes the Bot API JSON itself, uses a 5 s
timeout, no retry, and never logs the token.

**Wire shape (Bot API):**

```json
{
  "user_id": 123456789,
  "result": {
    "type": "article",
    "id": "<deterministic per (kind, target, day), <= 64 bytes>",
    "title": "<raw product or shop name — plain text, not HTML>",
    "input_message_content": { "message_text": "<escaped HTML>", "parse_mode": "HTML" }
  },
  "allow_user_chats": true,
  "allow_bot_chats": true,
  "allow_group_chats": true,
  "allow_channel_chats": true
}
```

`user_id` and `result` are **required** by the API (the contract listed only the flags). The response is
`{ ok, result: { id, expiration_date } }`; `result.id` is the `preparedMessageId`, it is short-lived and
single-use, and the client passes it straight to `WebApp.shareMessage`.

**Rejected alternatives.** (a) Anonymous + body `initData`: needs a new gate exemption, duplicates the HMAC
path, and re-opens the slug oracle — acceptable only if the owner overrules D-W2-3, in which case the
exemption must be the exact path, initData must be validated before any lookup, and the limiter must be a
`PartitionedRateLimiter<long, string>` acquired inside the handler. (b) Extending `ITelegramBotSender`:
that interface is the `Telegram.Bot` client, and mixing a raw `HttpClient` call into it couples the outbox
worker to an unrelated transport. (c) Calling the Bot API from the frontend: impossible — the bot token
never leaves the server.

### D-W2-4 — HTML escaping applies to message text only, never to the result title

`InputTextMessageContent.message_text` is parsed as HTML; `InlineQueryResultArticle.title` is plain text
(the type has no `parse_mode`) and must be sent **raw**, otherwise the share sheet shows `&lt;b&gt;`
literally. Every interpolated value inside `message_text` (product name, shop name) goes through
`WebUtility.HtmlEncode`; the href comes from `MiniAppLinkBuilder` and is never composed on the client.

Measured behaviour of `WebUtility.HtmlEncode` on net10.0 (so the rule can be reviewed, not guessed):

| Input | Output |
| :--- | :--- |
| `<b>x</b> & "y"` | `&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;` |
| `گالری نور — کیف چرمی` | unchanged (no entity bloat for Persian) |
| `O'Neill 5 > 3` | `O&#39;Neill 5 &gt; 3` |
| `🧵` | `&#129525;` (numeric entity; Telegram accepts them) |

The unit test asserts the **decoded** text (`WebUtility.HtmlDecode(escaped) == original`) and that the
anchor cannot be closed by a hostile name — not merely "the output contains no `<`".

`MiniAppLinkBuilder` has two failure modes that belong to this decision: `BaseLink` is `null` when
the bot username or Mini App short name is unusable, and `BuildProductLink` returns **`null`** above 32
slug characters (`MiniAppLinkBuilder.cs:82-86`, pinned by `MiniAppLinkBuilderTests` for 33/40 chars — the
older "falls back to the shop link" wording in the design review R5 is superseded by the code and these
tests). Rule: a `null` link → `503 share_unavailable`; when a link is returned it is used verbatim, and the
test asserts the href equals the builder's return value.

**Client side.** `canShareMessage()` is true only when the app is inside Telegram **and**
`typeof WebApp.shareMessage === 'function'` **and** `WebApp.isVersionAtLeast('8.0')` — the script defines
`shareMessage` in a plain browser too, where the call would be a silent no-op. `sharePreparedMessage(id,
onDone?)` wraps the callback; any failure (no session, 4xx, 5xx, thrown, user-cancelled) falls through
silently to the existing `shareProduct(url, text)` path, so the control is never dead.

### D-W2-5 — Bundle recovery is dependency deletion plus the official script, not code-splitting

1. Remove `@tma.js/sdk-react` from `package.json`/lockfile and from `shared/lib/telegram.ts`, which is its
   only importer (verified: zero imports under `src/test/**`). This removes its whole tree — `@tma.js/sdk`,
   `@tma.js/bridge`, `@tma.js/toolkit`, `@tma.js/signals`, `@tma.js/transformers`, plus `valibot` and the
   `fp-ts` modules they pull — from **every** emitted chunk; the measured spike was −13.7 kB gzip on the
   entry alone.
2. Add `<script src="https://telegram.org/js/telegram-web-app.js"></script>` to `frontend/index.html`
   `<head>`, before the module entry. Without it `window.Telegram.WebApp` does not exist in the real client
   (Telegram: "Once the script is connected, a `window.Telegram.WebApp` object will become available"), so
   "read `window.Telegram.WebApp` directly" is only implementable with the script. It is **not** emitted by
   Vite and therefore costs **0 B** of `TOTAL_JS_MAX`; the CSP already allows it
   (`infrastructure/docker/security-headers.conf:18`, `script-src 'self' https://telegram.org`).
3. **Equivalence contract.** The module's exports are frozen: 16 values (`initTelegramEnvironment`,
   `isInsideTelegram`, `readStartParam`, `parseStartParam`, `extractShopSlugFromStartParam`,
   `pushTelegramBackButton`, `syncTelegramBackButton`, `syncTelegramChromeColors`,
   `subscribeTelegramThemeChange`, `triggerHaptic`, `openTelegramUrl`, `openTelegramLink`, `shareProduct`,
   `canRequestContact`, `requestContact`, `copyTextToClipboard`) and 2 types (`TelegramEnvironment`,
   `StartParamTarget`). Two gates enforce it: a sorted `Object.keys(await import(...))` snapshot, and a
   type-level file that calls each export with its current signature.
   Allowed internal changes: `themeParams.mount()` / `miniApp.mount()` disappear (`ready()`/`expand()`
   supersede them); the `tgWebAppThemeParams.bg_color` read becomes `WebApp.themeParams.bg_color` with the
   same hex-luminance branch and the `WebApp.colorScheme` fallback in that order; the launch `start_param`
   precedence keeps `initDataUnsafe.start_param` → `tgWebAppStartParam` (launch hash) → `?startapp=` →
   `null`.
4. **Budget rule (binding).** `TOTAL_JS_MAX` counts every emitted chunk, so code-splitting is **not** a
   budget lever and must never be used to justify a red gate. After item 6 and items 1–5 are in,
   `bundle:check` must show **≥ 4,000 B** total-JS headroom (not merely "passing"). `ENTRY_MAX`,
   `TOTAL_JS_MAX` and `CSS_MAX` are not raised: a ceiling change requires its own ADR.

**Residual risk that cannot be tested on this VM:** a real Telegram client. Mitigation is capability
detection plus the silent legacy fallback, and the list is carried in §4.

### D-W2-6 — Wave-2 media placement supersedes `DESIGN_SPEC.md` §6 item 8

Owner decision, 2026-12-03 (wave 2): product imagery is **edge-to-edge square on cards** and a
**bounded square frame on the PDP**; the lightbox keeps the uncropped image.

| Surface | Contract |
| :--- | :--- |
| `ProductCardV2` media wrapper | `aspect-square w-full overflow-hidden bg-muted` + `object-cover size-full`; image stays `pointer-events-none`; no side bars |
| PDP gallery | centred `w-full max-w-[260px] aspect-square mx-auto overflow-hidden rounded-card` + `object-cover size-full`; the full-width `h-[260px]` grey mat is deleted; `touch-pan-y`, swipe and keyboard handlers preserved; tap still opens the lightbox |
| Lightbox | `object-contain` (unchanged) — zoom and pan must never hide content |

**Rationale.** The wave-1 contract (4:3 + `object-contain` on a `bg-muted` mat) was chosen to protect
logo-shaped artwork, but it produces visible side bars on a 375 px viewport and makes the product smaller
than the card. A square cover tile is the catalogue convention, keeps the grid rhythm predictable at both
360 px and 430 px, and gives the PDP a framed, centred composition that still leaves `h1` + price inside
375×812.

**Consequences.** Merchants must upload roughly 1:1 images; the default product image is cropped by the
same rule; no letterboxing fallback is added (a letterbox would reintroduce the bars this decision removes).
`docs/ui-reference/templates/product-card.ref.tsx` keeps its Saleor 4/5 sample as reference only — code
follows the spec line, not the template.

## 3. Consequences and debt

- **Added:** one boolean column (metadata-only migration), one endpoint, one limiter policy, one outer
  HTTP call with no retry, one script tag, two new i18n keys (`merchant.settings.showStockCount`,
  `merchant.settings.showStockCountHint`), one storefront copy key (`storefront.inStockOnly`) and removal
  of `storefront.skuLabel`.
- **Removed:** `@tma.js/sdk-react` (+tree), the `#{shortId}` badge, the «کد کالا»/«وضعیت» spec rows.
- **Debt accepted:** the endpoint's `503` collapses four distinct causes into one client behaviour, so
  diagnosis relies on server logs; that is deliberate (a share button must never show an error).
- **Debt refused:** no microservice, no queue, no cache for `preparedMessageId`; no new dependency and no
  raised budget ceiling.

## 4. Residual risks (not testable on this VM)

| # | Risk | Mitigation |
| :--- | :--- | :--- |
| X1 | `telegram-web-app.js` availability/CSP in the deployed WebView | CSP already whitelists the origin; failure degrades to the browser entry page, not a white screen |
| X2 | `shareMessage` needs Bot API 8.0+ and behaves differently per client | `isVersionAtLeast('8.0')` + `isInsideTelegram()` + silent fallback to `t.me/share/url` |
| X3 | Launch-hash shape differs across web / desktop / mobile (`tgWebAppStartParam`, encoding) | keep the three-step precedence, unit-test three synthetic hashes; real devices covered by e2e on the compose stack only for the query-parameter path |
| X4 | Loss of the SDK's `sessionStorage` launch-params fallback after a reload with a stripped hash | `?startapp=` remains as the last resort; document the regression in `STATUS.md` |
| X5 | Prepared message expiry between `POST` and `shareMessage` | single immediate use, no caching, no retry with a stored id; failure falls back |
| X6 | Bot API errors are only observable in logs | the spy integration test asserts the serialized payload; production failure is silent by design |

## 5. Traceability

| Item | Decision | Target files | Acceptance evidence |
| :--- | :--- | :--- | :--- |
| 1 stock count | D-W2-1, D-W2-2 | `Domain/Entities/Tenant.cs`, `Persistence/Configurations/TenantConfigurations.cs`, migration, `Merchant/MerchantPanelDtos.cs`, `Merchant/MerchantShopService.cs`, `Storefront/StorefrontDtos.cs`, `Storefront/StorefrontService.cs` | migration SQL has `DEFAULT FALSE`, no `UPDATE`/`AlterColumn`/`DROP DEFAULT`; both reads report the value; PATCH round-trip |
| 1c switch | D-W2-2, R7 | `MerchantSettingsPage.tsx` | switch inside the checkout draft, one PATCH on Save, error in `checkoutMsg` |
| 1d rendering | D-W2-2 | `ProductCardV2.tsx`, `StorefrontProductDetailPage.tsx`, `StorefrontCatalogPage.tsx`, locales | badge grain test (`false`/`true`/out-of-stock), no `shortId`, empty specs section not rendered |
| 2 backend | D-W2-3, D-W2-4 | `Api/Endpoints/PreparedShareEndpoints.cs` (**new**), `Application/Telegram/PreparedShareService.cs` (**new**), `Application/Abstractions/ITelegramPreparedMessageSender.cs` (**new**), `Infrastructure/Telegram/HttpTelegramPreparedMessageSender.cs` (**new**), `Api/Program.cs` | 401/404/422/429/503 matrix, escaped-and-decoded text, serialized Bot API payload |
| 2 frontend | D-W2-3, D-W2-4 | `shared/lib/telegram.ts`, `StorefrontProductDetailPage.tsx`, `MerchantDashboardPage.tsx` | `canShareMessage`/`sharePreparedMessage` guards, fallback path test |
| 3 queue | R10 | `MerchantProductsPage.tsx` | append/remove/10-cap/sequential upload, object URLs revoked |
| 4 imagery | D-W2-6 | `ProductCardV2.tsx`, `StorefrontProductDetailPage.tsx`, `DESIGN_SPEC.md` §6 item 8 | `aspect-square`/`object-cover` on both, lightbox `object-contain`, `h1`+price inside 375×812 |
| 5 picker | R9 | `AuthPage.tsx` | badges in an end-side column, row locator unchanged |
| 6 bundle | D-W2-5 | `index.html`, `shared/lib/telegram.ts`, `package.json`, lockfile | export snapshot + type file, `bundle:check` with ≥ 4,000 B headroom |
