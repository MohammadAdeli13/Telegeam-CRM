# ADR-0003 — Telegram-Mini-App-Only Access, Entry Routing & Short Product Links

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Mohammad (product owner — frozen decisions confirmed), `architect`
- **Supersedes:** none
- **Related:** ADR-0001 (repo topology), ADR-0002 (currency snapshot & conversion), `docs/architecture/phase-0-contract.md` v1.2 §4.4 · §5, `docs/requests/v0.2.1-currency-tma-only.md`

---

## 1. Context

Verified in the repository on branch `feat/v0.2.1-currency-tma-only` (HEAD `bf4c736`):

| Fact | Evidence |
|---|---|
| The storefront is fully public in a browser | `StorefrontEndpoints.cs:20-53` — every catalogue read is `.AllowAnonymous()` |
| No `/api/v1/public/**` surface exists yet | `grep "api/v1/public"` → no matches |
| Entry routing already reads a start param, but from only two of the three sources | `frontend/src/shared/lib/telegram.ts:168-185` reads `tgWebAppStartParam`, then `?startapp=`; `initDataUnsafe.start_param` is **not** read and not even typed (`telegram.ts:19-25`) |
| Only shop-level deep links are understood | `extractShopSlugFromStartParam` (`telegram.ts:204-214`) matches `^shop_[a-z0-9-]{3,40}$`; a `shop_x__p_<token>` value fails the slug regex and is silently dropped |
| Product detail takes a raw GUID path segment | `ProductEndpoints`/`StorefrontEndpoints.cs:48` — `"/products/{id:guid}"` |
| Slugs are 3–40 chars, globally unique | `TenantConfigurations.cs:13,29` — `HasMaxLength(40)`, `CK_Tenants_Slug` |
| The bot answers `/start` with a plain web URL | `TelegramWebhookService.cs:70` — `webAppUrl = $"{baseUrl}/s/{shop.Slug}"`, `:76`, `:86` |
| Shop identity is exposed on three DTOs without any Mini App link | `Auth/AuthDtos.cs:7-15` (`TenantSummary`), `Merchant/MerchantPanelDtos.cs:8-25` (`MerchantShopDto`), `Storefront/StorefrontDtos.cs:4-18` (`StorefrontShopDto`) |
| Health is served at `/api/v1/health` | `HealthEndpoints.cs:11`; the API container healthcheck curls it unauthenticated (`infrastructure/docker-compose.yml:67`) |

Two problems follow:

1. **The storefront is a public website.** Anyone with `https://host/s/{slug}` gets the full catalogue and prices without any Telegram identity. The merchant back-office is JWT-protected and `initData` is HMAC-verified, so nothing is *forged* — but the catalogue itself is scrapeable, and the product is no longer "a Mini App".
2. **Deep links do not reach a product.** Telegram caps the `startapp` payload at 64 characters; a raw GUID product link (`shop_{slug}__p_{36-char-guid}`) is 65–76 characters for typical slugs and is silently truncated by Telegram, so product sharing cannot work with GUIDs.

---

## 2. Decision (frozen, owner-confirmed — verbatim)

1. Short product id = `Base64Url(Guid 16 bytes)` = exactly **22 chars**, no padding; `startapp` total `<= 64` chars; reject/flatten slug length for product links so `6+slug+4+22 <= 64`.
2. Routing: no `start_param` -> merchant panel (`/merchant`); `shop_{slug}` -> storefront; `shop_{slug}__p_{token}` -> product detail. Read order: `initDataUnsafe.start_param`, then `tgWebAppStartParam` query, then URL `startapp`.
3. `GET /api/v1/public/tma-redirect?shopSlug=` always `200` -> `{ shopSlug, shopName, miniAppUrl, found }` with `found=false` for unknown/inactive slugs; never returns catalog or price data.
4. `EnforceTelegramMiniAppOnly=true` -> `401` for all storefront and merchant endpoints lacking a valid Telegram-issued JWT; exempt: `/health/**`, `/api/v1/auth/**`, `/api/v1/public/**`, `/api/v1/telegram/webhook/**`, `/files/**`, `/openapi/**`. Open orders do NOT block currency change (snapshot protects history).
5. `miniAppUrl` added to `TenantSummary`, `MerchantShopDto`, `StorefrontShopDto`; format `https://t.me/{BotUsername}/{MiniAppShortName}` (+ `?startapp=shop_{slug}` or `shop_{slug}__p_{token}`).

§3 specifies how. Additions beyond the frozen text are marked **Design decision (D-n)**.

---

## 3. Specification

### 3.1 Enforcement gate (D1)

**Configuration**

| Key | Env var | Default | Production |
|---|---|---|---|
| `AppAccess:EnforceTelegramMiniAppOnly` | `APP_ENFORCE_TMA_ONLY` | `false` | `true` |

**What "valid Telegram-issued JWT" means.** The token must satisfy the existing bearer validation (`AuthenticationSetup.cs:46-66`) **and** carry the new claim:

```
amr = "tma"
```

