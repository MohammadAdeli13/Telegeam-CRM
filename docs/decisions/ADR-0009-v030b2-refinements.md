# ADR-0009 — v0.3.0-b2 refinements: typed specifications, visible discounts, channel publishing, QR download, currency-change hardening

- **Status:** accepted; implementation complete. Final gate evidence recorded in `STATUS.md`
  (2026-12-08T16:10Z): format clean, Release build 0 warnings, Unit 538/538 + Integration 306/306 on
  real PostgreSQL 16 with 0 skips, contracts regenerated twice byte-stable, frontend typecheck/lint/
  tokens + 1371 tests green, bundle ratified at ENTRY 128,000 / TOTAL JS 329,000 / CSS 9,728 B
  (measured 125,363 / 325,883 / 9,052), full-stack E2E 7/7 on the rebuilt local compose stack.
  Browser cases that cannot run in this environment (live Telegram send) are documented, with their
  logic covered by stubbed-transport unit tests + PG integration tests.
- **Date:** 2026-12-08
- **Branch:** `feat/v0.3.0-b2-refinements` (from `origin/main` after PR #42)
- **Contract:** `docs/requests/v0.3.0-b2-refinements.md`
- **Supersedes/extends:** ADR-0002 §3.6–3.7 (currency), ADR-0007/0008 §4–5 (discount, QR, channel post), ADR-0004 (UI system)

## 1. Context

The v0.3.0-b panel shipped bulk discounts and a server-rendered QR/prepared post, but the visible
behaviour does not match the product: a bulk discount lowers `Price` while the storefront still
reads only `CompareAtPrice`, so no strike-through or badge appears; the QR download hands a
`blob:` URL to `WebApp.downloadFile`, which cannot fetch it; the prepared post is text-only and
cannot reach a channel; category templates are flat string keys with no inheritance, order or type;
and the Toman→Rial wizard aborts with the generic «ارتباط برقرار نشد». Two layout defects remain
from wave 10 (KPI cards, order-detail truncation) and the percent range is capped at 90.

Verified repo facts (recon, branch tip `5d7c276`, PR #42 base):

- `Product.CompareAtPrice` + `CK_Products_CompareAtPrice ("CompareAtPrice" IS NULL OR "CompareAtPrice" > "Price")`;
  `Product.DiscountBasePrice` exists, is written by `BulkDiscountService` only, and is **never**
  converted by `CurrencyChangeService` (it converts `Price` and `CostPrice` only).
- `CurrencyChangeService.ChangeAsync` tracked-saves every product; any check-constraint violation
  aborts the transaction, surfaces as a 500 ProblemDetails with a generic code, and the wizard's
  `handleApiError` falls through to `app.errorGeneric` = «ارتباط برقرار نشد. یک بار دیگر امتحان کنید.».
  Toman→Rial multiplies `Price` ×10 while the legacy compare-at price stays unchanged, so a product
  whose stored compare-at price is no longer strictly greater than the converted price violates the
  constraint and aborts the whole batch (a sufficiently large compare-at price stays valid). **Root
  cause identified — conditional on the row's compare-at value, not on "every product".**
- `Category.SpecificationTemplateJson` is `jsonb` holding `string[]`; `CategoryDto` exposes the
  own list only; the categories endpoint is paginated, so the client cannot reliably reconstruct
  the ancestor chain.
- `ProductSpecifications` stores `[{key,value}]`; storefront consumes it directly.
- `ITelegramBotSender` only sends text (`SendMessageAsync`) and a WebApp-button message; it has no
  photo/album upload and no chat-member lookup.
- QR routes are authenticated GETs returning SVG with `Content-Disposition: inline`; the client
  turns the blob into an object URL and passes that object URL to `downloadImage`.
- Bundle ceilings on the current tree: `ENTRY_MAX 128,000`, `TOTAL_JS_MAX 320,000`,
  `CSS_MAX 9,728`; the last ledger records total JS 319,820 B (180 B headroom).

## 2. Decisions

### 2.1 Specification definitions live in the existing `jsonb` column with a typed row shape

`Categories.SpecificationTemplateJson` becomes an ordered array of

```json
{ "key": "رنگ", "type": "choice", "options": ["قرمز", "آبی", "مشکی"] }
```

`type ∈ {text, choice}`; `options` is empty for `text`, 1..20 unique trimmed entries (1..64 chars)
for `choice`. Order is the array order — no separate ordinal column, no schema change for ordering.
Limits: ≤ 30 definitions per category, keys 1..64 chars, unique after trim (case-insensitive).

**Legacy read:** a JSON array whose first element is a string deserialises as `text` rows with no
options. New writes always emit the object shape. This keeps an old row readable even if the data
migration did not run (e.g. a restored dump).

**Migration (single EF migration `AddChannelAndTypedSpecifications`):**
1. `ALTER TABLE "Tenants" ADD "TelegramChannel" text NULL` (length 255, app-validated).
2. Rewrite legacy category templates with `jsonb` SQL:
   `jsonb_agg(jsonb_build_object('key', t.value, 'type', 'text', 'options', '[]'::jsonb) ORDER BY t.ord)`
    over `jsonb_array_elements_text(...) WITH ORDINALITY`, guarded by
   `jsonb_typeof(col) = 'array' AND jsonb_typeof(col->0) = 'string'`.
3. Down migration reverses the template shape to `string[]` and drops the column.

The migration is idempotent by predicate (already-object rows are untouched) and is proven by
applying it twice on PostgreSQL 16.

**Rejected:** a separate `SpecificationDefinition` table — 30 rows per category do not justify a
join, a repository and a second ordering column; product rows already travel as JSON.

### 2.2 Inheritance is resolved on the server into `effectiveSpecificationTemplate`

`CategoryService` walks `ParentCategoryId` up to the root (depth is ≤ 3, and a cycle guard stops a
corrupt chain at 8 hops), concatenating definitions **root → parent → own**. Duplicate keys
(case-insensitive, trimmed) collapse: the **nearest** definition (child over ancestor) supplies
`type`/`options`, while the key keeps the position of its **first** (ancestor) occurrence — the
inherited set reads stably and a child can retype an inherited key without moving it.

`CategoryDto.SpecificationTemplate` stays the merchant-editable own rows.
`CategoryDto.EffectiveSpecificationTemplate` is the merged read-only list. The product form seeds
from the effective list, so it never needs the (paginated) ancestor pages.

**Rejected:** client-side merging from `parentCategoryId` — the categories endpoint pages at 100,
so a deep tree silently loses ancestors and the form would show a different set than the server.

### 2.3 Product specification rows gain an optional `values` array

`ProductSpecificationsJson` rows become `{key, value, values?}`:

- `text` row: `value` holds the string; `values` absent.
- `choice` row: `values` holds 1..n selected options; `value` is the display join («قرمز، آبی»)
  computed on serialisation so every legacy consumer (storefront, channel caption, tests) keeps
  rendering. `values` ⊆ the effective definition's options; unknown options are rejected with
  `spec_option_invalid`; a choice row with zero selections is treated like an empty suggestion
  (omitted on save), never a validation error.

`ProductSpecificationDto` gains `IReadOnlyList<string>? Values` (appended, nullable). Order is
preserved exactly as the merchant arranged it (drag & drop sends the array in display order).

### 2.4 The displayed strike price is derived, never dual-written

`BulkDiscountService` keeps its design (base captured in `DiscountBasePrice`, `Price` lowered,
`clear` restores and nulls the base). What changes is the **read** side:

- Merchant and storefront projections publish `CompareAtPrice = DiscountBasePrice ?? CompareAtPrice`
  **only when it is strictly greater than `Price`**; otherwise `null`.
- The panel row keeps `discountBasePrice` for its «حذف تخفیف» affordance and computes the badge
  percent from it.
- The product form no longer writes `CompareAtPrice` (FR-5). Legacy values stay in the column and
  are still shown when no bulk discount exists; a bulk apply that would raise the price above a
  legacy compare-at price still skips with `price_not_below_base` (constraint preserved).

This makes the storefront card/PDP code that already renders `compareAtPrice` + `discountBadge`
work without a second code path, and satisfies "after removing the discount the old price is the
normal price" because the base is restored into `Price` and the derived strike disappears.

**Rejected:** writing `CompareAtPrice` inside the bulk service. It would overwrite a merchandising
value the feature explicitly promised never to touch (ADR-0008 §4) and make `clear` unable to
distinguish "restore" from "leave a manual sale price".

### 2.5 Percent range 1..100 and a dedicated fixed-over-price reason

`BulkDiscountLimits.MaxPercent = 100`; `discount-rules.ts` mirrors it. A 100 % discount computes a
zero price, which is impossible (`CK_Products_Price`), so it stays a per-row skip.

Fixed mode gains `ReasonFixedExceedsPrice = "fixed_discount_exceeds_price"` when the computed
price would be ≤ 0 (amount ≥ base price). It is a report row, not a request error, and the panel
renders its own destructive copy. `price_not_below_base` keeps its percent/compare-at meaning.

### 2.6 Channel publishing is one service, one column, honest failures

- `Tenant.TelegramChannel` stores a canonical `@name` or numeric `-100…` channel id.
  `MerchantShopService` uses `TelegramChannelSetting.Normalize` to accept those forms and
  `https://t.me/name` / `t.me/name`; invalid shapes are rejected at save (`channel_invalid`).
  An omitted PATCH member means unchanged; explicit `null` or empty clears it. This avoids
  silently clearing the channel when another profile setting is saved.
- `MerchantShareService.SendToChannelAsync` owns publication through
  `ITelegramBotSender.SendChannelPostAsync`: `sendMediaGroup` with up to 10 uploaded photos,
  otherwise `sendPhoto`, otherwise `sendMessage`. No extra channel service or preflight
  `GetChatMember` call is required: the actual Bot API send verdict is authoritative and avoids
  a time-of-check/time-of-use permission race.
- **Complete-content requirement (owner continuation):** a media caption cannot exceed 1024
  characters, and one text message cannot exceed 4096. Keep a concise HTML-escaped media caption
  with the direct link; when the full post exceeds it, send the complete text in bounded follow-up
  messages. Do not silently drop description/specifications to satisfy the platform limit. Split
  without breaking surrogate pairs or HTML entities, preserve every selected option and all product
  images (up to the product/album limit of 10), and report partial-send failures honestly. Real
  transport tests must prove content preservation; the dialog also renders the complete post.
- Images are local `/files/...`; the bot must **upload bytes** (`InputFileStream`), never a relative
  URL. `IFileStorageService` gains an additive `Task<Stream?> OpenReadAsync(Guid tenantId, string
  storagePath, CancellationToken)` implemented by `LocalFileStorageService` (tenant-prefix check,
  missing file → `null`) and by the two unit-test stubs. `Telegram.Bot 22.0.0` (installed) provides
  `SendPhoto`, `SendMediaGroup`, `InputFileStream` and `GetChatMember`; use its v22 signatures.
  Missing files degrade to the next mode and the result carries `mediaCount` so the UI can say what
  was sent.
- Bot API failures map: `403`/`chat not found` → `channel_permission_denied` or `channel_invalid`;
  transport/timeout → `channel_send_failed` (502). The merchant sees localized copy plus a
  `data-error-detail`, never the raw Bot API sentence.
- `ITelegramBotSender` adds `SendChannelPostAsync` and uses the existing transport abstraction
  for photo/album/text publication; tests replace it with an in-memory spy plus stubbed HTTP
  transport tests. The spy asserts chat id, escaped caption, media bytes/count and follow-up text.
  No token may appear in logs; the production client owns its transport and error mapping omits
  upstream request URLs.

**Rejected:** a client-side channel post via `t.me/<channel>` (no bot API, cannot attach local
images); a per-product channel column (one shop channel is the product decision).

### 2.7 QR is a public artifact with a real PNG and attachment semantics

- `QrCodePng` renders the same module matrix as `QrCodeSvg` into an 8-bit greyscale PNG using
  `System.IO.Compression` + a CRC32 table — zero new packages, no native imaging dependency.
- New public routes under the already-exempt `/api/v1/public`:
  `GET /public/shops/{slug}/qr.{svg|png}` and
  `GET /public/shops/{slug}/products/{shortId}/qr.{svg|png}`.
  A new `PublicQrService` resolves the active shop by slug, then (for the product route) the active,
  storefront-visible product by `ProductShortId` using `StorefrontCategoryVisibility`; anything else
  is a masked `404` with no name/price leak. `PublicEndpoints` only maps the routes; the resolution
  and masking live in that service so they are unit-testable. The QR payload is the same public deep
  link the existing authenticated route encodes.
- `?download=1` sets `Content-Disposition: attachment; filename="<shop|product>-<slug>-qr.png"` and
  an immutable cache; without it the response is `inline` for `<img>`.
- The panel uses the absolute public URL for preview **and** download. No `blob:` reaches
  `downloadFile`; `downloadImage` keeps its bridge → anchor → `openLink` chain, but the bridge now
  receives an `https` URL it can actually fetch.

**Rejected:** a short-lived signed ticket on the authenticated route — extra mint endpoint, extra
state and a gate exemption for the same public bytes; a client-side canvas re-encode — SVG→PNG via
canvas is unavailable on some WebViews and costs bundle bytes.

### 2.8 Currency change converts every derived price and reports the real cause

- `Compute` also converts `CompareAtPrice` and `DiscountBasePrice` with the same plan and rounding.
  If a converted compare-at price is no longer strictly greater than the converted price, it is set
  to `null` (the sale is no longer representable); if the converted discount base is ≤ the new
  price, the discount is cleared (`base = null`) so the strike/badge cannot lie. This is recorded in
  the result's sample/rounded counters.
- `ChangeAsync` wraps persistence in a `catch (DbUpdateException)` that maps to
  `DomainException("currency_change_failed", …)` (422) instead of an unhandled 500 with a generic
  code. Unknown exceptions keep the middleware's 500 but the client no longer maps them to the
  generic sentence blindly.
- Frontend `handleApiError`: a non-ProblemDetails error (fetch rejection/timeout, no `status`, no
  `code`) maps to a dedicated `merchant.currencyWizard.networkError`; `currency_change_failed` maps
  to `merchant.currencyWizard.serverFailed`; both are added to `PROBLEM_CODE_KEYS`.
- Route order was verified (`/currency-change-preview` and `/change-currency` are static segments
  under the group; no `/{id}` route shadows them) — recorded so the hypothesis is closed, not left
  open.

### 2.9 Two-row KPI cards and sticky form footers

- KPI card: row 1 = icon frame + chevron; row 2 = `flex items-center justify-between gap-2` with
  the title (start, `min-w-0 truncate`) and the value (`shrink-0 tabular-nums`). Value stays the
  single blue moment.
- Form footers: one shared shape — a `sticky bottom-0` bar with `border-t`, card background,
  `px` matching the form, `pb-[max(env(safe-area-inset-bottom),0.5rem)]`, and a compact submit
  (`min-h-11`, `size="sm"`, retaining the 44px touch target on mobile and desktop). It is applied in `Panel` (product/category),
  `SettingsSection`'s save area and the details/shipping forms, so the behaviour is uniform.
  Content above gains bottom padding so the last field is never hidden.

### 2.10 Bundle budget is re-ratified for this wave

The v0.3.0-b bundle spent the last 7,688 B; total headroom was 180 B. This wave adds a product-post
dialog (images, specs, three actions), a typed spec table with multi-select, a pointer reorder hook,
channel settings copy, and discount badges — none of it removable without dropping a requested
feature. Measured on the final tree (`pnpm --dir frontend build` → `check-bundle-budget.mjs`,
`gzip -9`, 40 `.js` files) and ratified with the ADR-0007 §8 method (measurement + 3,000 B reserve,
only where the gate actually failed):

| Cap | Old | Measured | New | Headroom |
|---|---|---|---|---|
| `ENTRY_MAX` | 128,000 | 125,363 | **128,000 (unchanged)** | 2,637 B |
| `TOTAL_JS_MAX` | 320,000 | 325,883 | **329,000** | 3,117 B |
| `CSS_MAX` | 9,728 | 9,052 | **9,728 (unchanged)** | 676 B |

The change is one coherent edit, kept synchronised across the instrument set:
`frontend/scripts/check-bundle-budget.mjs` (`TOTAL_JS_MAX = 329000`),
`frontend/src/test/bundle-budget.test.ts` (pinned 329,000, entry/CSS pinned unchanged),
`docs/ui-reference/DESIGN_SPEC.md` §7, a new cap row appended to ADR-0007 §8 (prior caps never
rewritten) and the table above. No new npm dependency was added for DnD or QR.

## 3. Consequences

- Regenerated contract and `api.d.ts`; `contract-check` must pass byte-identically.
- Migration is additive + data-rewriting; apply twice on PostgreSQL 16 before the Gate-4 report.
- `CategoryDto` grows one list; the categories endpoint stays paginated and O(depth) per row.
- Public QR routes are anonymous but leak nothing beyond the already-public slug/short id.
- Channel posting is the first Bot API **upload** path; integration tests use the spy and assert
  payload shape, not the network.
- Currency conversion now has more invariants (`compareAt > price`, `base > price`); they are
  asserted in unit tests and in a PostgreSQL regression test for both directions (IRT→IRR, IRR→IRT).

## 6. Gate-1 review corrections (architect, 2026-12-08)

1. **Typed-template migration — SQL shape is feasible; the shape check is deliberately shallow.**
   Confirmed, no schema change needed: `CatalogConfigurations.cs:20-26` maps the property to `jsonb`,
   and `CK_Categories_SpecificationTemplate` only requires a JSON array with at most 30 elements; it
   accepts an array of definition objects (and does not validate their fields). An EF migration can
   add `Tenants.TelegramChannel` and execute the §2.1 `UPDATE` against `Categories` in the same migration;
   `jsonb_array_elements_text(... WITH ORDINALITY)` + ordered `jsonb_agg(jsonb_build_object(...))` is
   valid for legacy string arrays, and the first-element guard leaves empty/already-object arrays alone.
   See the actual prior add-column/check migration, `20261207153410_AddCategorySpecificationTemplate.cs:11-35`.
   Caveats: the predicate misclassifies a malformed mixed array beginning with a string as legacy and
   `jsonb_array_elements_text` would turn all of its elements into text; it only safely targets the
   current legacy `string[]` shape. EF's migration history—not the SQL predicate—prevents a migration
   from being applied twice. Down conversion to strings necessarily discards `type`/`options`; document
   that rollback data loss.

2. **Template type-change blast radius — current consumers are string-specific.**
   `CategorySpecificationTemplate.Errors/Serialize/Deserialize` accept and emit `string[]`
   (`CategorySpecificationTemplate.cs:11-65`); `CategoryService` calls those at create, patch and DTO
   projection (`CategoryService.cs:67,112-114,310`); request/response DTOs are `IReadOnlyList<string>`
   (`MerchantPanelDtos.cs:97-138`); create/update validators call `Errors` (`MerchantPanelValidators.cs:90-128`).
   Frontend editor/seed/validation also treats keys as strings (`MerchantProductsPage.tsx:1337,1373-1379,
   1448-1469,1821-1872`). Pinned callers needing contract updates include
   `CategorySpecificationTemplateTests.cs:10-87`, `V030a2TemplateTests.cs:19-74`, and
   `V030a2TemplateMigrationTests.cs:14-74`. `StorefrontService` does not currently consume
   `SpecificationTemplate`; it exposes categories without templates (`StorefrontService.cs:146-161`).
   Its product-specification consumer is a separate contract (see item 3).

3. **Product `values[]` is not backward-compatible by changing only the DTO.**
   `ProductSpecificationDto` is currently `(Key, Value)` and serializer writes only `{key,value}`;
   deserializer ignores any `values` property (`CatalogDtos.cs:13-18,43-65,72-112`). Merchant create/update
   persist via `ProductService.cs:166,266` and project via `:485`; merchant response/request DTOs use it at
   `MerchantPanelDtos.cs:151-189,205-218`. Storefront detail DTO uses the shared type
   (`StorefrontDtos.cs:138-152`) and `StorefrontService.GetProductAsync` deserializes at
   `StorefrontService.cs:339-352`; the frontend PDP reads/renders specification rows
   (`StorefrontProductDetailPage.tsx:227,662-671`), and the merchant editor maps/submits rows
   (`MerchantProductsPage.tsx:1821-1827,1913-1953`). Unit and integration pins are
   `ProductSpecSheetTests.cs:212-344,398-427` and `V030aProductSpecSheetTests.cs:204-245,403-450`.
   **Correction:** channel caption is not a current specification consumer: `MerchantShareService`
   selects only product id/name/price/primary image (`MerchantShareService.cs:117-133`) and builds caption
   from name/price/link only (`:138-159`); it has no `ProductSpecifications.Deserialize` call. Implement
   the requested specifications in channel post as a new consumer, not as preserved legacy rendering.

4. **Telegram API and file retrieval feasibility.**
   Installed NuGet package is `Telegram.Bot 22.0.0` (`~/.nuget/packages/telegram.bot/22.0.0`); its
   XML API surface contains `SendPhoto`/`SendPhotoAsync` (XML lines 6462-6484), `SendMediaGroup` and
   `SendMediaGroupAsync` (6666-6682), `InputFileStream` constructors (4851-4885), and
   `GetChatMember`/`GetChatMemberAsync` (7163-7172). Use the v22 API naming/signatures, not an assumed
   Async-only interface. However `IFileStorageService` only saves an incoming `Stream`, deletes and
   creates a public URL (`IFileStorageService.cs:8-21`); it exposes no read bytes/stream operation.
   The ADR's proposed upload cannot obtain local file bytes through this interface as written; specify
   an additive storage read contract or an explicitly bounded local-storage implementation path before
   backend work starts.

5. **Public QR exemption exists; QR resolution/masking implementation does not.**
   Confirmed: `TmaOnlyEnforcementMiddleware` exempts the segment-aware `/api/v1/public` prefix
   (`TmaOnlyEnforcementMiddleware.cs:25-34,57-65`), and `PublicEndpoints` maps the group anonymous
   (`PublicEndpoints.cs:13-25`). But that endpoint file currently maps only `/tma-redirect`; neither QR
   route exists (`PublicEndpoints.cs:19-25`). Existing helpers are `TmaRedirectService.ResolveAsync`
   (active shop-by-slug, unknown/inactive represented as `Found=false`, not a QR 404;
   `TmaRedirectService.cs:26-56`), `StorefrontTenantFilter` (active slug → tenant id for
   `/storefront/{shopSlug}`, `:12-42`), `ProductShortId.TryDecode` (`ProductShortId.cs:28-60`), and
   `StorefrontService.GetProductAsync` (GUID-or-short-id, active and visible product; masked
   `product_not_found`, `StorefrontService.cs:298-319`). No existing function combines public slug
   resolution, short-id lookup, active-shop/product checks and masked 404 for the proposed public QR
   routes. Add that resolution/masking path; exemption alone does not implement the routes.

6. **Currency root cause — condition is not “every compare-at product.”**
   Confirmed the invariant is `CompareAtPrice IS NULL OR CompareAtPrice > Price`
   (`CatalogConfigurations.cs:79-85`). `CurrencyChangeService.Compute` currently converts `Price` and
   `CostPrice` only (`CurrencyChangeService.cs:237-252`); writes update those fields only (`:161-174`).
   Thus IRT→IRR can violate `CK_Products_CompareAtPrice` when a non-null legacy compare-at price is
   not greater than the converted price (e.g. it lies between old and converted prices), but a
   sufficiently large compare-at price remains valid. Replace ADR §1 lines 27-28's “every product”
   claim with this conditional. `DiscountBasePrice` is also absent from `Compute` and its update tuple,
   so converting it is indeed missing (`CurrencyChangeService.cs:224-252,390-398`); it is not part of
   `CK_Products_CompareAtPrice`, but failure to convert/clear it leaves discount restore/base semantics
   inconsistent. The planned conversion/clear behavior in §2.8 is justified.

7. **Bundle ceiling: ratified, and the instrument set is synchronized.** `check-bundle-budget.mjs`
   now enforces ENTRY 128,000 B, TOTAL JS **329,000 B**, CSS 9,728 B (ADR-0009 §2.10 measured
   125,363 / 325,883 / 9,052 B; only the failing total was raised, by measurement + 3,117 B reserve).
   The instrument edits landed together: `frontend/scripts/check-bundle-budget.mjs`, pinned
   `frontend/src/test/bundle-budget.test.ts`, `docs/ui-reference/DESIGN_SPEC.md` §7 and the appended
   ADR-0007 §8 cap row (prior caps never rewritten). The historical `AGENTS.md` line remains stale by
   design (ADR-0007 §4 documents that drift) and is not the enforced value.

No request-document requirement contradicts the verified source in this scoped review; the request
remains unchanged.
