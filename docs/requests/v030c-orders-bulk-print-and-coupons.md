# v0.3.0-c — Order completion, bulk print, advanced coupons

**Branch:** `feat/v0.3.0-c-orders-bulk-print-and-coupons` (base `7e6cf58` = merge of PR #49 on `main`)
**Status:** Gate 1 contract — frozen for implementation. No merge, no tag, no deploy.
**Design source:** existing Design System v2 (`docs/ui-reference/DESIGN_SPEC.md`, `tokens.css`). No Stitch review for this wave.

## 0. Owner invariants (non-negotiable)

1. `AGENTS.md` is protected — never edited.
2. `requestFullscreen()` appears nowhere; Mini App open behaviour and Safe Area code are untouched.
3. Zero feature loss: current order tabs/filters/search/pagination, case-sensitive coupons, stock history, dynamic Telegram theme inheritance all keep working.
4. No cross-tenant data in any new endpoint. Foreign or unknown order id behaves exactly like unknown (no existence oracle).
5. Entry JS ceiling stays 130,000 B. Every new UI surface is `React.lazy`/dynamic import.
6. Shared contracts frozen here: locale keys and `PROBLEM_CODE_KEYS` are changed only by the orchestrator.

## 1. Baseline (measured on `7e6cf58`, production build)

| Asset | Measured | Ceiling | Headroom |
|---|---|---|---|
| Entry JS | 129,297 B | 130,000 B | 703 B |
| Total JS | 350,159 B | 352,000 B (ADR-0013) | 1,841 B |
| CSS | 9,510 B | 9,728 B | 218 B |

ADR-0014 owns the new total-JS/CSS ceilings, the per-surface allocation and the explicit reserve.
All merchant routes are already `lazy()` in `src/app/router.tsx`, so page code never lands in the entry chunk.

## 2. Backend contract

### 2.1 `GET /api/v1/merchant/orders` — advanced filters (additive, backward compatible)

New optional query parameters, all tenant-scoped and composable with `q`, `status`, `paymentStatus`, `customerId`, paging:

| Param | Type | Semantics |
|---|---|---|
| `province` | string? | trimmed; case-insensitive match on `Order.ShippingProvince` (`EF.Functions.ILike`) |
| `city` | string? | trimmed; exact equality on `Order.ShippingCity` (uses existing `(TenantId, ShippingCity)` index) |
| `categoryId` | Guid? | order has at least one item whose product belongs to this category **or any descendant** (tenant-scoped closure) |
| `productId` | Guid? | order has at least one item with this product id |
| `fromDate` | DateTimeOffset? | inclusive lower bound on `Order.PlacedAt` (C-1) |
| `toDate` | DateTimeOffset? | inclusive upper bound on `Order.PlacedAt` (C-1); `fromDate > toDate` → **400** `invalid_date_range`, rejected once at the endpoint boundary (C-2) |

Blank/whitespace values mean "no filter". Unknown status/payment values keep their existing 400 codes.

### 2.2 `GET /api/v1/merchant/orders/filter-options` — facet values for the drawer

Response 200: `{ "provinces": ["..."], "cities": [{ "province": "...", "city": "..." }] }`, distinct non-empty values from **this tenant's** orders only, sorted ordinally. No customer data.

### 2.3 `POST /api/v1/merchant/orders/bulk-status`

Request: `{ "orderIds": [Guid...], "targetStatus": "Confirmed|Preparing|Shipped|Delivered|Cancelled|Pending", "note": string? }`
Validation: 1..50 ids (deduplicated preserving order), unknown status → 400 `invalid_status`, >50 → 400.

Processing rules (must reuse `OrderService`'s existing state machine, not a parallel one):
- Per order: `Id == id && TenantId == current`; missing/foreign → `{ succeeded: false, errorCode: "order_not_found" }`, no tenant detail leaked.
- Allowed transition → run the existing `ExecuteTransitionAsync` path: `OrderStatusHistory` row, atomic stock restore + `StockMovement(Source=OrderCancelled)` on cancellation, `OutboxMessage` customer notification, per-order transaction.
- Illegal transition (e.g. Delivered→Preparing, Cancelled→anything) → that row fails with `invalid_status_transition`; other orders still apply. Never throw for one order's rejection.
- Concurrency conflict → `concurrency_conflict` in that row.

Response 200:
`{ "totalRequested": n, "succeededCount": n, "failedCount": n, "results": [{ "orderId": Guid, "orderNumber": int?, "succeeded": bool, "errorCode": string? }] }`
`results` is in request order; `orderNumber` is `null` for not-found ids.

### 2.4 `POST /api/v1/merchant/orders/print-data`

Request: `{ "orderIds": [Guid...] }` (1..50). Any id missing from the current tenant → 404 `order_not_found` (fail closed, all-or-nothing).

Response 200:
```
{
  "shop": { "name": "...", "logoUrl": string|null, "phone": string|null, "address": string|null },
  "orders": [{
    "orderId", "orderNumber", "placedAtUtc", "status", "paymentMethod", "paymentStatus",
    "customerName", "recipientName", "recipientPhone",
    "shippingProvince", "shippingCity", "shippingAddress", "shippingPostalCode",
    "shippingMethodName", "carrierName", "trackingCode",
    "subtotalAmount", "discountAmount", "couponCode", "shippingAmount", "totalAmount", "currency",
    "customerNote",
    "items": [{ "productTitle", "quantity", "unitPrice", "lineTotal" }]
  }]
}
```
`logoUrl` comes from `IPublicMediaUrlBuilder` (single source of truth, `null` when unusable). `discountAmount` = coupon discount snapshot. Dates are ISO-8601 UTC.

### 2.5 Coupon advanced conditions

Entity `Coupon` gains:
- `ApplicableTagId` (`Guid?`) — FK → `Tags(Id)` `ON DELETE SET NULL`, index `IX_Coupons_TenantId_ApplicableTagId`.
- `AllowOnDiscountedProducts` (`bool`, not null, default `true`) — legacy rows and existing coupons keep identical behaviour.

Migration: one new EF migration, idempotent on PostgreSQL 16 (apply twice → second run "No migrations were applied").

Rules:
- Create/Update: `applicableTagId` must belong to the current tenant (`Tags.TenantId`) else 404 `coupon_tag_not_found`. `allowOnDiscountedProducts` defaults to `true` on create; PATCH `null` = unchanged.
- Buyer preview (`CouponPreviewService`) and checkout (`StorefrontService.PlaceOrder`, before stock decrement and coupon claim):
  - coupon has `ApplicableTagId` and the current customer lacks that `CustomerTag` in this tenant → 422 `coupon_customer_tag_required`
  - `AllowOnDiscountedProducts == false` and any cart line's product has `CompareAtPrice != null && CompareAtPrice > Price` → 422 `coupon_not_allowed_on_discounted`
- DTOs: `CouponDto` += `applicableTagId`, `applicableTagName`, `allowOnDiscountedProducts`; create/update requests accept the two new fields.

### 2.6 Problem codes (both locales, `PROBLEM_CODE_KEYS`, safe-error-copy allow-list)

`coupon_customer_tag_required`, `coupon_not_allowed_on_discounted`, `invalid_date_range`, `coupon_tag_not_found`, `order_not_found` (already present? verify — if existing, reuse).

### 2.7 Media follow-up from PR #49

Wire the four non-share media consumers (`StorefrontService`, `MerchantShopService`, `AuthService`, `MerchantService`) to `IPublicMediaUrlBuilder` and add `ArgumentException` to the builder's probe catch filter. No behaviour change for valid keys; no test breakage.

## 3. Frontend contract

All new surfaces are `lazy()` chunks; no new npm packages; primitives from `components/ui/`; semantic tokens only; logical direction classes only; `min-h-11` + `shrink-0` on fixed-size controls.

1. **Orders filter drawer** (`OrderFilterSheet`, lazy): «فیلترها» button with active-filter count badge beside search + status tabs; province/city selects fed by `filter-options`; category tree; product picker; from/to date fields; Apply / Clear; removable active-filter chips above the list.
2. **Bulk selection + floating bar** (`OrderBulkBar`): «انتخاب گروهی» in the list header, per-card checkbox, «انتخاب همهٔ این صفحه»; floating bar above the mobile bottom bar respecting `--app-safe-bottom` + `pb-24` clearance: selection count, cancel, «تغییر وضعیت گروهی» (dialog with target status + optional note + explicit cancel warning + exact per-order result summary), «چاپ گروهی».
3. **Print preview** (`OrderPrintDialog`, lazy): available from order detail and the bulk bar; document type فاکتور/برچسب/هر دو; paper A4 / حرارتی 80mm; storefront invoice layout (logo, shop name/phone, order number/date, buyer + address, items table, subtotal, discount/coupon, shipping, total) and shipping label (sender box, recipient box, bold postal code, phone, order number, shipping method, item count); `<bdi dir="ltr">` on order number/phone/postal code/tracking code; `@media print` isolates the printed doc; «دانلود فایل چاپی» writes a standalone HTML via Blob (Telegram WebView fallback when the native print dialog is unavailable).
4. **Coupon UI**: optional «محدود به برچسب مشتری» select (shop tags, default «همهٔ مشتریان»), «قابل استفاده روی کالاهای تخفیف‌دار» switch (default on, short hint), summary badges on coupon cards, and the two new errors rendered from locale copy on the storefront cart.

## 4. File ownership (exclusive)

| Lane | Owns |
|---|---|
| **B1 — backend orders** | `Application/Orders/OrderDtos.cs`, `OrderService.cs`, `OrderValidators.cs`, new `OrderBulkService.cs`, `OrderPrintDataService.cs`, `Api/Endpoints/MerchantOrderEndpoints.cs`, new backend tests for 2.1–2.4 |
| **B2 — backend coupons + media** | `Domain/Entities/Coupon.cs`, `Persistence/Configurations/CouponConfiguration.cs`, new migration + snapshot, `Application/Coupons/*`, `Application/Storefront/StorefrontService.cs` (coupon gate + media builder), `Storefront/SharePageService`-adjacent media consumers (`MerchantShopService`, `AuthService`, `MerchantService`), `Application/Common/PublicMediaUrlBuilder.cs` (catch filter), new backend tests for 2.5–2.7 |
| **F1 — frontend orders/print** | `features/merchant/MerchantOrdersPage.tsx`, new `OrderFilterSheet.tsx`, `OrderBulkBar.tsx`, `OrderBulkStatusDialog.tsx`, `OrderPrintDialog.tsx`, `print/*`, related tests |
| **F2 — frontend coupons** | `features/merchant/CouponFormSheet.tsx`, `MerchantCouponsTab.tsx`, `coupons-api.ts`, storefront cart error surface, related tests |
| **Orchestrator** | `frontend/src/locales/{fa,en}.json`, `shared/api/client.ts` (`PROBLEM_CODE_KEYS`), `contracts/openapi.json`, `frontend/src/types/api.d.ts`, `STATUS.md`, `docs/**`, `TASKS.md` |

## 5. Acceptance matrix

- Backend: `dotnet format --verify-no-changes` = 0; `dotnet build -warnaserror` 0 warnings; unit + integration on real PG16 (0 failed, 0 skipped) covering every new filter, bulk mixed success/failure + tenant isolation, print-data tenant isolation, both coupon conditions, tag ON DELETE SET NULL, migration applied twice.
- Contract: `openapi.json` regenerated twice → identical SHA-256; `pnpm gen:api` diff clean.
- Frontend: `typecheck && lint && tokens:check && test && build && bundle:check`, entry ≤ 130,000 B.
- Audit: FA/EN × light/dark on `/merchant/orders`, filter drawer, bulk bar, print preview, `/merchant/discounts` coupons, storefront cart; fullscreen + zero probes unchanged.
- E2E on local stack (`PROXY_HTTP_PORT=8090`): new suite for filters, bulk-status (success + rejected), print-data/preview, both coupon conditions.
- qasec review of `/tmp/review.diff` → APPROVE, 0 BLOCKING, 0 MEDIUM.
- Ship: one clean commit, push branch, PR to `main`, 7/7 CI green, no merge/tag/deploy.

## 6. Gate 1 corrections

Checked against `OrderService.cs`, `OrderDtos.cs`, `MerchantOrderEndpoints.cs`, `Order.cs`, `Coupon.cs`,
`Tag.cs`, `CustomerTag.cs`, `Coupons/*`, `StorefrontService.cs` (coupon block), `StorefrontDtos.cs`,
`ExceptionHandlingMiddleware.cs`, `TmaOnlyEnforcementMiddleware.cs`. §2.1–§2.5 are otherwise
implementable as written; these eleven points are the concrete mismatches, each with its fix.

| # | § | Mismatch | Exact correction |
|---|---|---|---|
| C-1 | 2.1 | Bounds are specified on `Order.CreatedAt`, and the seeded `ApplyAdvancedFiltersAsync` already implements them that way — but no index covers `CreatedAt`: the only range index is `(TenantId, Status, PlacedAt)` (`OrderConfigurations.cs:67`), which is also the sort key (`OrderByDescending(o => o.PlacedAt)`) and the value the list publishes. | Bound `PlacedAt`, inclusive both ends; the seeded `CreatedAt` comparisons in `ApplyAdvancedFiltersAsync` change with it. Parameter names stay `fromDate` / `toDate`. |
| C-2 | 2.1, 2.5 | The seeded code decides `invalid_date_range` **twice, with two different statuses**: `ListAsync` returns 400 at the boundary, while `ApplyAdvancedFiltersAsync` still throws a `DomainException` that `StatusFor` maps to **422** — so any second caller flips the contract silently. `coupon_tag_not_found` → 404 has no route at all: `StatusFor` has no 404 arm, and only `NotFoundException` produces 404 (`ExceptionHandlingMiddleware.cs:83-87`). | Keep the boundary check and delete the `invalid_date_range` throw from `ApplyAdvancedFiltersAsync`: one rule, one place, and no edit to a file no lane owns. For coupons, throw `NotFoundException("coupon_tag_not_found", …)` from `CouponService` (B2) — a `DomainException` there is a 422. |
| C-3 | 2.3, 4 | "re-run the existing `ExecuteTransitionAsync` path" is not callable (`private`, 11 parameters), and §4 names `OrderBulkService.cs` while the seed ships `OrderBulkStatusService.cs`, which correctly delegates to the **public** `OrderService.TransitionMerchantOrderStatusAsync`. | Name `TransitionMerchantOrderStatusAsync` in §2.3 and leave `ExecuteTransitionAsync` internal to `OrderService`. §4 should say `OrderBulkStatusService.cs`; its remaining work is the endpoint validation and tests only. |
| C-4 | 2.4 | `shop.phone` and `shop.address` have no column to read: `Tenant` carries neither (`Tenant.cs`), and the values live as settings keys projected by `StorefrontAboutProjection` (`SupportPhoneKey`, `ShopAddressKey = "shop_address"`). The seeded `PrintShopDto(Name, LogoUrl, Phone, Address)` shape is right; its **source** is unstated. | Name the source: `StorefrontShopDto.SupportPhone` / `.ShopAddress` (the seeded `OrderPrintDataService` already does exactly this — treat it as the reference and keep it). No new `Tenant` column, no second settings read, no ad-hoc key literals. |
| C-5 | 2.4 | "`logoUrl` comes from `IPublicMediaUrlBuilder`" is not enough: `BuildAbsoluteAsync` also takes `publicBaseUrl` (`PublicMediaUrlBuilder.cs:20-24`), so the print service cannot resolve a logo without the origin. | Inject `IPublicBaseUrlResolver` and pass the origin through; an unusable key still degrades to `null` (already the seeded behaviour — keep it). |
| C-6 | 2.4 | The seeded `PrintOrderDto` publishes `createdAtUtc` mapped from `Order.CreatedAt`, while every other order surface publishes `placedAt` from `Order.PlacedAt` — two distinct columns, so the invoice date can disagree with the list it was selected from. The names `shippingAddress`, `discountAmount`, `customerNote`, `productTitle` are fine on the wire; they map from differently named properties. | Rename `createdAtUtc` → `placedAtUtc` **and** map `Order.PlacedAt`; map `ShippingAddressSnapshot`, `CouponDiscountAmount`, `Note`, `ProductNameSnapshot`. `contracts/openapi.json` is not regenerated yet, so the rename is free today and costly after the freeze. |
| C-7 | 2.5 | The tag gate cannot run in `CouponPreviewService` as-is: it has no buyer identity (ctor takes only db, tenant, clock, storefront) — despite the preview route being `.RequireAuthorization()` (`StorefrontEndpoints.cs:106-109`). | Inject `ICurrentUser`, resolve the tenant `Customer` by `TelegramUserId`; a missing customer row fails **422** `coupon_customer_tag_required`, never 404 (no existence oracle). |
| C-8 | 2.5 | `CompareAtPrice != null && CompareAtPrice > Price` contradicts the codebase's single definition of a discounted line: `EffectiveCompareAtPrice = (DiscountBasePrice ?? CompareAtPrice) > Price` (`StorefrontService.cs:356-360`, used by `onSaleOnly` and `discount_desc`). A bulk-discounted product (`DiscountBasePrice` set, `CompareAtPrice` null) would slip through although the storefront shows it struck through. | Use `(p.DiscountBasePrice ?? p.CompareAtPrice) > p.Price`. |
| C-9 | 2.5 | "any cart line's product" is not evaluable from the priced cart: `ValidatedCartLineDto` exposes `UnitPrice` only (`StorefrontDtos.cs:168-178`). | Evaluate against `Product` rows: `PlaceOrder` already holds the `products` dictionary before the coupon block (`StorefrontService.cs:617-656` vs `659`); `CouponPreviewService` loads them (or calls one `StorefrontService` helper). Do **not** widen `ValidatedCartLineDto` — that leaks into `api.d.ts` and both frontend lanes. |
| C-10 | 2.5 | `applicableTagId` with "PATCH `null` = unchanged" is a one-way door: `CouponService.UpdateAsync` assigns only on `HasValue` (`CouponService.cs:97-125`), so a tag restriction could never be removed. | `applicableTagId = Guid.Empty` clears the restriction; one rule, one pinned test, stated in §2.5. |
| C-11 | 2.6 | The five codes are listed as new work; all five must be added. | ~~They already exist in `PROBLEM_CODE_KEYS` and both locales~~ — **corrected 2026-12-11**: `grep -c order_not_found frontend/src/locales/{fa,en}.json` was `0/0` before this wave, so the codes did not exist in either locale. Add all five to `PROBLEM_CODE_KEYS`, `fa.json`, `en.json` **and the `ALLOWED` table** — in the eager files, not the code-split wave bundle: `StorefrontOrderDetailPage` resolves `errors.order_not_found` and never loads the wave chunk. |

**No TMA exemption is needed anywhere in §2, and adding one would be a Gate-2 blocker.** Every new
route sits inside the existing `Merchant`-authorized group (`MerchantOrderEndpoints.cs:12-14`), the
coupon preview stays on the already-`.RequireAuthorization()` storefront group, and
`TmaOnlyEnforcementMiddleware` is deny-by-default with `/files` exempt — which is what serves the
print logo. The `GET /filter-options` shape needs no exemption either: `filter-options` cannot match
`GET /{id:guid}` (`MerchantOrderEndpoints.cs:21`), so route precedence is already correct.