- `JwtTokenService.Issue` adds `amr` for every token minted from a verified `initData` (`/auth/telegram`, `/auth/switch-tenant`).
- `DevAuthHandler` adds `amr = "dev"` — therefore a dev-bypass token is *not* Telegram-issued and is rejected by the gate. That is intentional and is how the gate is testable in isolation.
- Startup guard (thrown in `AddApiAuthentication`, next to the existing `Auth:AllowDevBypass` guard at `AuthenticationSetup.cs:22-27`): `Auth:EnforceTelegramMiniAppOnly=true` **and** `Auth:AllowDevBypass=true` is a configuration error — the two are contradictory. Fail fast rather than silently disabling either.

**Decision: deny-by-default.** The gate protects *every* request that is not on the exemption list, not just a hand-picked set of current paths. Rationale: a future endpoint added by a backend change is protected automatically; forgetting to add it to a "protected list" is the realistic failure mode. The frozen wording ("all storefront and merchant endpoints") is satisfied a fortiori — those are the only business surfaces today.

**Exemption list (exact match semantics, ordered, first match wins)**

| Prefix / path | Why |
|---|---|
| `/health` , `/health/**` | frozen |
| `/api/v1/health` , `/api/v1/health/**` | **correction to the frozen list — see B-1** |
| `/api/v1/auth/**` | `initData` bootstrap is the only way to *get* a Telegram-issued token |
| `/api/v1/public/**` | includes `tma-redirect`, which by definition runs before authentication |
| `/api/v1/telegram/webhook/**` | authenticated by `X-Telegram-Bot-Api-Secret-Token` (constant-time compare), not by a JWT |
| `/files/**` | static, tenant-namespaced uploads; content-addressed paths, no tenant data enumeration |
| `/openapi/**` | contract document + UI |

**Blocking finding B-1 — the frozen `/health/**` entry does not cover the real health endpoint.**
`HealthEndpoints.cs:11` maps `/api/v1/health`, and `infrastructure/docker-compose.yml:67` healthchecks exactly that URL without a token. Prefix-matching `/health/**` against `/api/v1/health` fails, so with the flag on the API container would report **unhealthy**, `docker compose --wait` would fail, and the stack would never come up. Resolution: the exemption set includes `/api/v1/health/**` as well. This preserves the *intent* of the frozen list (health must stay open) and is recorded here rather than discovered in production.

**Response on rejection**

```
HTTP/1.1 401 Unauthorized
Content-Type: application/problem+json
WWW-Authenticate: Bearer

{ "type": "...", "title": "Telegram Mini App authentication required.",
  "status": 401, "detail": "...", "instance": "/api/v1/storefront/x/products",
  "code": "telegram_auth_required" }
```

**Implementation shape**

| File | Change |
|---|---|
| `backend/src/TelegramCrm.Api/Infrastructure/MiniAppOnlyMiddleware.cs` | **new** — `InvokeAsync`: if `!enforce` → next; else if path is exempt → next; else if `context.User.Identity?.IsAuthenticated == true && HasClaim("amr","tma")` → next; else write the 401 problem and return (implemented as `TmaOnlyEnforcementMiddleware.cs`, registered before `UseAuthorization` so a non-Telegram principal gets `401`, not a policy `403`) |
| `backend/src/TelegramCrm.Api/Program.cs` | `app.UseMiddleware<TmaOnlyEnforcementMiddleware>();` **after** `UseAuthentication()` and **before** `UseAuthorization()` so a non-Telegram principal gets the deterministic `401`, then the `Map*Endpoints()` calls |
| `backend/src/TelegramCrm.Api/Infrastructure/AuthenticationSetup.cs` | *Not implemented as a policy*: defence-in-depth lives in the middleware above, because a conditional `Merchant` policy would return `403` where the contract requires `401`; the only accepted deviation recorded in ADR-0003 §4 |
| `backend/src/TelegramCrm.Infrastructure/Auth/JwtTokenService.cs` | `+ public const string AuthMethodClaim = "amr"`; `+ new(AuthMethodClaim, "tma")` |
| `backend/src/TelegramCrm.Api/Infrastructure/DevAuthHandler.cs` | `+ new Claim(JwtTokenService.AuthMethodClaim, "dev")` |

Why middleware only (accepted deviation, see §4): a conditional `Merchant` policy would be evaluated by `UseAuthorization` and return `403` for an authenticated non-Telegram principal, while the contract requires `401 telegram_auth_required`. The middleware is therefore the single enforcement point, registered before `UseAuthorization`; the `AllowAnonymous()` annotations on storefront reads stay as-is and the gate decides.

**Ordering and edge cases**

- `UseAuthentication` must run first (the gate reads `context.User`); it already does.
- No CORS preflight handling is added: the deployment is same-origin through the nginx proxy and CORS is deliberately not opened (`phase-0-contract.md` §5.4).
- The gate runs before endpoint filters, so `StorefrontTenantFilter` never resolves a slug for an unauthenticated caller → no slug-existence oracle.
- `401` is the only status the gate produces. It never returns `403` (no identity ⇒ unauthenticated, not unauthorized).
- Open orders do not block anything: nothing in the gate inspects order state; that clause in the frozen decision is already satisfied by ADR-0002 §3.1 (snapshot) and is re-asserted by test `T-11`.

