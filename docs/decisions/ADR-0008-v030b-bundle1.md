# ADR-0008 — v0.3.0-b bundle 1: reminders, reorder, customer stats, bulk discount, QR/channel post

- **Status:** accepted (Gate 1, self-ratified against verified repo state; architect review may append corrections)
- **Date:** 2026-12-07
- **Branch:** `feat/v0.3.0-b-wave`
- **Contract:** `docs/requests/v0.3.0-b-bundle1.md`

## Context

Five independent features land in one bundle. Three touch shared surfaces (orders lifecycle, customer DTOs, product pricing), two add external artefacts (Bot API prepared photo message, SVG QR). Constraints: zero regression of the auto-cancel expiry behaviour, Zero-Feature-Loss, no bundle-budget growth (measured baseline: entry 121,828 / 128,000 B, total JS 312,312 / 320,000 B, CSS 8,917 / 9,728 B — built on the branch base), no new TMA exemptions, no production work.

## Decisions

### 1. Reminder is an outbox event claimed by a conditional update (not a new worker)
A separate `BackgroundService` would need its own options, DI wiring and tests for zero behavioural gain. `OrderExpiryProcessor` already owns a per-tenant scope factory and the expiry tick; a second scan in the same tick keeps one clock and one configuration section. Delivery must not happen inside the processor (it would hold a tenant scope across a network call and duplicate the retry semantics), so it becomes outbox type `order.payment_reminder` rendered by `OutboxProcessor` — the only place FA/EN copy and `CurrencyDisplay` live.

**Once-only:** a conditional `ExecuteUpdateAsync` that sets `PaymentReminderSentAt` only when it is still `NULL` is the claim. Row count 1 = this worker won; 0 = another tick/pod already claimed it. Same pattern as the existing expiry write (`affected == 0 → return false`).

**Rejected:** a `PaymentReminderAt` pre-computed at order creation (breaks when the deadline is reset on receipt rejection, and legacy rows would get a reminder years late); a unique partial index on `(OrderId)` in an outbox table (schema churn for a single-event guarantee).

### 2. Reuse `cart/validate` for reorder instead of a server-side "clone order"
A server clone would have to re-implement per-line availability, tenant visibility, current price and stock clamping — all already implemented and tested in `ValidateCartAsync`. The client needs product names and images to render the cart, so the only change is two appended nullable DTO fields.

**Rejected:** a `POST /orders/{id}/reorder` endpoint (duplicate logic, idempotency interaction with `PlaceOrderAsync`, an extra integration surface for no user-visible gain).

### 3. Stats total is normalised to the shop currency, non-convertible orders are excluded *and counted*
`Order.Currency` is a snapshot (ADR-0002 §3.1). Summing raw numbers across snapshots produces a 10× error; labelling a mixed sum with the shop unit is worse. The only rate the system owns is IRR↔IRT (fixed 10:1), so those are converted with `CurrencyConverter` rounding; USD/EUR rows are excluded from `TotalSpent` and surfaced via `UnconvertedOrderCount` so the merchant never reads a silently wrong total.

**Rejected:** per-currency array in the DTO (three numbers in a list card, no clear "total spent"); converting USD/EUR with an invented rate (fabricated data).

### 4. Bulk discount stores its own base price
`CompareAtPrice` already means "merchandising sale price shown struck through". Reusing it as the discount base makes a second, differently-sized bulk apply compute against a price the merchant never entered, and it collides with manually managed sale prices. A dedicated `DiscountBasePrice` makes apply idempotent (`base = DiscountBasePrice ?? Price`) and removal exact (`Price = base; base = NULL`).

**Rejected:** percentage-of-current-price with no base (compounds on re-apply); storing a "discount percent" instead of a price (breaks when the merchant edits the price afterwards).

### 5. QR is server-rendered SVG; the channel post is a prepared photo message with a text fallback
A client QR library costs bundle bytes (headroom: 7,688 B total / 6,172 B entry) and its output would have to be re-encoded for download. `QRCoder` renders SVG per request at zero bundle cost and is testable by asserting the encoded payload through a pure helper. For the channel post, `InlineQueryResultPhoto` with an absolute `photo_url` puts title, price, image and deep link in one shareable item; when the Bot API or the absolute image URL is unavailable the endpoint still returns the caption so «کپی متن پست» works — a share action is never dead.

**Rejected:** client-side QR (bundle + download path); `InlineQueryResultArticle` only (channels post text without the product image, which the request explicitly asks for).

## Consequences

- `Orders.PaymentReminderSentAt` and `Products.DiscountBasePrice` are nullable, no-backfill columns; the migration is hand-written (`dotnet ef` apphost fails with the installed runtime) and proven on PostgreSQL 16.
- `ValidatedCartLineDto`, `CustomerDto`, `ProductDto` and `PreparedInlineMessageCommand` change; the generated contract and `api.d.ts` are regenerated in the same change.
- No new TMA exemption: every new route is `RequireAuthorization("Merchant")` (Bearer JWT), so `TmaOnlyEnforcementMiddleware` behaviour is untouched.
- Reminder copy lives in `OutboxProcessor` next to the other four message renderers; no new locale keys on the backend.
- Bundle budget: no new frontend dependency. New UI must reuse existing primitives; the measured headroom after the wave is quoted in STATUS.
