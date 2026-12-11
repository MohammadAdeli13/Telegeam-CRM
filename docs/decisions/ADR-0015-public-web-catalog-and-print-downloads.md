# ADR-0015 — Capability-URL print downloads + opt-in public web catalog

- **Status:** Accepted (design only; implementation owned by LANE-B / LANE-F1 / LANE-F2)
- **Date (UTC):** 2026-12-11
- **Wave:** v0.3.5-a — public web catalog + v0.3.0-c live-test fixes
- **Design input:** `docs/requests/v0.3.5-a-public-catalog-and-c-fixes.md`
- **Supersedes:** nothing. **Does not touch the bundle ceilings** (see §5).
- **Related:** ADR-0003 (TMA-only entry routing), ADR-0014 (current ceilings), ADR-0002 (currency snapshot)

---

## 1. Context (verified in the repository, not assumed)

| Fact | Evidence |
| --- | --- |
| The Mini App gate is deny-by-default over an exempt-prefix list; `/api/v1/public` is **already** on it | `backend/src/TelegramCrm.Api/Infrastructure/TmaOnlyEnforcementMiddleware.cs:28-40` |
| No `IMemoryCache` is registered or used anywhere in the backend today | `grep -rn "IMemoryCache\|AddMemoryCache" backend/src` → 0 hits |
| `Tenant` has no public-catalog flag | `backend/src/TelegramCrm.Domain/Entities/Tenant.cs:1-63` |
| Invoice/label HTML is rendered **only in the frontend** | `frontend/src/features/merchant/print/print-document.ts` (14,795 B, `buildPrintDocument`, `escapeHtml`, `@media print`) + `print-client.ts` (`downloadPrintFile` builds a `Blob` + `<a download>`) — there is no C# renderer |
| The SPA storefront routes are static-host routes, not API routes | `infrastructure/docker/web-nginx.conf:42` `try_files $uri $uri/ /index.html`; only `location /share/` proxies to the API (`infrastructure/docker/nginx.conf:68`) |
| JWT lives in `sessionStorage` | `frontend/src/shared/api/session.ts:42,68` — so any script that executes on the app origin can read it |
| `/share/s/{slug}` is a server-rendered OG page | `backend/src/TelegramCrm.Api/Endpoints/SharePageEndpoints.cs:17-53`, crawler branch `IsTelegramCrawler` |
| Live ceilings | `frontend/scripts/check-bundle-budget.mjs:41-49` → `ENTRY_MAX 130000`, `TOTAL_JS_MAX 378000` (raised 2026-12-11 by **ADR-0016**; it was 372000 when this ADR was written), `CSS_MAX 10496` |

Two root causes drive this ADR:

1. **`blob:`/`data:` downloads are refused by the Telegram Android/iOS WebView.** The document must be fetched by URL, and Telegram's `WebApp.downloadFile` / `openLink` cannot attach an `Authorization` header — so an authenticated re-download endpoint cannot be the transport.
2. **A public catalog needs a read-only door through a deny-by-default gate**, and that door must not be a prefix (a prefix would also open future `/storefront` writes).

---

## 2. Decision A — print document transport: capability URL in `IMemoryCache`

### 2.1 What is stored, and by whom it is rendered

**The backend renders the document from tenant-scoped print data; the cache only holds the resulting bytes for five minutes.**

`POST /merchant/orders/print-document` receives `orderIds` + `docType` + `paperSize` + `lang`, loads `OrderPrintDataDto` through the existing `OrderPrintDataService` (the same tenant-isolated path the live preview uses) and renders a standalone HTML file with `OrderPrintDocumentRenderer`, a C# port of `frontend/src/features/merchant/print/print-document.ts`.