### 3.2 Entry routing (D2)

**Precedence (first non-empty wins), exactly as frozen:**

1. `window.Telegram.WebApp.initDataUnsafe.start_param`
2. `retrieveLaunchParams().tgWebAppStartParam` (the `tgWebAppStartParam` query parameter)
3. `new URLSearchParams(window.location.search).get('startapp')`

Today only (2) and (3) are read (`telegram.ts:168-185`) and `initDataUnsafe` is not even typed for `start_param` (`:19-25`) — both must change.

**Grammar** (single regex, applied to the trimmed raw value):

```
^shop_([a-z0-9-]{3,40})(?:__p_([A-Za-z0-9_-]{22}))?$
```

- The `shop_` prefix is matched case-insensitively (preserving current behaviour at `telegram.ts:209`, `TelegramWebhookService.cs:54`); the slug is lower-cased before use; the token is **case-sensitive**.
- Anything not matching — including a `shop_` prefix with an invalid slug, an unknown suffix, a legacy payload, or more than one `__p_` segment — is treated as **no usable start param**.

**Route table**

| `start_param` | Target route | Notes |
|---|---|---|
| absent / blank / unparseable | `/merchant` | The merchant panel is the default entry. Authentication is *not* bypassed: `MerchantLayout`/`AuthProvider` keep their existing guard, so an unauthenticated visitor lands on `/auth` exactly as today |
| `shop_{slug}` | `/s/{slug}` | Storefront catalogue |
| `shop_{slug}__p_{token}` | `/s/{slug}/products/{token}` | Product detail; the page passes the token through as the `id` path parameter |
| `shop_{slug}__p_{token}` where `len(slug) > 32` | `/s/{slug}` | Flattened: the token is dropped rather than sent truncated (§3.3) |

**Frontend API** (`frontend/src/shared/lib/telegram.ts`)

```ts
export type StartParamTarget =
  | { kind: 'merchant' }
  | { kind: 'storefront'; slug: string }
  | { kind: 'product'; slug: string; productToken: string };

export function parseStartParam(raw: string | null): StartParamTarget;
```

`extractShopSlugFromStartParam` is kept as a thin deprecated wrapper only if other call sites exist; otherwise it is replaced. `EntryRedirect.tsx` switches on `parseStartParam(telegram.startParam).kind` instead of the current single-slug check.

**Why redirects, not renders:** `EntryRedirect` runs at `/` before auth bootstrap resolves. It must navigate on the *start param alone* (no session needed) so a customer deep-link never flashes the merchant shell. This is already the current shape (`EntryRedirect.tsx:12-16`) — the change is only the richer parse.

### 3.3 Short product id (D3)

**Format**

```
token = Base64Url(guid.ToByteArray())        // 16 bytes → 24 base64 chars → strip '==' → 22 chars
      alphabet: A-Za-z0-9_-   (URL-safe, no padding, exactly 22 chars)
```

Verified: 16 bytes = 128 bits; base64 encodes 6 bits/char → `ceil(128/6) = 22` characters with 2 padding bits in the final character. `head -c 16 /dev/urandom | base64 | tr -d '='` yields 22 characters (tool-checked).

**Decode + canonical check**

```csharp
// ProductShortId.TryDecode
1. reject if length != 22
2. restore '=' padding ('-'→'+', '_'→'/'), Convert.FromBase64String
3. reject if byte.Length != 16
4. reject if Encode(new Guid(bytes)) != input      // kills non-canonical trailing-bit variants
5. yield Guid
```

Step 4 matters: base64url has 4 leftover encodings for the same 16 bytes (2 spare bits). Without the canonical re-encode check, four distinct tokens would resolve to one product — bad for cache keys, analytics and any future "share link" dedupe.

**Where the token is produced.** Only the backend encodes. Clients receive `shortId` in DTOs and **must never construct tokens** themselves: `Guid.ToByteArray()` uses .NET's mixed-endian layout, so a TypeScript implementation would silently produce a different token for the same product. Server-side composition also keeps the 64-char budget rule in exactly one place.

**Contract additions**

| DTO | Added field |
|---|---|
| `Merchant.ProductDto` | `string ShortId` |
| `Storefront.StorefrontProductSummaryDto` | `string ShortId` |
| `Storefront.StorefrontProductDetailDto` | `string ShortId` |

**64-character budget (arithmetic verified, not asserted)**

| Link | `startapp` value | Length |
|---|---|---|
| shop | `shop_{slug}` | `5 + len(slug)` → ≤ 45 for the 40-char maximum |
| product | `shop_{slug}__p_{token}` | `5 + len(slug) + 4 + 22` = `31 + len(slug)` |

- `len(slug) = 32` → 63 ✓
- `len(slug) = 33` → 64 ✓ (exactly at the limit)
- `len(slug) = 40` → 71 ✗

The frozen budget formula `6+slug+4+22 <= 64` resolves to `len(slug) <= 32`; literal arithmetic resolves to `len(slug) <= 33`. **Adopt the stricter bound: product deep links are only generated for `3 <= len(slug) <= 32`.** One character of headroom is kept deliberately (future parameters, and a defence against an off-by-one in a client that re-composes the string).

