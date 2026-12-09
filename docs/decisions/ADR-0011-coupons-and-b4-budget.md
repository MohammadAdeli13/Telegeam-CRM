# ADR-0011 — Coupons and v0.3.0-b4 bundle budget

| Field | Value |
| --- | --- |
| Status | Accepted for this feature branch; final QA pending |
| Date (UTC) | 2026-12-08 |
| Decision owner | Repository owner (via `default`) |
| Wave | v0.3.0-b4 — fixes and coupons |
| Contract | `docs/requests/v0.3.0-b4-fixes-and-coupons.md` |
| Related | ADR-0007 (bundle method), ADR-0009 §2.10 (measurement + reserve), ADR-0010 §2.2 |
| Instruments | `frontend/scripts/check-bundle-budget.mjs`, `frontend/src/test/bundle-budget.test.ts`, `docs/ui-reference/DESIGN_SPEC.md` §7 |

## 1. Context

The coupon feature adds merchant CRUD, buyer validation and order-placement discounting to an existing
multi-tenant modular monolith. Checkout already uses an EF transaction for PostgreSQL and applies stock
changes through conditional updates inside that transaction (`StorefrontService.PlaceOrderAsync`).
Coupons must share that transaction to make usage limits correct under concurrent orders. A coupon
must never make an order total negative, and deleting a coupon must not rewrite historical orders.

The verified pre-edit frontend measurement in the b4 contract is entry JS 125,609 B, total JS
327,091 B and CSS 9,026 B. Existing repository ceilings are ENTRY 128,000 B, TOTAL JS 329,000 B,
CSS 9,728 B (ADR-0009/0010); the request's provisional implementation caps are 130,000 / 342,000 /
9,728 B. Those provisional numbers are not final ceilings.

Tenant isolation in this repository is enforced by EF Core tenant query filters and
`TenantGuardInterceptor`; no PostgreSQL RLS policy was found in the inspected context/configuration.
The storefront route group resolves `{shopSlug}` through `StorefrontTenantFilter`. Merchant endpoints
use the `Merchant` authorization policy.

## 2. Decisions

### 2.1 Coupon model and tenant boundary

Use one `Coupon` entity implementing `ITenantOwned`, with a tenant-scoped unique key on
`(TenantId, Code)`. Normalize codes by trimming and invariant uppercase before persistence and lookup;
reject empty/overlong codes. Store `CouponType` as a string enum with a matching database CHECK.
Use `numeric(18,2)` for all money fields, matching catalog and order configuration. Add checks for
positive value, percent range, nonnegative minimum/maximum discount, and nonnegative usage count; use
conditional checks for type-specific fields. `UsageLimit` is nullable or a positive bounded integer.

Apply tenant filters and the tenant guard to ordinary reads/writes. Every conditional SQL update used
for usage counting must additionally include `TenantId = @tenantId` and the coupon ID; never treat a
query filter as the only proof for handwritten SQL. Do not introduce PostgreSQL RLS as part of this
wave.

### 2.2 Pricing and clamp

Use one pure pricing policy for preview and placement. Percent discounts are `floor(subtotal * percent
/ 100)` in the existing currency's minor-unit convention, capped by `MaxDiscountAmount` when present;
fixed discounts equal their configured value. Then clamp the discount to `[0, subtotal]` and compute
`total = subtotal - discount + shipping`, ensuring `total >= 0`. Minimum order eligibility compares the
goods subtotal before shipping. Define and test the precise rounding scale for decimal(18,2); do not use
binary floating point. Preview and placement must share this policy and the same shipping calculation.

Check eligibility in a deterministic order and return stable machine codes. The implemented and tested
mapping in `ExceptionHandlingMiddleware.StatusFor` returns 409 for `coupon_code_taken`; buyer
eligibility failures (`coupon_not_found`, `coupon_inactive`, `coupon_not_started`, `coupon_expired`,
`coupon_usage_limit_reached`, `coupon_min_order_not_met`) and invalid coupon domain values return 422.
Malformed request validation returns 400; a missing merchant coupon resource remains 404. These mappings
must be declared in endpoint metadata and regenerated OpenAPI. The buyer's validate endpoint is
advisory; placement revalidates eligibility against database state and server-derived subtotal/shipping
within the checkout transaction.

### 2.3 Atomic UsedCount and checkout boundary

For PostgreSQL, begin from the existing order-placement transaction. Resolve products and compute the
full subtotal without mutating stock, then revalidate coupon active/window/minimum/usage conditions.
Claim one use with one conditional database update:

`UPDATE "Coupons" SET "UsedCount" = "UsedCount" + 1 WHERE "Id" = @id AND "TenantId" = @tenantId AND "IsActive" = TRUE AND ("UsageLimit" IS NULL OR "UsedCount" < "UsageLimit")`.

The claim is the serialization point for concurrent uses. If no row is affected, roll back and return
the stable usage-limit/conflict result; no stock changes or order rows may commit. Only after the
claim succeeds may stock be conditionally decremented, order snapshots and outbox records be written,
and the transaction committed. Any subsequent failure rolls the claim back with the stock/order
writes. Include the coupon claim in idempotent checkout: the existing idempotency replay path must
return the committed order before claiming a second use. Test two simultaneous placements at limit 1
and replay with the same key against PostgreSQL.

The in-memory test path cannot prove database concurrency. Keep unit coverage there, but treat the
PostgreSQL integration test as the authoritative atomicity proof.

