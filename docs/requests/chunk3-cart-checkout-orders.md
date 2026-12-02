# Chunk 3 intake — Cart, checkout & customer order tracking

| Field | Value |
| :--- | :--- |
| Chunk | 3 of 5 (UI rebuild, `docs/ui-reference/EXECUTION_PLAN.md` §Chunk 3, lines 433–503) |
| Branch | `feat/ui-chunk3-cart-checkout-orders` (tip = merge commit of PR #20) |
| Author | `architect` (intake + contract) |
| Implementers | `frontend` (pages/primitives/fixtures), `qasec` (audit evidence, honest-failure run) |
| Design decisions | `docs/decisions/adr-chunk3-cart-checkout-orders.md` |
| Gate | EXECUTION_PLAN §7 gates 1–15; C3 delta = *cart audit must fail if the pre-seeded cart is dropped* |

This is the money path. A broken state here costs a sale, so the audit preconditions
are the strictest in the project: the cart route is only trustworthy when it is
photographed **with a seeded cart and an authenticated session**, never in its
empty/logged-out shape.

---

## 1. Goal and end-to-end data flow (Law 1)

The shopper's journey, mapped layer by layer before any component is designed:

```
User action            UI state                              API                                    Data / isolation                UI update
---------------------------------------------------------------------------------------------------------------------------------------------
open /cart             cart-store reads                       GET  /storefront/{slug}                tenant = slug (storefront         line list from
                       sessionStorage["telegram-crm:cart:…"]  GET  /storefront/{slug}/shipping-methods public, no RLS tenant claim)   sessionStorage
                                                              GET  /storefront/{slug}/addresses
stepper +/-            cart-store.setQuantity                 (none)                                 sessionStorage only,             count badge in header
                       (clamp to stock, rotate idem key)                                              never localStorage               + line total
open cart in auth'd    validateQuery fires on cartSignature   POST /storefront/{slug}/cart/validate   server is the price/stock        per-line issue +
session                + selectedShippingId                   -> items[].{isAvailable, issue,         authority; the client NEVER      one-tap "adjust to
                                                              availableStock, unitPrice}               rewrites a total silently        available"
tap "add address"      addressModal.open = true (z-40 sheet)  (GET addresses on success)             address row scoped to the        sheet closes, new address
                       CustomerAddressModal -> BottomSheet                                             authenticated customer           auto-selected
fill checkout steps    currentStep = first incomplete step     (none until submit)                    no writes                        step badge done/current
tap "place order"      placeOrderMutation                     POST /storefront/{slug}/orders          Idempotency-Key header =>        navigate to
                       disabled if validation.isValid=false   header Idempotency-Key: idemKey         server dedupes retries           /orders/{id}?placed=1,
                                                                                                                         cart cleared
open /orders           ordersQuery (page/pageSize)            GET  /storefront/{slug}/orders          customer-scoped list             grouped rows
open /orders/{id}      orderQuery                             GET  /storefront/{slug}/orders/{id}     404 => masked (null), not        timeline + totals
                                                                                                      a leak across customers
cancel order           ConfirmDialog (z-50) -> cancelMutation POST /storefront/{slug}/orders/{id}/cancel order state machine enforces      refetch detail + list
                                                                                                      Pending|Confirmed(pre-approval)
upload receipt         receiptMutation                        POST …/orders/{id}/receipt (multipart)  receipt tied to the order owner  card refetch
```

**Riskiest assumption (spike-worthy):** that `POST /cart/validate` is reached on every
cart mutation of an authenticated session, so a stale price can never be submitted.
It is a `useQuery` keyed on `cartSignature` (`StorefrontCartPage.tsx:267-291`), i.e.
derived state, not an effect — no refetch loop, but also no guaranteed ordering
against a submit that happens in the same tick. Verdict: **no spike needed** — the
submit path is already guarded by `disabled={... validation !== null && !validation.isValid}`
(`:1157`) and the server re-validates on placement (`insufficient_stock` /
`product_not_available` => `validateQuery.refetch()`, `:361-364`). Documented as
invariant BL-3 below; do not "improve" it in this chunk.

---

## 2. Scope table

| # | Route | Files in scope | Surfaces |
| --: | :--- | :--- | :--- |
| 1 | `/s/:shopSlug/cart` | `frontend/src/features/storefront/StorefrontCartPage.tsx` (1201 L), `frontend/src/features/storefront/CustomerAddressModal.tsx` (419 L), `frontend/src/shared/ui/confirm-dialog.tsx`, `frontend/src/shared/ui/bottom-sheet.tsx`, `frontend/src/shared/ui/textarea.tsx`, `frontend/src/shared/ui/switch.tsx` | line list, 4-step checkout, address sheet, delete-address confirm, sticky CTA |
| 2 | `/s/:shopSlug/orders` | `frontend/src/features/storefront/StorefrontOrdersPage.tsx` (143 L), `frontend/src/shared/ui/status-badge.tsx`, `frontend/src/shared/ui/payment-badge.tsx` | grouped row list, pagination, empty/login states |
| 3 | `/s/:shopSlug/orders/:orderId` | `frontend/src/features/storefront/StorefrontOrderDetailPage.tsx` (890 L), `frontend/src/shared/ui/confirm-dialog.tsx` (reuse) | summary header, 4-stage timeline, card-to-card panel + receipt upload, tracking, items, cancel, history |
| 4 | harness | `frontend/scripts/audit-fixtures/storefront-cart.json`, `.../storefront-orders.json`, `.../storefront-order-detail.json` (new) | audit preconditions |
| 5 | tests | `frontend/src/test/storefront-orders-list.test.tsx`, `frontend/src/test/cart-checkout-steps.test.tsx` (new) | status grouping + pagination; step gating + keyboard order |

Exactly **10 source files + 3 fixtures + 2 tests**. The ten are: 4 pages, 6 `shared/ui`
primitives (`bottom-sheet`, `confirm-dialog`, `payment-badge`, `status-badge`, `switch`,
`textarea`).

Acceptance-criteria allocation: row 1 (cart) ⇒ C3-A1, A2, A3, A4, A5, A8; row 2 (orders) ⇒
C3-A1, A4, A8; row 3 (order detail) ⇒ C3-A1, A4, A6, A7, A8. Full AC text and the
per-criterion proof artefact are in §3 below; the selector-level contract that makes each
one testable lives in ADR §9.

### Reuse-only (read, never edit)

`shared/ui/{dialog (ModalDialog), button, input, label, badge, card, skeleton, state-views,
sticky-action-bar, overlay-behaviour}`; `features/storefront/{cart-store.ts, cart-context.ts,
StorefrontCartProvider.tsx}`; `shared/lib/{format, i18n, telegram}`; `shared/api/client`.

Editing any of those in this chunk is a scope violation — if a change looks necessary,
raise it to `architect` instead (see R-C3-6 for the one already known).

---

## 3. Acceptance criteria (EXECUTION_PLAN §Chunk 3(e), verbatim contract)

| # | Criterion | Proof artefact | Owner |
| --: | :--- | :--- | :--- |
| C3-A1 | 4 modes PASS on all 3 routes; cart screenshot shows ≥2 line items and the pinned footer | `report.json` + `contact-sheet.png` per route | `qasec` |
| C3-A2 | Checkout is idempotent: the same `idempotencyKey` never creates two orders; the key survives a retry | `test/storefront-cart.test.tsx` (`data-testid="idem"` probe) | `frontend` |
| C3-A3 | Stale price/stock from `POST …/cart/validate` surfaces as a **per-line** issue with a one-tap "adjust to available"; never a silent total change | `test/storefront-cart.test.tsx` | `frontend` |
| C3-A4 | 16 px inputs, every field labelled, errors via `aria-describedby`; phone/order code LTR-isolated | harness `input-font-size`; `test/rtl-audit.test.ts`; `test/storefront-order-detail.test.tsx` | `frontend`/`qasec` |
| C3-A5 | Address sheet: `z-40`, focus trap, 44 px rows, no background scroll leak | `test/customer-address-sheet.test.tsx`, `test/bottom-sheet.test.tsx`, `test/overlay-behaviour.test.tsx` | `frontend` |
| C3-A6 | Tracking timeline readable **without colour** (status pill always paired with a text label) | visual review + `test/storefront-order-detail.test.tsx` | `qasec` |
| C3-A7 | Cancel flow confirms before mutating (dialog `z-50`), then refetches | `test/storefront-order-detail.test.tsx` | `frontend` |
| C3-A8 | After the `STRICT_DIRS` collapse, `src/features/storefront` and `src/shared/ui` are folder-strict and clean | `pnpm --dir frontend tokens:check` => `0 error(s), 0 warning(s)` | `frontend` |

### Requirements traceability matrix

| AC | Component / file | Selector or API contract | Verification |
| --: | :--- | :--- | :--- |
| C3-A1 | all 3 pages + 3 fixtures | `li[data-step="1"]`, `a[href*="/orders/"]`, `main h1.tabular-nums`, `main ol > li` (ADR §9) | `ui:audit` ×3, `precondition.pass: true`, `unmatchedApi: []` |
| C3-A2 | `cart-store.ts` (frozen) + `StorefrontCartPage` submit | `Idempotency-Key: <idempotencyKey>` header on `POST …/orders` | `data-testid="idem"` stability across add/retry |
| C3-A3 | `StorefrontCartPage` line list | `validation.items[].{isAvailable, issue, availableStock}`; `data-issue` on `li`, `data-testid="cart-line-adjust"` | A3 test assertions in ADR §9.4 |
| C3-A4 | `CustomerAddressModal`, cart step 2, order h1 | `<Label htmlFor>` + `id` + `aria-describedby`; `dir="ltr"` + `[unicode-bidi:isolate]` | `input-font-size` harness check; `rtl-audit.test.ts` (whole `src`) |
| C3-A5 | `CustomerAddressModal` + `bottom-sheet.tsx` | `role="dialog" aria-modal`; scrim `bg-foreground/40`; panel `z-40` | `customer-address-sheet.test.tsx`, `bottom-sheet.test.tsx` |
| C3-A6 | `StorefrontOrderDetailPage` timeline | `ol > li[data-stage][data-stage-state]`, pill + `orders.stageDone/Current/Pending` text | visual review of contact sheet |
| C3-A7 | `StorefrontOrderDetailPage` + `confirm-dialog.tsx` | `ConfirmDialog` (ModalDialog, `z-50`) wrapping the reason field | `order-cancel-dialog` test id |
| C3-A8 | `check-design-tokens.mjs` `STRICT_DIRS` | 7 per-file storefront entries + 11 `shared/ui` entries removed, 2 folder entries added in the same commit | `tokens:check` 0/0 |

---

## 4. Out of scope (explicit)

- **Chunk 4/5 files** — `features/merchant/**` (incl. `MerchantLayout`, dashboard, orders,
  customers, settings, `merchant-state.ts`), `features/storefront/{StorefrontLayout,
  StorefrontCatalogPage, StorefrontProductDetailPage, ProductCardV2, StorefrontCartProvider,
  cart-context, cart-store}.ts(x)`, `features/auth/**`, `app/**`.
- **`shared/ui` files listed as reuse-only** above — in particular `dialog.tsx` keeps its
  existing `bg-black/55` line *with* its existing `design-tokens-allow` comment. Its scrim
  and `bottom-sheet.tsx`'s scrim will therefore differ until Chunk 5; that is recorded debt
  (R-C3-4), not a Chunk 3 defect.
- **Business logic**: no change to `cart-store.ts`, `StorefrontCartProvider`, `idempotencyKey`
  generation/rotation, `POST …/cart/validate` request body, the order payload, or the cancel
  state machine.
- **New dependencies**: none. No `@radix-ui/*`, no `headlessui`, no `vaul`, no icon packages.
- **CSS**: `index.css`, `styles/tokens.css` and the Tailwind config are untouched. CSS
  headroom is 680 B; this chunk adds **zero** new CSS.
- **i18n**: no new keys in `locales/{fa,en}.json` (parity is pinned by `i18n-parity.test.ts`).
  Every string rendered in this chunk already exists (verified for `storefront.checkout.*`,
  `storefront.addresses.*`, `orders.*`).
- **Router**: `app/router.tsx` already lazy-loads all three pages (`:51-63`); no route change.
- **Harness semantics**: `ui-visual-audit.mjs` unchanged. New fixtures must fit the existing
  §4.2 schema, which `test/audit-fixtures.test.ts` validates in Node.

---

## 5. Business-logic invariants (frozen — `frontend` must not "clean up")

| ID | Invariant | Where it lives |
| :--- | :--- | :--- |
| BL-1 | `idempotencyKey` comes from the cart store, is rotated on every mutation, and is sent as the `Idempotency-Key` header — never in the body, never regenerated at submit time. | `cart-store.ts`, `StorefrontCartPage.tsx:330-334` |
| BL-2 | `POST …/cart/validate` is the only source of price/stock truth for an authenticated session; `effectiveSubtotal/Shipping/Total` prefer `validation` over local values. | `:325, 431-443` |
| BL-3 | A validation issue is rendered **per line** and fixed by an explicit tap; the page must never auto-clamp quantity or rewrite a total because the server said so. | `:481-590` |
| BL-4 | Order payload shape is unchanged: `{items[{productId,quantity}], note, phone, addressId, shippingMethodId, paymentMethod}`. | `:335-346` |
| BL-5 | Cancel is a state-machine call, not a delete: `POST …/orders/{id}/cancel` with `{reason}`; the confirm gate is UI-only. | `StorefrontOrderDetailPage.tsx:163-192, 248-252` |
| BL-6 | Cart persistence is `sessionStorage` only, key `telegram-crm:cart:<slug>`; `localStorage` must stay empty (a test asserts `localStorage.length === 0`). | `cart-store.ts:38-40`, `test/storefront-cart.test.tsx:116` |
| BL-7 | A 404 on `GET …/orders/{id}` returns `null` and renders a not-found screen — never an error card, never a cross-customer leak. | `StorefrontOrderDetailPage.tsx:114-116, 220-234` |

A presentation refactor may move these lines; it may not change their behaviour. Any
invariant that must move gets called out in the PR body by `frontend`.

---

## 6. Budget (measured on this branch, not estimated)

`pnpm --dir frontend build && pnpm --dir frontend bundle:check` on the chunk tip:

```
entry JS    123,756 B <= 128,000 B  PASS (4,244 B headroom)  [index-*.js]
total JS    288,384 B <= 291,840 B  PASS (3,456 B headroom)  [33 files]
CSS           9,048 B <=   9,728 B  PASS (680 B headroom)
```

Per-route chunk weight today (gzip, from the same build):

| Chunk | raw | gzip |
| :--- | --: | --: |
| `StorefrontCartPage` | 31.29 kB | **7.33 kB** |
| `StorefrontOrderDetailPage` | 19.83 kB | **5.09 kB** |
| `StorefrontOrdersPage` | 3.41 kB | **1.38 kB** |

All three routes are `lazy()` (`app/router.tsx:51-63`), so this work cannot move the
**entry** number — it moves **total JS** only. Budget rule for this chunk: net **negative**
≥ 1,000 B gzip on these three chunks combined (target total ≤ 287,400 B), so Chunk 4
(the densest chunk) inherits ≈ 4.4 kB instead of 3.4 kB. The per-file deletion plan that
gets there is in ADR §7.

Also frozen: `tokens:check` must end at `0 error(s), 0 warning(s)` — today it is
`0 error(s), 1 warning(s)` and the single warning is
`frontend/src/shared/ui/bottom-sheet.tsx:65` (`bg-black/55`), i.e. this chunk's file.

---

## 7. Risks, blast radius, open questions

| ID | Risk / question | Impact | Decision in this design |
| :--- | :--- | :--- | :--- |
| R-C3-1 | `STRICT_DIRS` collapse (`src/features/storefront` + `src/shared/ui` as **folders**) makes every future file in those folders gate-blocking. A Chunk 4/5 file that still has a raw colour will now be an **error**. | A later chunk blocked at gate 3. | Collapse only what this chunk actually migrates: the 6 primitives listed. Verified today that after migrating them no file in either folder contains `bg-black`/hex/`rgb()` (the 1 remaining warning is the only hit). Chunk 4/5 must not add new hits. |
| R-C3-2 | Legacy alias classes (`bg-surface`, `bg-surface-elevated`, `text-success`, `border-border-strong`, `type-title`, `type-caption`) are defined in `index.css`, which Chunk 5 deletes. | If Chunk 3 keeps them, Chunk 5 blanks these three routes in one commit. | Migrate **all 59 occurrences** in the 10 files to `bg-card`/`bg-muted`/`text-success-foreground`/`border-border`/`text-page-title`(or `text-section-title`)/`text-caption`. Counted per file in ADR §7.1. Zero visual delta in light mode (verified mapping: `--surface` == `--card` `#FFFFFF`); intended delta in dark mode (`#111827` -> `#1A1A1E`) and in Telegram theme override. |
| R-C3-3 | `bottom-sheet.tsx` is `z-50` today but §5 says sheets are `z-40`. Changing it could alter stacking with the cart's own confirm dialog (`z-50`). | A sheet could cover a dialog. | Sheet -> `z-40`, `ConfirmDialog` -> `z-50` (unchanged); the two are never open at once (the address sheet unmounts before the delete-address confirm can render), so the order is never resolved at runtime. Verified in ADR §6. |
| R-C3-4 | Two scrims diverge: `dialog.tsx` `bg-black/55` (allow-listed) vs `bottom-sheet.tsx` `bg-foreground/40` (tokenised). | Visual inconsistency between dialog and sheet. | Accepted, recorded as debt for Chunk 5 (`--scrim` token). The alternative — a new `design-tokens-allow` comment — is forbidden by the brief and rejected in ADR §8. |
| R-C3-5 | The new `storefront-cart.json` fixture must stub **every** request the route makes or `unmatchedApi` fails the run. | A flaky red gate. | Fixture stub list is enumerated from the code paths in ADR §9.1 — exactly 5 (`POST /auth/telegram`, `GET /storefront/{slug}`, `GET .../shipping-methods`, `GET .../addresses`, `POST .../cart/validate`); the layout calls nothing else. Also `cart/validate` must return `isValid: true` with matching lines or the CTA renders disabled and the sheet never shows a sane total. |
| R-C3-6 | `textarea.tsx` uses `border-border` + `rounded-lg` while `input.tsx` uses `border-input` + `rounded-control`, so a form with both shows two control styles. | Visual drift inside one form section (§6.7). | Align `textarea.tsx` to the `input.tsx` contract (in scope, 16 lines total, no API change). `TextareaProps` stays `TextareaHTMLAttributes<HTMLTextAreaElement>`. |
| Q-C3-1 | Should the per-line "adjust to available" survive when `availableStock === 0`? | Wrong affordance. | No: `insufficient_stock && availableStock > 0` only (current behaviour, `:577`); an unavailable product renders the issue text alone. Keep. |
| Q-C3-2 | Group the orders list by status, or sort flat by date? | New test `storefront-orders-list.test.tsx` must pin one. | **Group by status** in a fixed order `Pending -> Confirmed -> Preparing -> Shipped -> Delivered -> Cancelled`, groups with no orders omitted, pagination still server-driven (`page`/`pageSize` 20). Rationale in ADR §7.4: the row grammar is the merchant manifest's, and grouping is the only structure that survives 20 rows without a column header. |
| Q-C3-3 | Does the cancel reason field stay? | Removing it changes the API payload. | Keep (`{reason}` is part of BL-5), but it moves **inside** the `ConfirmDialog` body; the inline expanding card is deleted. |