> **Superseded by Amendment A1 (§8, 2026-12-03).** The 64-character figure belongs to the
> legacy `start` referral payload, not to the Mini App `startapp` parameter, whose documented
> limit is 512 characters. The bound below and `T-20` are historical; the live rule is in §8.


**Reject/flatten behaviour (deterministic, no silent truncation)**

- `MiniAppLinkBuilder.TryBuildProductLink(slug, token)` returns `null` when `len(slug) > 32`.
- The API surfaces that as a `null` product URL (see D-T8 below); the frontend then falls back to the shop-level link, which always fits.
- A `shop_{slug}__p_{token}` start param whose slug exceeds 32 chars is **not** honoured as a product target (route table above) — it degrades to the storefront. It cannot arrive from a link the backend produced, so this only affects hand-crafted links, where degrading is safer than trusting a truncated token.

### 3.4 `GET /api/v1/public/tma-redirect` (D4)

**Contract**

| Property | Value |
|---|---|
| Method / path | `GET /api/v1/public/tma-redirect?shopSlug={slug}` |
| Auth | none (`AllowAnonymous`; the whole `/api/v1/public/**` prefix is exempt from the gate) |
| Query param | `shopSlug` — required, case-insensitive, trimmed |
| Response | `200` `application/json` |
| Caching | `Cache-Control: no-store` (existence of a live shop is not a public cache key) |
| Side effects | none; `AsNoTracking` read |

**DTO** (`backend/src/TelegramCrm.Application/Storefront/TmaRedirectDtos.cs`)

```csharp
public sealed record TmaRedirectDto(
    string ShopSlug,
    string? ShopName,
    string? MiniAppUrl,
    bool Found);
```

**Semantics**

| Input | Result |
|---|---|
| `shopSlug` absent / blank | `400` `invalid_shop_slug` (a missing parameter is a caller defect, not an unknown shop) |
| non-blank, resolves to an **active** tenant **and** the Mini App link is configured | `200 { shopSlug, shopName: <Tenant.Name>, miniAppUrl: "https://t.me/{bot}/{short}?startapp=shop_{slug}", found: true }` |
| non-blank, unknown slug | `200 { shopSlug: <normalised input>, shopName: null, miniAppUrl: null, found: false }` |
| non-blank, **inactive** shop | identical to "unknown" (`found: false`) — never distinguishes inactive from nonexistent |
| non-blank, resolvable shop but `Telegram:BotUsername` / `Telegram:MiniAppShortName` unconfigured | `200` with `found: false` (fail closed: a `found: true` with a `null` URL would push the client into a broken redirect) |
| malformed slug (`ab`, `Ünicode`, 41 chars) | `200` with `found: false` (no validation oracle beyond "missing") |

**Hard constraints**

- The response contains **no** catalogue, category, product, price, order, or count data — only `slug`, `name`, `found`, and the composed link.
- The only shop-derived value is `Tenant.Name`, which is already public through `GET /api/v1/storefront/{shopSlug}`.
- The endpoint never creates a tenant, never touches `TenantMember`, and never issues a token.
- Cross-tenant probing yields nothing: one slug in, one boolean out.

**Implementation**

| File | Change |
|---|---|
| `backend/src/TelegramCrm.Api/Endpoints/PublicEndpoints.cs` | **new** — `MapPublicEndpoints`, group `/api/v1/public`, `.WithTags("Public")`, `.AllowAnonymous()`, one GET |
| `backend/src/TelegramCrm.Application/Storefront/TmaRedirectService.cs` | **new** — slug normalisation + lookup + link composition via `MiniAppLinkBuilder` |
| `backend/src/TelegramCrm.Api/Program.cs` | `app.MapPublicEndpoints();` |

### 3.5 `miniAppUrl` on the three DTOs (D5)

**Configuration**

| Key | Env var | Notes |
|---|---|---|
| `Telegram:BotUsername` | `TELEGRAM_BOT_USERNAME` | without `@`, `^[A-Za-z][A-Za-z0-9_]{3,31}$` |
| `Telegram:MiniAppShortName` | `TELEGRAM_MINIAPP_SHORT_NAME` | `^[A-Za-z0-9_-]{1,64}$` (the BotFather `short_name`) |
| `Telegram:MiniAppBaseUrl` | `TELEGRAM_MINI_APP_BASE_URL` | **kept** — still used as the fallback for the bot's "unknown shop" reply and for non-TMA/dev flows |

Both new properties live on the existing `TelegramBotOptions` (`backend/src/TelegramCrm.Infrastructure/Telegram/TelegramBotOptions.cs`) — no new options class.

**Builder** (`backend/src/TelegramCrm.Application/Common/MiniAppLinkBuilder.cs`, new):

```csharp
public string? BuildShopLink(string slug);                                  // https://t.me/{bot}/{short}?startapp=shop_{slug}
public string? TryBuildProductLink(string slug, string productShortId);     // null when len(slug) > 32
```