Why server-side (orchestrator decision, overriding the architect's upload variant): the capability URL is served from the application origin, which keeps the merchant JWT in `sessionStorage`. Accepting caller-supplied HTML there turns the endpoint into an arbitrary-content host on that origin and makes stored XSS a matter of one header regression; `CSP: sandbox` mitigates but is not a substitute for not storing untrusted markup. It also matches the intake contract (`orderIds` in, file out). The TS renderer stays for the live on-screen preview, and parity is pinned by a golden-file test rather than trust.

Endpoint pair:

| Route | Auth | Purpose |
| --- | --- | --- |
| `POST /api/v1/merchant/orders/print-document` | `Merchant` policy **and** TMA gate (unchanged) | Validate + store, return capability URL |
| `GET /api/v1/public/print-downloads/{token}` | none (token is the capability) | Stream the document with attachment headers |

Full request/response contract: `docs/requests/v0.3.5-a-plan.md` appendix A.

**Middleware exemption rule (correction to the intake).** No edit to `TmaOnlyEnforcementMiddleware` is required for the download: `/api/v1/public` is already an exempt prefix, so `GET /api/v1/public/print-downloads/{token}` is reachable without a Telegram token by construction. The **write** half stays under `/api/v1/merchant/orders/print-document`, which matches no exempt prefix and therefore remains gated. The existing exemption list is not widened — the rule for this wave is: *capability URLs live under `/api/v1/public/print-downloads/` and nowhere else.*

### 2.2 Token and cache design

| Property | Decision |
| --- | --- |
| Token | 32 CSPRNG bytes (`RandomNumberGenerator.Fill`) → base64url, 43 chars |
| Pre-lookup validation | `^[A-Za-z0-9_-]{43}$`; anything else answers **404 without touching the cache** (no oracle, no allocation) |
| TTL | absolute 5 minutes (`AbsoluteExpirationRelativeToNow`), never sliding |
| Storage | `IMemoryCache` with a **byte `SizeLimit`** of 64 MiB (entries `SetSize(htmlUtf8Bytes)`), so one oversized flood cannot balloon memory |
| Per-document cap | 1,048,576 B UTF-8 → `422 print_document_too_large` |
| Per-tenant cap | 5 concurrently live documents; a 6th **evicts the tenant's oldest** (never an error — the merchant already sees the newest link) |
| Global cap | 200 live tokens; oldest evicted, plus the 64 MiB size limit as the hard backstop |
| Eviction | explicit `Remove` on tenant overflow, on expiry, and on process restart (restart = 404, which is correct for a 5-minute URL) |
| Ownership of the cache | singleton `PrintDocumentStore` (interface in `TelegramCrm.Application`, impl in `TelegramCrm.Infrastructure`) — the endpoint never reasons about cache keys |

> **Constraint created by `SizeLimit`:** once `AddMemoryCache(o => o.SizeLimit = …)` is registered, *every* future cache entry must call `SetSize`, or the write throws. Recorded in the plan's risk list so a later wave does not "add a cache" and inherit a runtime exception.

### 2.3 Response hardening (this is the security boundary)

Any HTML served from the app origin is a boundary: that origin holds the merchant JWT in `sessionStorage`, and a single escaping bug in the renderer would turn a customer note into script. Server-side rendering shrinks the surface (no caller markup is ever stored) but does not remove it, so the response is neutralised by headers, all of which are asserted by integration test:

```
Content-Type: text/html; charset=utf-8
Content-Disposition: attachment; filename="…"; filename*=UTF-8''…
Content-Security-Policy: sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'
Cache-Control: no-store, max-age=0
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

`sandbox` **without** `allow-scripts` gives the document an opaque origin with JavaScript disabled at the browser level, independent of what the merchant (or a customer note injected into the merchant's browser) put in the bytes. `default-src 'none'` forbids subresource loads except the logo image (`https:`/`data:`), which is the only thing the print layout needs. `attachment` means the normal path never renders in a tab at all.

### 2.4 Rejected options

| Option | Why rejected |
| --- | --- |
| **Authenticated re-download** (`GET /merchant/orders/{id}/document` with Bearer) | The defect being fixed is exactly that the WebView and `WebApp.downloadFile` cannot send an `Authorization` header. Solves nothing. |
| **`blob:` / `data:` URL** (today's behaviour) | This *is* the reported bug on Telegram Android/iOS. |
| **Client renders and uploads the HTML** (the architect's alternative) | Turns a merchant endpoint into arbitrary-content hosting on the origin that holds the JWT, makes stored XSS one header regression away, and contradicts the intake's explicit server-generation contract. Rejected; the drift risk it avoided (two renderers) is handled by a golden-file parity test. |
| **Frontend builds the `downloadUrl` itself** | A client-composed capability is a forgeable capability. The URL is server-built from `PublicBaseUrlResolver` so it is always absolute HTTPS and always unguessable. |
| **Persist documents to disk / object storage** | 5-minute lifetime does not merit an fsync, a cleanup job, or a tenancy-scoped path. Cache = TTL = no garbage. |

---

## 3. Decision B — public web catalog gating

### 3.1 Data

`Tenant.AllowPublicWebCatalog : bool`, default `false`, not nullable, **strictly opt-in**. Migration `AddAllowPublicWebCatalog` (hand-authored if `dotnet ef` is unavailable, per `AGENTS.md`), verified on PostgreSQL 16 applied twice with the second run a no-op. Existing rows take the `false` default → every shop keeps today's TMA-only behaviour after deploy. That ordering is deliberate: the flag ships dark.

### 3.2 Where the gate lives (correction to the intake)

The intake lists the SPA routes under `TmaOnlyEnforcementMiddleware`. They never reach it: `/s/**` is served by the static web host (`web-nginx.conf:42`). The gate therefore has **two halves**, and both must agree:

| Half | File | Rule |
| --- | --- | --- |
| API | `backend/src/TelegramCrm.Api/Infrastructure/TmaOnlyEnforcementMiddleware.cs` | 4 storefront GETs allowed without a Telegram principal **iff** the shop is active and opted in |
| SPA | `frontend/src/app/TmaOnlyGate.tsx` (+ `frontend/src/app/tma-entry.ts`) | `/merchant/**` keeps today's block; `/s/**` mounts and lets the storefront itself decide |

### 3.3 Policy table — `APP_ENFORCE_TMA_ONLY=true`

`TMA` = request carries a Telegram-issued principal (`authMethod=tma`). `flag` = the target shop's `AllowPublicWebCatalog` **and** `IsActive`.

| Request | TMA | flag=true | flag=false |
| --- | --- | --- | --- |
| `GET /api/v1/storefront/{slug}` | ✔ | **allow** | 401 `telegram_auth_required` |
| `GET /api/v1/storefront/{slug}/categories` | ✔ | **allow** | 401 |
| `GET /api/v1/storefront/{slug}/products` | ✔ | **allow** | 401 |
| `GET /api/v1/storefront/{slug}/products/{id}` | ✔ | **allow** | 401 |
| `GET /api/v1/storefront/{slug}/shipping-methods` | ✔ | 401 | 401 |
| `GET /api/v1/storefront/{slug}/addresses` · `/orders` · `/cart/**` | ✔ | 401 | 401 |
| `POST /api/v1/storefront/{slug}/cart/**` · `/orders` · `/addresses` | ✔ | 401 | 401 |
| any `POST/PATCH/PUT/DELETE /api/v1/merchant/**` | ✔ | 401 | 401 |
| `GET /api/v1/public/**` (incl. `print-downloads/{token}`) | n/a | allow (pre-existing exemption) | allow |
| `GET /share/s/{slug}` | n/a | allow (pre-existing exemption) | allow |
| SPA `GET /s/{slug}` · `/s/{slug}/products/{id}` · `/s/{slug}/about` | n/a (static host) | render | `OpenInTelegramPage` |
| SPA `/s/{slug}/cart` · `/s/{slug}/orders` | n/a | redirect to Telegram app | `OpenInTelegramPage` |
| SPA `/merchant/**` | — | `OpenInTelegramPage` | `OpenInTelegramPage` |

With `APP_ENFORCE_TMA_ONLY=false` (local/E2E) the middleware is inert and the frontend gate is off — unchanged behaviour; the catalog works everywhere.

**Why writes stay blocked, in one sentence:** the exemption is an *exact path + method* allow-list, never a prefix, so an endpoint added later under `/api/v1/storefront/{slug}/cart` or `/orders` is denied by default and cannot inherit the catalog's door.

### 3.4 How tenant isolation is preserved

1. The flag is resolved **from the slug in the path** (`{shopSlug}`), scoped to that shop; there is no tenant header, claim, or body field involved.
2. The lookup is cached: `IMemoryCache` key `public-catalog:{slug}` → `{ allow, expiresAt }`, 60 s TTL. Fail-closed: any resolver error, timeout or missing row → *deny* (401), so a cache/DB outage degrades to today's behaviour, never to an open door. A flag flip can therefore take up to 60 s to propagate — accepted and documented (the settings UI copy must not promise instant effect).
3. `StorefrontTenantFilter` (`backend/src/TelegramCrm.Api/Infrastructure/StorefrontTenantFilter.cs`) is unchanged and still resolves the tenant for every storefront request; cross-tenant ids keep answering **404** (masked), as they do inside the Mini App.
4. The four allowed GETs return `StorefrontShopDto` / `StorefrontCategoryDto` / `StorefrontProductSummaryDto` / `StorefrontProductDetailDto` — verified by inspection to carry no `CostPrice`, no customer identity, and no order data. Nothing else becomes reachable, so "public web mode exposes no confidential data" is a structural property, not a review checklist item.
5. Public-mode requests carry no JWT, so `Merchant`-policy endpoints answer 401 before any handler runs.

### 3.5 `/share/s/{slug}` — one URL, two audiences

Unchanged for the Telegram crawler (full OG tags incl. the logo via `IPublicMediaUrlBuilder`). For a browser visitor of an opted-in shop the page adds a direct `→ /s/{slug}` link next to "open in Telegram"; for an opted-out shop the page is byte-identical to today. `ShopPreparedShareDto` gains `webCatalogUrl` (absolute, `null` when the flag is off) so `ShopShareDialog` can show the copy button beside the Telegram link without composing a URL client-side.

---

## 4. Decision C — frontend behaviour matrix

`TMA` = `isInsideTelegram()` (`frontend/src/shared/lib/telegram.ts:343`) returns true.

| Surface | In Telegram | Browser, flag=true | Browser, flag=false |
| --- | --- | --- | --- |
| Catalog `/s/{slug}` | today | full render + slim "order in Telegram" bar | `OpenInTelegramPage` |
| Search / filters / sort | today | identical (same lazy chunks) | — |
| PDP `/s/{slug}/products/{id}` | today | full render; primary CTA = **order in Telegram** (`buildProductMiniAppLink`) | `OpenInTelegramPage` |
| About `/s/{slug}/about` | today | allowed (static content, no auth) | `OpenInTelegramPage` |
| Product card CTA | add-to-cart | "order in Telegram" `→ t.me/...?startapp=shop_{slug}_p_{productId}` built by `tma-entry.ts`, never a literal | — |
| Add-to-cart (local cart) | today | **not offered** (would write to a cart with no identity) | — |
| Cart page | today | does not mount; nav item opens the shop in Telegram | `OpenInTelegramPage` |
| My orders | today | does not mount; nav item opens Telegram | `OpenInTelegramPage` |
| Bottom nav (mobile) | 4 tabs | 3 tabs (shop / about / order-in-Telegram); cart+orders collapse into one "open in Telegram" control with the cart badge hidden | n/a |
| Desktop nav | today | same rule as mobile | n/a |
| Theme | Telegram theme | system/branded theme (existing `ThemeProvider`; **still no `localStorage` write on automatic mount**) | n/a |
| Print/download | unchanged | unchanged (merchant surface) | unchanged |

Rule of thumb for the lanes: **in browser mode no storefront query that needs `initData` may fire.** The nav and CTAs are inert links, not disabled buttons, so the visitor understands where the buy action lives.

---

## 5. Decision D — lazy chunk for the 515-row dataset + combobox placement

### 5.1 Measured size (not estimated)

The cleaned DST (`~/AgentVault/inbox/ir-locations/{provinces,counties}.clean.json`, 31 + 484 rows) was compressed into the compact module shape `[id, name]` / `[name, provinceIndex]` and measured with the same `gzip -9` the budget gate uses:

| Shape | Raw B | gzip -9 B |
| --- | --- | --- |
| Pretty JSON as shipped (3,428 + 51,741) | 55,169 | — |
| **Compact TS module (`iran-locations.ts`)** | **10,093** | **3,354** |

Persian text compresses badly (~33 %), so 3,354 B is the number to reserve — the intake's fear of a "heavy" dataset does not materialise, but it is still 9.4× the entry headroom (356 B) and therefore must never be eagerly imported.

### 5.2 Chunk strategy

| Decision | Value |
| --- | --- |
| Module | `frontend/src/shared/data/iran-locations.ts` (directory does not exist yet — created by LANE-F1) |
| Shape | `export const PROVINCES: readonly (readonly [number, string])[]` and `COUNTIES: readonly (readonly [string, number])[]` — tuples, no objects, no nested arrays per province |
| Load | one `await import('@/shared/data/iran-locations')` inside the combobox's *first open*, never at module top level, never from `main.tsx`, router or a layout |
| Chunk name | Vite derives it from the module: `iran-locations-<hash>.js`; no `manualChunks` entry |
| Loading UX | list shows a 2-row skeleton while the chunk arrives (the promise is cached in a module-level singleton, so it resolves once per session) |
| Budget allocation | 3,600 B of the 8,186 B total-JS headroom (3,354 measured + 246 for the loader guard) |

### 5.3 Combobox placement: `shared/ui`, not `features/`

`SearchableCombobox` is used by **two different features** (`features/storefront/CustomerAddressModal`, `features/merchant/OrderFilterSheet`), so it belongs in `frontend/src/shared/ui/searchable-combobox.tsx`.

It is safe for the entry chunk because `frontend/src/shared/ui/` has **no barrel `index.ts`** (verified: every consumer imports the file directly), so adding a file there adds nothing to the entry graph. The rule for LANE-F1 is explicit: *the combobox may be imported only by lazily-loaded page modules, and it must not be re-exported from any module reachable from `main.tsx`.*

---

## 6. Consequences

**Positive.** Downloads work in every Telegram client without an auth header; the capability is unguessable, tenant-noted, size-capped and expires in 5 minutes with no cleanup job. Public catalog mode is opt-in, per-shop, read-only, and its blast radius is four GET endpoints plus three static routes. **The design needs no ceiling change; the wave's *measured* tree did:** total JS landed 3,734 B over the 372,000 B cap and `ADR-0016` raised **only** that ceiling to 378,000 B. Entry stayed at 130,000 B — its 268 B overshoot was copy and was fixed by moving eight error leaves into the lazy `i18n-v035a` bundle.

**Negative / accepted debt.**
1. **Preview and downloaded file remain the same HTML bytes** (single renderer, same `buildPrintDocument` output) — but the *transport* is now: render → POST → GET. If the POST fails the merchant still has preview + `window.print()`, so the surface degrades rather than breaks.
2. **Up to 60 s propagation** for a flag flip because of the per-slug cache. Documented in the settings copy; acceptable for a marketing toggle.
3. **`SizeLimit` on the shared `IMemoryCache`** means any future cache entry must call `SetSize` — a footgun recorded here and in `TASKS.md`.
4. **`SessionStorage` JWT** is why the CSP `sandbox` header is mandatory, not optional. A future change that drops that header silently re-opens a stored-XSS path; the integration test asserting the header is the guard.
5. The storefront nav is now conditional on `isInsideTelegram() && allowPublicWebCatalog`; the existing `storefront-layout.test.tsx` and `tma-gate.test.tsx` assertions about "always 4 tabs" must be updated in the same commit (named in the plan).
6. **No `@media print` CSS growth is charged to the app stylesheet** — the print stylesheet lives inside the generated document string, not in Tailwind's output. CSS headroom (704 B) is therefore spent only on the web-mode banner and the combobox listbox.

---

## 7. Open questions (owner decisions, non-blocking)

| ID | Question | Default assumed by the plan |
| --- | --- | --- |
| Q1 | Should `allowPublicWebCatalog` be owner-only (like currency change) or any member? | Any member, consistent with `RequireOrderApproval` / `ShowStockCount`. |
| Q2 | Must the web catalog force the shop's `DefaultLanguage`, or follow the visitor's `?lang`? | Follow the existing storefront language resolution; no new mechanism. |
| Q3 | Should bot-invite-based rate limiting apply to the public catalog GETs? | No new limiter this wave; the 60 s slug cache keeps the DB cost flat. |
