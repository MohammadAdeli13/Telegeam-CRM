# ADR-0005 — Delivery-address and receipt gates at checkout (Wave 4)

| Field | Value |
| --- | --- |
| Status | Accepted (Wave 4, `fix/wave4-production-fixes`) |
| Date | 2026-12-04 |
| Supersedes | nothing |
| Related | `docs/requests/wave4-production-fixes.md` (W4-1…W4-8) |

## Context

Two live-product defects share one root: the checkout accepts states the physical business cannot serve.

1. A shop that delivers physically accepted an order with **no delivery address** (`PlaceOrderRequest.AddressId`
   was optional and nothing enforced it). The order then carried a null address snapshot and could not be
   shipped.
2. A card-to-card order was placed **before** the receipt image was chosen; the customer uploaded it afterwards
   on the order page, or (in the reported cases) the upload failed at the WebView layer and the order looked
   unpaid with no visible cause.

At the same time some shops sell digital/instant items for which an address is meaningless, so a blanket
requirement would be wrong.

## Decision

**D1 — `ShippingMethod.RequiresAddress` is the single source of truth.** New boolean column
(`boolean NOT NULL DEFAULT TRUE`), so every existing method keeps requiring an address and an instant/digital
method is an explicit merchant choice («ارسال آنی / بدون نیاز به آدرس»). The storefront exposes the flag on
`StorefrontShippingMethodDto`, and checkout hides the address step only for a method that sets it to `false`.

**D2 — the backend is the hard gate.** `PlaceOrderAsync` computes
`requiresAddress = shippingMethod?.RequiresAddress ?? true` and throws
`DomainException("delivery_address_required", …)` (HTTP 400) when the address is missing. No order row is
created. The frontend's disabled submit and hint are UX; they are not the enforcement.

**D3 — receipt capture moves into the payment step.** For `CardToCard` the seller's card block and the receipt
picker live in the checkout payment step, the receipt is mandatory client-side, and the final submit runs
`POST /orders` → `POST /orders/{id}/receipt` as one user action. The order page keeps the re-upload block
(`paymentStatus ∈ {AwaitingReceipt, Rejected}`) as the recovery path when a receipt is rejected or the transport
fails after the order exists; in the failure case the page shows an explicit hint instead of pretending the
upload happened.

**D4 — uploads travel through memory.** The client reads the picked file with `await file.arrayBuffer()` and
posts a `Blob` built from that buffer, so an Android WebView can never invalidate the gallery URI between pick
and send (`ERR_UPLOAD_FILE_CHANGED`). One automatic retry is allowed for a pure network failure; a `413`
non-JSON response maps to `payload_too_large`, not to the generic «ارتباط برقرار نشد».

**D5 — no new proxy limit below 10m.** `client_max_body_size 12m` already covers a 5 MB photo plus multipart
overhead; it is asserted, not changed.

## Consequences

- Two API DTO families grow one required field; the contract is regenerated (`contracts/openapi.json` →
  `pnpm gen:api`); `contract-check` fails if it is not.
- Existing merchant shipping methods need no data migration (`DEFAULT TRUE`), and a second migration run is a
  no-op.
- A shop with **no** shipping method configured still requires an address (`?? true`) — the conservative
  physical default; the digital path is opt-in per method.
- `delivery_address_required` joins the client's translated problem-code allow-list; the raw server `detail`
  never reaches visible copy.
- Bundle budget: all UI work reuses existing utilities. Measured baseline on `main` (`pnpm build` +
  `bundle:check`): entry 110,771 B / 128,000 · total JS 281,255 B / 291,840 · CSS 8,516 B / 8,704
  (**188 B CSS headroom**). Any change that cannot fit inside that headroom is reported instead of shipped.