### 2.4 Order snapshot; no coupon FK; deletion

Store `CouponId` (nullable identifier only, no foreign key), normalized `CouponCode` and
`CouponDiscountAmount` on the order at creation. They are immutable historical snapshots. No database
relationship from `Orders` to `Coupons`: coupon deletion must remain possible without changing or
cascading into orders. Merchant delete is a hard delete of the coupon; subsequent validation/placement
fails as not found, while existing order details retain the snapshot. Do not cascade-delete coupons
from orders or use recursive deletes.

### 2.5 Buyer validation API shape

Use `POST /api/v1/storefront/{shopSlug}/coupons/validate`, matching the existing storefront route
family and `StorefrontTenantFilter`. Require customer authorization, as the adjacent `/cart/validate`
endpoint does. The handler must not accept a tenant ID; it derives tenant scope from the resolved
slug and EF tenant context. Request carries code, cart lines and optional shipping method ID; response
returns normalized code, discount/type summary and server-computed subtotal, shipping, total and
currency. Unknown/inactive/unavailable codes must not reveal whether a coupon exists in another
tenant. Merchant routes are `/api/v1/merchant/coupons`, protected by the existing `Merchant` policy.

### 2.6 Migration and idempotency proof

Use the normal EF Core migration chain and update `CrmDbContextModelSnapshot`; include additive coupon
table/index/check constraints and nullable order snapshot columns with a zero default only for the
non-null discount amount. Avoid data backfill `UPDATE`s. EF migration history makes a second invocation
of `Database.MigrateAsync()` a no-op; it does not make arbitrary re-execution of DDL safe. Therefore,
state the claim precisely: migration application is idempotent through EF history, and any data SQL
must be safe under an explicit repeat.

Proof recipe on real PostgreSQL 16: create a fresh database; run the repository migration runner and
record the new `__EFMigrationsHistory` row plus schema; run the same migration runner again and verify
no additional history row, schema change or error; separately execute any data-only SQL twice and
compare affected-row/data results; validate model snapshot against the migrated schema. Also test the
new migration after the current head, and verify its Down operation on a disposable database. Do not
claim that applying raw migration `Up` twice is a no-op unless its DDL is explicitly guarded.

### 2.7 Budget policy

Measure the production build and record each raw gzip value before changing a ceiling. The owner's
request permits a justified coupon-module increase; provisional caps in the intake document are
estimates. The final branch decision below supersedes those estimates: retain roughly 3,000 B of
total-JS reserve, justify entry separately, and retain CSS when it already fits. Keep the checker,
its pinned tests, DESIGN_SPEC §7 and this ADR synchronized. A later increase requires new measured
evidence and a documented decision.

| Metric | c2cdddd baseline | Final measured | Old ceiling | **Ratified ceiling** | Headroom now |
| --- | ---: | ---: | ---: | ---: | ---: |
| Entry JS | 125,609 B | 127,623 B | 128,000 B | **130,000 B** | 2,377 B |
| Total JS | 327,091 B | 342,920 B | 329,000 B | **346,000 B** | 3,080 B |
| CSS | 9,026 B | 9,085 B | 9,728 B | 9,728 B (unchanged) | 643 B |

Ratified on 2026-12-09 from the final tree, method per `ADR-0009 §2.10`: each ceiling is the measured value rounded up to the next 1,000 B plus a documented reserve — total JS carries a 3,080 B reserve, entry a 2,377 B reserve, and CSS is not raised (643 B of room remains). All values come from `node frontend/scripts/check-bundle-budget.mjs` on the built `dist/` (gzip -9), and all four enforcement/documentation locations moved together: `frontend/scripts/check-bundle-budget.mjs` (`ENTRY_MAX`, `TOTAL_JS_MAX` + header comment), `frontend/src/test/bundle-budget.test.ts` pins, DESIGN_SPEC §7 and this ADR. The CSS 3,000 B reserve was not applied because it would require 13,000 B and the measured coupon UI needs no CSS ceiling change; the existing cap has 643 B headroom. If a later coupon change pushes total JS past 346,000 B, stop and propose a new measured change rather than widening silently.


`AGENTS.md` is locally excluded; durable budget numbers belong in this ADR and DESIGN_SPEC.

## 3. Risks and mitigations

- **Tenant isolation in direct updates:** raw SQL can bypass EF conventions. Include tenant ID in the
  mutation predicate and test cross-tenant read, validate, update, delete and use attempts.
- **Migration idempotency ambiguity:** EF history prevents repeat application, while raw DDL may fail
  on repeat. Keep the proof recipe above and don't equate the two claims.
- **Order constructor/map drift:** `OrderDetailDto` is a positional record; append fields only and
  update its central `OrderService.MapDetail` projection and contract-generated types. Search the full
  tree for explicit constructors and response snapshots; JSON-deserialization test-local DTOs are not
  constructors of the application record.
- **Budget overshoot:** only 1,909 B total JS and 702 B CSS remain at baseline. Use lazy route surfaces,
  measure after build, and stop at provisional caps pending owner decision.

## 4. Consequences

- Coupon usage is part of order transaction correctness, not a post-order side effect.
- Historical orders remain readable after coupon deletion without retaining coupon rows.
- Buyer validation follows the established storefront tenant-binding path and requires the same
  authentication as cart validation.
- Final budget values must be based on the completed tree, with explicit reserve and synchronized
  enforcement/documentation files.