returns `null` when either config value is missing/invalid (never throws, never emits a half-built URL).

**Field additions (append at the end of each record; JSON names come from the existing web defaults):**

| DTO | File | Added |
|---|---|---|
| `TenantSummary` | `Application/Auth/AuthDtos.cs` | `string? MiniAppUrl` |
| `MerchantShopDto` | `Application/Merchant/MerchantPanelDtos.cs` | `string? MiniAppUrl` |
| `StorefrontShopDto` | `Application/Storefront/StorefrontDtos.cs` | `string? MiniAppUrl` |

Populated in `AuthService.LoadMembershipsAsync` (`:108-137`), `MerchantShopService.ToDto` (`:221-241`), `StorefrontService.GetShopAsync` (`:56-75`).

**Design decision (D-T8) — product-level link field.** `Merchant.ProductDto` and `Storefront.StorefrontProductDetailDto` additionally get `string? MiniAppProductUrl` (`...?startapp=shop_{slug}__p_{token}`), `null` when the slug exceeds 32 chars.
Rationale: the client has no access to `BotUsername`/`MiniAppShortName`, so letting the browser compose product links would require either shipping bot config to the client or duplicating the 64-char rule in TypeScript. Rejected: a new "public config" endpoint (more surface for one string) and client-side composition (two implementations of the budget rule).
This is additive to the frozen three DTOs and is the only place the frozen `(+ ?startapp=shop_{slug} or shop_{slug}__p_{token})` form can be produced safely.

### 3.6 Product read accepts both reference forms (D6)

`GET /api/v1/storefront/{shopSlug}/products/{id}`

- The route constraint `{id:guid}` is **removed**; the parameter keeps the name `id` so the generated TypeScript path key does not churn (only the `format: uuid` annotation disappears).
- Resolution order in `StorefrontService.GetProductAsync`:
  1. `Guid.TryParse(id)` → current behaviour;
  2. else `ProductShortId.TryDecode(id)` → `Guid`;
  3. else `404 product_not_found`.
- The query remains `TenantId`-filtered by the global query filter + `IsActive`, so a token for another tenant's product is indistinguishable from a missing one → `404 product_not_found` (contract §6.4 preserved; never `403`).
- A malformed token is `404`, not `400`: the short-id alphabet is not a validation contract the client should branch on, and a `400`/`404` split would leak "this token shape is right, the product is wrong".

### 3.7 Bot deep links use Mini App URLs (D7)

`TelegramWebhookService.HandleUpdateAsync` currently answers `/start shop_{slug}` with `{baseUrl}/s/{slug}` (`:70`). With the Mini App-only posture, a plain web URL inside Telegram's WebView has no `start_param`, so the customer loses the shop context entirely (and, with the gate on, gets a 401). Change:

| Case | Button URL |
|---|---|
| known shop | `MiniAppLinkBuilder.BuildShopLink(slug)` — `https://t.me/{bot}/{short}?startapp=shop_{slug}` |
| unknown shop | `BuildShopLink`-less fallback: `{baseUrl}` (unchanged behaviour, `:76`) |
| no start param | `{baseUrl}` (unchanged, `:86`) |

If the builder returns `null` (bot config missing), fall back to the current `{baseUrl}/s/{slug}` value and log a warning — the bot must never stop answering.

### 3.8 Browser entry — minimum viable posture (D8)

Outside Telegram there is no `initData`, so with the gate on no business endpoint answers. The minimum, **non-UX** change (v0.2.1 does not do the v0.2.5 redesign):

- **Required implementation (mission §2-B.1, overrides any "minimal copy" reading):** a `TmaOnlyGate` wrapper renders a dedicated branded `OpenInTelegramPage` — not the auth page — with a primary button to `https://t.me/Tlgrm_CRM_bot/SHOP`, appending `?startapp=shop_{slug}` when the original URL was an old-style `/s/{slug}` route. When the gate is on and `initData` is empty, neither the merchant panel nor the storefront may mount (no business query fires). `EntryRedirect` keeps its 3-entry routing role from §3.2.
- No new visual design system, no component-library work, no layout redesign: this is one page + one gate wrapper + i18n keys (`fa`, `en`) — v0.2.5 UI/UX Revolution stays out of scope.
- Rationale: without it, a browser visitor sees a spinner then a 401 wall, which looks like a crash.

### 3.9 Error-code table (TMA surface)

| HTTP | `code` | Endpoint | Trigger |
|---|---|---|---|
| `400` | `invalid_shop_slug` | `GET /api/v1/public/tma-redirect` | `shopSlug` missing or blank |
| `401` | `telegram_auth_required` | every non-exempt path (incl. all `/api/v1/storefront/**`, `/api/v1/merchant/**`, `/api/v1/merchants/**`) | flag on, and the request has no authenticated principal with `amr=tma` — covers both "no token" and "non-Telegram token (DevAuth)" |
| `401` | *(framework bearer challenge, empty body + `WWW-Authenticate: Bearer`)* | any `[Authorize]` endpoint | missing/expired/malformed JWT, before the gate's own check |
| `401` | `init_data_missing` · `init_data_malformed` · `init_data_hash_missing` · `init_data_invalid_hash` · `init_data_auth_date_missing` · `init_data_expired` · `init_data_auth_date_in_future` · `init_data_user_missing` · `init_data_user_malformed` | `POST /api/v1/auth/telegram` | unchanged, existing map (`ExceptionHandlingMiddleware.cs:119-124`) |
| `404` | `shop_not_found` | `/api/v1/storefront/{shopSlug}/**` | unknown or inactive slug (`StorefrontTenantFilter.cs:35-38`) |
| `404` | `product_not_found` | `GET /api/v1/storefront/{shopSlug}/products/{id}` | unknown id, non-canonical/invalid short id, cross-tenant, or inactive product |

