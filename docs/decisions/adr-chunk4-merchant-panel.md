# ADR — Chunk 4: merchant panel (layout, dashboard, orders, customers)

- **Status:** ratified (Gate 1 approved)
- **Date:** 2026-12-02
- **Branch:** `feat/ui-chunk4-merchant-panel` @ `8ab79b92` (PR #21 merge)
- **Request:** `docs/requests/chunk4-merchant-panel.md`
- **Supersedes for budgeting:** estimates in `adr-chunk3-cart-checkout-orders.md` §7.6 (see §9 amendment)

## 1. Context

The merchant panel is the highest-density surface in the app and the only one whose redesign was deferred
to its own chunk. The three pages already exist and work (that is why this is a reshape, not a greenfield
build), they carry legacy markup from the pre-token UI, and the CSS/JS budgets are close to their ceilings.
The measured state at the branch point is: entry 123,779/128,000 B, **total JS 289,539/291,840 B (2,301 B
headroom)**, CSS 9,009/9,728 B. Chunk 3 consumed 1,091 B more than its own ADR projected, so this ADR budgets
against measurement and names the levers that pay for the redesign.

## 2. Decision summary

1. Reshape the five in-scope files; keep every behaviour that a merchant depends on today (payment review,
   timeline, tags, add customer, switch shop, 403 masking).
2. Adopt the reference grammar only where the frozen API can feed it: status tabs with **real** counts,
   in-card pagination, expanded-row detail (orders and customers) replacing the modal detail path, and an
   add-customer bottom sheet.
3. Do **not** build blocks the contract cannot feed: dashboard sales-target/chart/promo/growth map/per-product
   deltas, orders search (no `q` parameter), Export (no i18n key), New Order (no `POST /merchant/orders`).
   Each is recorded as an owner decision, not simulated with fake data.
4. Pay for the new UI by deleting what it replaces and by emitting shared list chrome once, under a per-file
   gzip allocation enforced after every page.
5. **Owner decisions — default applied (2026-12-02):** D-C4-1 (Export), D-C4-2 (New Order) and D-C4-3 (the five
   data-less dashboard blocks) stay **not built**, per request §7's unanswered-at-Gate-1 default. Any later
   chunk that adds them needs its own ADR amendment (an i18n key for Export, a `POST /merchant/orders`
   endpoint, or an aggregate-stats endpoint).
6. Ratification record: the contract, the §4 budget, the §7.6 re-baseline and the `TASKS.md` C4 rows were
   independently cross-checked by `default` on 2026-12-02 (35-point verification against `api.d.ts`,
   `contracts/openapi.json`, the locale files and `bundle:check` measurement — one inconsistency found and
   fixed: the request's customer fixture field list named `phoneNumber`/`totalOrders`/`totalSpent`/
   `lastOrderAt`, none of which exist in the frozen `CustomerDto`; corrected to the real fields).
   `architect`'s final ratification pass was skipped by owner instruction on 2026-12-02 after repeated
   provider outages (429/503); the draw.io data-flow diagram is deferred to a docs follow-up and is not a
   code gate.

## 3. Reuse map (no new primitives, no new dependencies)

| Need | Existing element |
| :--- | :--- |
| Row container, KPI tiles, sections | `shared/ui/card`, `shared/ui/button`, `shared/ui/input` |
| Status tabs / segmented control | `shared/ui/filter-chips` (radio semantics) or `shared/ui/segmented-control` if it exposes `role=tab`-compatible markup — **decided by implementation against the harness marker**; the marker requires `[role="tab"]` ≥4, so the chosen control must render real tab semantics without a new primitive |
| Row expansion | native `<button aria-expanded aria-controls>` + conditional region; no new overlay |
| Customer add / tag manage | `shared/ui/bottom-sheet` + `useOverlayBehaviour` (focus trap, scroll lock, BackButton) |
| Destructive confirm | `shared/ui/confirm-dialog` |
| Payment receipt zoom | `shared/ui/lightbox-image` |
| Sticky mobile action | `shared/ui/sticky-action-bar` (only if a page needs one; do not add where it is not used today) |
| Empty/error/loading | `shared/ui/state-views`, `shared/ui/skeleton` |
| Money/count/date | `shared/lib/format` (already used everywhere) |
| Status/payment badges | `shared/ui/status-badge`, `shared/ui/payment-badge` |

No `@apply`, no Tailwind config change, no new `cva` variant on a shared primitive.

## 4. Bundle strategy (binding)

### 4.1 Allocation (gzip -9 bytes; current measured at HEAD)

| File | Current | Cap | Δ cap | Primary lever |
| :--- | --: | --: | --: | :--- |
| `MerchantLayout` | 1,886 | 2,036 | +150 | L1 single nav renderer |
| `MerchantDashboardPage` | 2,636 | 3,186 | +550 | L4 no new queries, delete dead blocks |
| `MerchantOrdersPage` | 4,886 | 6,016 | +1,130 | L2 modal deletion + L3 shared chrome |
| `MerchantCustomersPage` | 4,697 | 5,017 | +320 | L3 shared chrome + sheet-form reuse |
| **sum** | **14,105** | **16,255** | **+2,150** | |

The allocation deliberately does **not** spend the whole 2,301 B: **151 B stays unallocated** as a contingency
for the final CI fix. `bundle:check` remains the only authority on the total ceiling; a file may exceed its cap
only by re-allocating reserve bytes in this table and recording it in the same commit.

**Re-allocation, 2026-12-02 (waves C4-B/C4-C; the §4.1 mechanism, applied to this table).** The orders page's
cap is re-allocated **5,636 → 6,016 B** (+380), paid from `MerchantCustomersPage`'s unspent allowance
(**5,397 → 5,017 B**): the aggregate cap stays **16,255 B**, the 151 B reserve stays unallocated, and
`ENTRY_MAX`/`TOTAL_JS_MAX`/`CSS_MAX` in `frontend/scripts/check-bundle-budget.mjs` are **unchanged**.
Measured on the final tree (`pnpm build`, then `gzip -9` per asset, `pnpm bundle:check`): layout 1,929 /
dashboard 2,634 / **orders 6,015** / customers 4,880 = **15,458 of 16,255 B**; entry **123,782/128,000**,
total JS **290,812/291,840**, CSS **9,009/9,728**.

### 4.2 Levers (each must be measured, not assumed)

- **L1 — one nav renderer.** The desktop sidebar and the mobile bottom bar currently build links twice from the
  same `NAV_GROUPS`. Render one `NavLink`/`aria-current` component and map it in both shells. Expected −120…−200 B
  on `MerchantLayout`, and it removes a class of drift bugs (two active-state implementations).
- **L2 — delete the modal detail path in orders.** `ModalDialog` + its open/close state is replaced by the
  expanded row. The detail markup moves, it is not copied; the dialog import leaves this chunk. Expected
  −250…−400 B on `MerchantOrdersPage` (the shared `dialog` chunk remains for other pages and is unaffected).
- **L3 — shared merchant list chrome.** Tabs + toolbar + row shell are used by both orders and customers. Emit
  them once from a new `features/merchant/MerchantListChrome.tsx` (or an equivalent single module) instead of
  writing the same JSX twice. Duplicated markup costs roughly double in compressed bytes because each page chunk
  is gzip-compressed independently. Expected −300…−450 B **combined**, which is what makes the per-file caps
  affordable (**+1,130/+320 B** after the §4.1 re-allocation recorded above).
  Any new file under `features/merchant/` must be added to `STRICT_DIRS` as a per-file entry so the token gate
  stays at 0 warnings.
- **L4 — dashboard stays query-identical.** No new endpoint, no new aggregate query: the 2×2/4-up grid continues
  to read the three existing `pageSize=1` totals. Delete the superseded render helpers and icon imports while
  reshaping; expected −80…−150 B, and the growth is header/delta markup only.
- **L5 — zero i18n growth.** Every new label must resolve to an **existing** key (`common.all`,
  `orders.statuses.*`, `orders.filterStatusLabel`, `orders.filterPaymentLabel`, `merchant.customers.*`,
  `merchant.dashboard.*`). Verified for the strings this chunk needs; no `locales/*.json` diff, so the 24.96 kB
  `i18n-ui` chunk does not move.
- **L6 — deferred features.** Export (needs a key), New Order (no endpoint), and the five dashboard blocks with
  no data are not built. This is not a saving to brag about; it is the difference between a 2,150 B reshape and
  a 4–5 kB overrun.

### 4.3 Measurement protocol

1. **Baseline is fixed**: the §4.1 "Current" column, measured from the clean branch HEAD with `pnpm build` +
   `gzip -9` per asset. Never compare against a dirty tree or a stale `dist/`.
2. After **each page** (layout → dashboard → orders → customers, or any order), run `pnpm build` and
   `pnpm bundle:check`, then record the four-file table. One page over its cap is cheap to revert; four pages
   over is not.
3. **Reclaim rule:** a page that exceeds its cap must first delete/hoist from the same chunk. If it still
   exceeds, re-allocate §4.1 explicitly (and note it in the PR body) or escalate to `default` **before** moving on.
4. **Forbidden:** raising `ENTRY_MAX`, `TOTAL_JS_MAX` or `CSS_MAX`, disabling the gate, or building with
   uncommitted generated files. A red `bundle:check` is a stop, not a warning.
5. **CSS:** the three pages may add at most 350 B of utility CSS in total (719 B headroom today; 369 B must
   remain for the Chunk 5 flips). No new CSS file, no `@apply`, no token change.

## 5. Layout and navigation

- Bottom nav keeps **exactly five** destinations (dashboard, products, orders, customers, settings) and is the
  mobile shell; desktop keeps the sidebar. Both render from one `NAV_GROUPS` source with `aria-current="page"`
  on the active destination and `pb-[env(safe-area-inset-bottom)]`.
- Header keeps the shop switcher and the skip link; z-scale stays 10/20/30/40/50, with sticky chrome at 30.
- The layout's redirect contract is unchanged: unauthenticated/reopen → `/auth`; authenticated without
  `activeTenant` → `/onboarding` (no tenants) or `/auth`.

## 6. Page decisions

### 6.1 Dashboard

Header → KPI grid (2-up base, 4-up `lg`) → "needs action" groups → recent orders / shop link, using only what
the three list queries already return. Growth is presentation only: delta typography, `tabular-nums`, 44 px
card targets. **Not built** (no data): sales target ring, chart, promo, growth map, per-product delta (D-C4-3).

### 6.2 Orders

Status tabs with real counts: six `pageSize=1&status=<S>` queries, `staleTime: 60_000`, enabled only on this
route, `total` per tab; "All" from the unfiltered list. A failed count query renders the tab with no number and
never blocks the list. Toolbar keeps the status chip filter and the payment chip filter (payment filtering is
page-scoped and labelled as such — the existing `orders.paymentFilterScopeHint` explains it). **No search**
(no `q` parameter) and **no Export/New Order** (D-C4-1/2). Rows render as `main ol > li` with a 44 px
expand button (`aria-expanded`, `aria-controls`), an expanded region containing the existing detail grid
(items, shipping, payment decision, timeline via `/orders/{id}` and `/history`), and in-card pagination.

### 6.3 Customers

Same grammar: tag filter, search (`q` exists), rows with 44 px expansion, in-card pagination, accent
"Add Customer" opening a bottom sheet (`POST /merchant/customers` exists), detail grid with `telegramUsername`
chat link (`https://t.me/<username>`), `tel:` fallback, tag add/remove via the existing tag endpoints. Rows must
carry `a[href^="https://t.me/"]` for the audit marker: the fixture supplies usernames; production falls back to
`tel:` when absent, unchanged from today.

### 6.4 Optimistic status transitions (C4-A5)

`onMutate`: cancel in-flight list queries, snapshot the cached page (and the affected count), patch the item's
status, return context. `onError`: restore the snapshot, show an inline `role="status"` message with the
problem detail; a 409 `concurrency_conflict` uses the existing message and triggers a refetch. Illegal
transitions are rejected before the request via `getNextOrderStatuses`, and terminal statuses have no action
buttons. No optimistic patch without a rollback path; no `role="alert"`.

## 7. Tenancy, errors and accessibility

- Every query key keeps the tenant prefix (`['merchant', tenantKey, …]`); no new fetch escapes it. Switching
  shops must not show the previous shop's rows — the tenant key is part of the cache identity.
- 403 renders a permission message (existing error surface), `NOT_FOUND` stays masked as today; neither retries.
  No diff to `shared/api/client.ts`; no retry storm (bounded retry policy untouched).
- 44 px minimum on every row action and tab; chevrons flip with `getDirection`; tabs use `role="tab"` +
  `aria-selected` and keyboard arrow navigation; expanded regions are labelled by their row.

## 8. STRICT_DIRS after this chunk

```js
export const STRICT_DIRS = [
  …Chunk 1–3 entries unchanged…,
  'src/features/merchant/MerchantLayout.tsx',
  'src/features/merchant/MerchantDashboardPage.tsx',
  'src/features/merchant/MerchantOrdersPage.tsx',
  'src/features/merchant/MerchantCustomersPage.tsx',
  'src/features/merchant/merchant-state.ts',
];
```

`src/features/merchant` **must not** become a folder entry: `MerchantProductsPage`, `MerchantSettingsPage`,
`CurrencyChangeWizard`, `ShippingMethodModal`, `category-slug.ts`, `currency-wizard-rules.ts` belong to Chunk 5.
Any new file created by this chunk is appended as its own per-file entry, so `tokens:check` stays 0 errors / 0 warnings.

## 9. Amendment to `adr-chunk3-cart-checkout-orders.md` §7.6

> **Superseded 2026-12-02.** The operative total-JS baseline is the measured value at `main` @ `8ab79b92`:
> **289,539 B of 291,840 B ⇒ 2,301 B headroom** for Chunk 4, not the ≈5.2 kB originally advertised nor the
> 2,365 B interim figure (the Chunk 3 CI accessible-name fix consumed 64 B). The authoritative per-page budget
> for Chunk 4 is §4.1 of `adr-chunk4-merchant-panel.md`; this section keeps the historical ledger only.

## 10. Risks and mitigations

| Risk | Mitigation |
| :--- | :--- |
| Redesign adds more markup than the caps allow | delete-first per page; `bundle:check` after each page; reclaim/hoist before proceeding; stop-and-escalate instead of raising the ceiling |
| Shared chrome extraction creates a new chunk plus duplicated imports | measure the four files after extraction, not the sum of raw source; if the shared module costs more than it saves, revert it and duplicate nothing — keep the smaller local implementation |
| Six count queries slow the orders page | `staleTime: 60_000`, `pageSize=1`, counts render independently; a failed count never blocks the list |
| Tab semantics break keyboard use | `role=tablist/tab`, roving `tabIndex`, arrow keys, `aria-selected`; pinned in `merchant-orders.test.tsx` |
| Optimistic transition leaves stale cache | snapshot + rollback + targeted invalidate on success; 409 forces refetch |
| Audit fixture drifts from the frozen DTO | `audit-fixtures.test.ts` validates ids/schema; stubs carry only `api.d.ts` fields; harness fails on unstubbed calls |

## 11. Consequences

The panel gains the reference grammar without new dependencies, without new strings and inside the hard ceiling.
The cost is honest scope: five dashboard blocks, orders search, Export and New Order are explicitly deferred and
recorded as owner decisions rather than faked. Chunk 5 inherits the remaining 151 B reserve plus whatever this
chunk does not spend, and the next ADR must re-baseline again after this merge.