No `403` is introduced by this ADR. No `409` appears anywhere in the v0.2.1 surface.

### 3.10 Blast radius & target files

| Area | File | Change |
|---|---|---|
| Config | `backend/src/TelegramCrm.Infrastructure/Telegram/TelegramBotOptions.cs` | `+ BotUsername`, `+ MiniAppShortName` |
| Config | `.env.example` (owner: `devops`) | `+ TELEGRAM_BOT_USERNAME`, `+ TELEGRAM_MINIAPP_SHORT_NAME`, `+ APP_ENFORCE_TMA_ONLY` (placeholders only per mission §3; the values `Tlgrm_CRM_bot` / `SHOP` / `true` are documented in the PR runbook, not committed) |
| Application | `Application/Common/MiniAppLinkBuilder.cs` | **new** |
| Application | `Application/Common/ProductShortId.cs` | **new** — `Encode(Guid)`, `TryDecode(string, out Guid)` |
| Application | `Application/Auth/AuthDtos.cs`, `Auth/AuthService.cs` | `+ MiniAppUrl` |
| Application | `Application/Merchant/MerchantPanelDtos.cs`, `Merchant/MerchantShopService.cs`, `Merchant/ProductService.cs` | `+ MiniAppUrl`, `+ ShortId`, `+ MiniAppProductUrl` |
| Application | `Application/Storefront/StorefrontDtos.cs`, `Storefront/StorefrontService.cs` | `+ MiniAppUrl`, `+ ShortId`, `+ MiniAppProductUrl`, short-id resolution |
| Application | `Application/Storefront/TmaRedirectDtos.cs`, `Storefront/TmaRedirectService.cs` | **new** |
| Application | `Application/Telegram/TelegramWebhookService.cs` | Mini App link for `/start shop_{slug}` |
| API | `Api/Endpoints/PublicEndpoints.cs` | **new** |
| API | `Api/Endpoints/StorefrontEndpoints.cs` | `{id:guid}` → `{id}` |
| API | `Api/Infrastructure/MiniAppOnlyMiddleware.cs` | **new** |
| API | `Api/Infrastructure/AuthenticationSetup.cs` | `amr` policy + config guard |
| API | `Api/Program.cs` | middleware registration + `MapPublicEndpoints()` |
| Infra/Auth | `Infrastructure/Auth/JwtTokenService.cs`, `Api/Infrastructure/DevAuthHandler.cs` | `amr` claim |
| Contract | `contracts/openapi.json` | regenerated |
| Frontend | `frontend/src/shared/lib/telegram.ts` | `start_param` typing + precedence + `parseStartParam` |
| Frontend | `frontend/src/app/EntryRedirect.tsx` | route by parsed target; browser fallback |
| Frontend | `frontend/src/features/storefront/StorefrontProductDetailPage.tsx` | accept `id` = GUID **or** 22-char token (no local decoding) |
| Frontend | `frontend/src/features/merchant/MerchantSettingsPage.tsx` | show/copy `miniAppUrl` |
| Frontend | `frontend/src/locales/fa.json`, `en.json` | 2 keys for the browser fallback |
| Frontend | `frontend/src/types/api.d.ts` | regenerated |

**Breaking changes**

- `GET /storefront/{slug}/products/{id}`: path parameter loses `format: uuid`. Widening, not narrowing — existing GUID URLs keep working.
- Storefront reads that used to be anonymous now answer `401` when the flag is on. That is the requested behaviour; it must be called out in release notes because any external integration or bookmark breaks by design.
- Product DTOs gain fields (additive).

---

## 4. Alternatives considered and rejected

| # | Alternative | Why rejected |
|---|---|---|
| A1 | Keep the public storefront, gate only the merchant panel | Does not meet "TMA-only"; catalogue and prices stay scrapeable; product decision is explicit |
| A2 | Gate by `Referer`/`User-Agent` (Telegram WebView fingerprint) | Trivially spoofable, breaks on Telegram client updates. A signed JWT is the only real proof of a Telegram identity |
| A3 | `403` instead of `401` for a missing Telegram token | `401` is correct (no identity); `403` would imply "identified but not allowed" and would be indistinguishable from a role problem |
| A4 | Per-endpoint `.RequireAuthorization("TelegramMiniApp")` on ~40 handlers | Easy to forget on the next endpoint; deny-by-default middleware fails closed instead |
| A5 | Full GUID in product deep links | `31 + len(slug) + 36` overflows 64 chars for almost every slug; Telegram truncates silently |
| A6 | Hash-based short id (e.g. first 8 base64url chars) | Collision management and a length-vs-safety trade-off for no benefit — a GUID needs exactly 22 chars, which fits |
| A7 | Client-side token encoding (`crypto`/manual base64) | `.NET` `Guid` byte order is little-endian in the first three fields; a TS implementation silently produces a different token for the same product |
| A8 | `302` redirect from `/shop/{slug}` to Telegram | Unauthenticated open-redirect surface, and it makes Telegram the only authority on routing |
| A9 | Return the product link only client-side by appending to `miniAppUrl` | Two implementations of the 64-char budget rule; the client cannot see bot config; silent truncation returns |
| A10 | Include a product count / "shop exists" rich payload in `tma-redirect` | The frozen decision forbids catalogue/price data; anything richer is a scraping aid |
| A11 | Carry the gate as a `TelegramMiniApp` authorization policy on top of the middleware | `UseAuthorization` runs first and would answer `403` for an authenticated non-Telegram principal, breaking the deterministic `401`. Middleware-only, registered before `UseAuthorization`, is the implemented and tested posture |
| A12 | `amr = "telegram_initdata"` | Implemented as `amr = "tma"` (`JwtTokenService.TelegramAuthMethod`); the claim is internal and single-reader, and this ADR is the single source of truth for the value |
| A13 | Let the client compose product deep links from `shortId` | The 64-char budget must live in one place; `ProductDto` now carries `miniAppProductUrl` (null when the slug exceeds the budget) and the merchant UI refuses to share a null link |

---

## 5. Verification plan (`qasec`)

**Unit**

1. `ProductShortId.Encode` → exactly 22 chars, matches `^[A-Za-z0-9_-]{22}$`, no `=`.
2. Round-trip over 1 000 random GUIDs.
3. `TryDecode` rejects: 21 chars, 23 chars, 22 chars with `+/`, 22 chars decoding to ≠16 bytes, and the non-canonical trailing-bit variants of a valid token (mutation test: flip the last char among its 4 equivalents → must be rejected).
4. `MiniAppLinkBuilder`: link for slug length 3, 32, 33, 40 — product link non-null at 32, `null` at 33/40; shop link always non-null and ≤ 45 chars.
5. `parseStartParam`: all rows of the §3.2 route table, plus `shop_x__p_` with a 21-char token, `shop_` + 41-char slug, `SHOP_My-Shop`, `""`, `null`.

**Integration — real PostgreSQL 16 (`backend/tests/TelegramCrm.IntegrationTests/Api/V021TmaOnlyTests.cs`)**

| # | Scenario | Expected |
|---|---|---|
| T-01 | Flag on, no `Authorization` → `GET /api/v1/storefront/{slug}` | `401`, `code=telegram_auth_required` |
| T-02 | Flag on, no `Authorization` → `GET /api/v1/storefront/{slug}/products` | `401` |
| T-03 | Flag on, no `Authorization` → `GET /api/v1/merchant/shop` | `401` |
| T-04 | Flag on, valid Telegram-issued token → same three calls | `200` (shop exists) |
| T-05 | Flag on, DevAuth-scheme token (`amr=dev`) → storefront read | `401 telegram_auth_required` (proves "Telegram-issued", not merely "authenticated") |
| T-06 | Flag **off** → storefront read anonymous | `200` (regression: current behaviour preserved) |
| T-07 | `GET /api/v1/health` with flag on, no token | `200` (B-1 regression — this is the compose healthcheck) |
| T-08 | `POST /api/v1/auth/telegram` with flag on | `200` (bootstrap works, otherwise nothing can ever authenticate) |
| T-09 | `POST /api/v1/telegram/webhook` with the correct secret header, flag on | `200` |
| T-10 | `GET /files/{tenant}/{...}` with flag on, no token | `200` |
| T-11 | Flag on, open `Pending` + `Confirmed` orders, owner changes currency | `200` — open orders do not block (ADR-0002 §3.1) |
| T-12 | `tma-redirect` known active slug | `200 { found:true, shopName, miniAppUrl:"https://t.me/{bot}/{short}?startapp=shop_{slug}" }` |
| T-13 | `tma-redirect` unknown slug / inactive slug / `ab` / 41-char slug | `200 found:false`, `shopName` and `miniAppUrl` null, identical bodies apart from the echoed slug |
| T-14 | `tma-redirect` missing `shopSlug` | `400 invalid_shop_slug` |
| T-15 | `tma-redirect` response body inspection | contains no product/price/category/order key (assert the exact key set `{ shopSlug, shopName, miniAppUrl, found }`) |
| T-16 | Product read by GUID, by 22-char `shortId`, and by a 21-char/23-char/`../`-style token | first two `200` with identical bodies; the rest `404 product_not_found` |
| T-17 | Product read of tenant A's short id using tenant B's slug | `404 product_not_found` |
| T-18 | `TenantSummary`/`MerchantShopDto`/`StorefrontShopDto` with bot config set | `miniAppUrl` non-null, exact format, `startapp=shop_{slug}` |
| T-19 | Same three DTOs with bot config empty | `miniAppUrl` null, `200` (no 500, no half-built URL) |
| T-20 | `ProductDto`/`StorefrontProductDetailDto` for a 32-char slug and a 40-char slug | `miniAppProductUrl` non-null (and ≤ 64-char `startapp`) / `null` — **superseded by §8 (A1)**: both are non-null and fit 512 characters |

**Critical path:** open Mini App from bot button → `start_param` parsed → product detail renders by short id → add to cart → checkout, with the gate on throughout.

---

## 6. Consequences

**Positive**
- One authoritative gate, deny-by-default, that survives adding endpoints.
- Product deep links fit Telegram's 64-char budget by construction, with the arithmetic checked rather than assumed.
- `tma-redirect` gives a cheap, non-leaking "does this shop exist" answer that a link-preview bot can use without a token.

**Negative / accepted costs**
- The storefront is no longer indexable/browsable outside Telegram. Explicit product decision.
- Every storefront read now costs one JWT validation. Negligible (`HS256`, in-process), and the merchant panel already paid it.
- `TELEGRAM_BOT_USERNAME` and `TELEGRAM_MINIAPP_SHORT_NAME` become required production configuration; missing values degrade links to `null` rather than crashing (fail-closed, visible in the UI as "no link").

**Technical debt**

| Id | Debt | Revisit |
|---|---|---|
| TD-5 | `/files/**` is exempt and unauthenticated: anyone with a path can fetch an uploaded image | v0.3 — signed URLs or a token-scoped proxy |
| TD-6 | No `startapp` analytics (which links are opened) | out of scope; `tma-redirect` is the natural hook if it is ever wanted |
| TD-7 | Shop links are produced per request; no caching of `bot/short` config validation | not worth caching at this scale |
| TD-8 | The browser fallback is one screen, not a designed experience | v0.2.5 UI/UX scope (explicitly deferred) |

## 7. Open questions

| Id | Question | Owner | Default if unanswered |
|---|---|---|---|
| Q-T1 | Should `tma-redirect` be rate-limited per IP to blunt slug enumeration? | owner / `qasec` | No for v0.2.1; a slug is already public in every shared link. Revisit if logs show scanning |
| Q-T2 | Should the merchant panel expose a QR code for the shop link? | owner | No — v0.2.5 |
| Q-T3 | Do we need a `startapp` value for the merchant panel itself (e.g. `panel`)? | owner | No — no start param routes to `/merchant` already |

---

## 8. Amendment A1 — `startapp` budget corrected to 512 characters (2026-12-03)

**Trigger.** A live Telegram share test produced the message via `@Tlgrm_CRM_bot` for a shop
(`kind='shop'`) but fell back to a raw link for a product. The product payload
`shop_dsadasadca__p_t6qXPfQRUUmFhRNO6ava4w` is 41 characters — legal, but rejected by the
32-character slug ceiling of §3.3, so `BuildProductLink` returned `null` and
`POST /api/v1/telegram/prepared-share` answered `503 share_unavailable`.

**Correction.** Telegram documents **512 characters** (`[A-Za-z0-9_-]`) for the Mini App
`startapp` query parameter; the 64-character cap quoted in §1/§2/§3.3 belongs to the legacy
`start` referral payload. What this ADR fixes is the *shape* of the payload
(`shop_{slug}` / `shop_{slug}__p_{22-char-token}`), not a 64-character ceiling.

**Live rule (supersedes §3.3's bound and `T-20`'s second half):**

| Item | Value |
|---|---|
| `MiniAppLinkBuilder.MaxStartAppLength` | `512` |
| `MiniAppLinkBuilder.MaxProductLinkSlugLength` | `512 - 5 - 4 - 22 = 481` (derived from the constants, not hardcoded) |
| Legal slug range | unchanged: `3..40` (`IsValidSlug`, `CK_Tenants_Slug`) |
| Longest possible product payload | `31 + 40 = 71` characters — well inside the cap |
| `miniAppProductUrl` | non-null for **every** legal slug; `null` only when the bot username or Mini App short name is unusable |
| `503 share_unavailable` | still the answer when the link genuinely cannot be built (unusable configuration, Bot API failure) — never a shop-link substitute |

`T-20` becomes: a 32-char and a 40-char slug both yield a non-null `miniAppProductUrl` whose
`startapp` fits 512 characters.

**Client-side entry parser aligned.** `frontend/src/shared/lib/telegram.ts` no longer flattens a
`shop_{slug}__p_{token}` payload to the storefront above 32 slug characters
(`PRODUCT_LINK_MAX_SLUG_LENGTH` removed). The `START_PARAM_PATTERN` slug group (`{3,40}`) remains
the only legality bound; raising the backend ceiling in one place while the client dropped the token
would have produced links that render as a product share but open the shop.


**Kept from the original design.** The 22-character `Base64Url(Guid)` short id, server-side
token encoding, the single composition point (`MiniAppLinkBuilder`), and the fail-closed
behaviour stay exactly as decided. Only the numeric ceiling changes.

