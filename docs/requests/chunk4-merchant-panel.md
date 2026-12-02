# Chunk 4 — Merchant panel: layout, dashboard, orders, customers (request + contract)

**Status:** Gate 1 (contract) — draft ratified by `architect`, implementation owned by `frontend`.
**Branch:** `feat/ui-chunk4-merchant-panel`, cut from `main` @ `8ab79b92cea6a7a970e03f3ce5fd54c5b28ddece` (PR #21 merge).
**Source of scope:** `docs/ui-reference/EXECUTION_PLAN.md` §5 "Chunk 4"; `DESIGN_SPEC.md`; `ADR-0004`.
**Owner decisions still open:** D-C4-1 (Export), D-C4-2 (New Order), D-C4-3 (dashboard reference blocks with no data) — see §7.

## 1. Scope lock

Frontend only. In scope: `src/features/merchant/{MerchantLayout,MerchantDashboardPage,MerchantOrdersPage,MerchantCustomersPage,merchant-state}.tsx|ts`,
plus new test files and three audit fixtures, plus the `STRICT_DIRS` addition and the docs in this chunk.

Out of scope and forbidden: backend code, `contracts/openapi.json`, `frontend/src/types/api.d.ts` (frozen),
`shared/api/client.ts`, any new dependency, any new i18n key or `locales/*.json` edit, any new
`design-tokens-allow`, `index.css`/`tokens.css`, `router.tsx`, `ui-visual-audit.mjs`, production deploy.
The six merchant files that belong to Chunk 5 (`MerchantProductsPage`, `MerchantSettingsPage`,
`CurrencyChangeWizard`, `ShippingMethodModal`, `category-slug.ts`, `currency-wizard-rules.ts`) must not be
edited, and `src/features/merchant` must **not** become a folder-level `STRICT_DIRS` entry.

## 2. Baseline (measured, not projected)

`bundle:check` at the branch HEAD (clean tree, `pnpm build`, gzip -9):

| Artifact | Current (B) | Hard max (B) | Headroom |
| :--- | --: | --: | --: |
| entry `index-*.js` | 123,779 | 128,000 | 4,221 |
| **total JS** (sum of every emitted `.js`) | **289,539** | **291,840** | **2,301** |
| CSS | 9,009 | 9,728 | 719 |

Per-chunk gzip for this chunk's four files:

| File | gzip now (B) |
| :--- | --: |
| `MerchantLayout` | 1,886 |
| `MerchantDashboardPage` | 2,636 |
| `MerchantOrdersPage` | 4,886 |
| `MerchantCustomersPage` | 4,697 |
| **sum** | **14,105** |

**The whole chunk may grow total JS by at most 2,301 B.** The per-page allocation and the levers that pay
for it are in `docs/decisions/adr-chunk4-merchant-panel.md` §4; they are binding, not advisory.

## 3. Routes, files, tests

| Route | Files |
| :--- | :--- |
| `/merchant` (layout) | `features/merchant/MerchantLayout.tsx` |
| `/merchant` (index) | `features/merchant/MerchantDashboardPage.tsx` |
| `/merchant/orders` | `features/merchant/MerchantOrdersPage.tsx` |
| `/merchant/customers` | `features/merchant/MerchantCustomersPage.tsx` |
| shared logic | `features/merchant/merchant-state.ts` |

Tests: existing `test/merchant-dashboard.test.tsx`, `merchant-orders.test.tsx`, `merchant-customers.test.tsx`,
`merchant-panel.test.tsx`, `v020b-checkout.test.ts`, read-only `app-shell.test.tsx` (may be extended only to
pin `aria-current` and ≤5 bottom-nav items); **new** `test/merchant-orders-detail.test.tsx` (expanded-row grid +
transition buttons, currently folded into the list test) and `test/merchant-tenancy.test.tsx`
(403/`NOT_FOUND` masking, no retry storm). Existing assertions may be strengthened or retargeted to the new
DOM **only** when the old selector pinned superseded markup; every such edit is named in the PR body with its
reason (Chunk 3 ADR §8 item 8 precedent).

## 4. Requirements

| # | Requirement | Proof |
| --: | :--- | :--- |
| C4-A1 | 4 modes (fa/en × light/dark) PASS on the 3 routes; KPI grid is 2-up at 375 px and 4-up only at `lg` | `report.json` + `contact-sheet.png` per route |
| C4-A2 | Every KPI/money/count/date value carries `tabular-nums`; primary figures use `text-primary` per §1 Tier-1 only | `test/merchant-dashboard.test.tsx`, `test/typography.test.ts` |
| C4-A3 | Status tabs show real counts (see §6.2); an empty filter renders `EmptyState`; a failed query renders `ErrorState` with retry | `test/merchant-orders.test.tsx`, `merchant-customers.test.tsx` |
| C4-A4 | Row expand/collapse keeps 44 px targets, no layout shift, chevron flips in RTL | harness `touch-targets`; `test/rtl-audit.test.ts` |
| C4-A5 | Status transitions are optimistic-safe: failure rolls back and shows a message; an illegal transition is rejected client-side | `test/merchant-orders.test.tsx`, `merchant-panel.test.tsx` |
| C4-A6 | Tenant isolation untouched: no new fetch keyed without tenant context; 403 renders a permission message, not a crash | `test/merchant-tenancy.test.tsx`; **no diff** to `shared/api/client.ts` |
| C4-A7 | Mobile bottom nav ≤5 items, `aria-current="page"` on the active tab, safe-area padding | `test/app-shell.test.tsx` + harness |
| C4-A8 | `tokens:check` 0 errors **and** 0 warnings with the 5 new strict merchant files | gate output |

Cross-cutting acceptance: no horizontal overflow at 360 px in any mode (harness); zero `[role=alert]` and zero
`[aria-busy=true]` at audit time; no new strings; no raw colour; no `100vh`/`h-screen`; no arbitrary z-index.

## 5. Audit plan (3 routes, build + preview)

Build once, preview the real bundle (not the dev server), then run the harness per route:

```bash
cd frontend
pnpm build
pnpm bundle:check            # must PASS with total <= 291,840 B
pnpm preview --port 4173 --strictPort &     # serve dist
# /merchant
pnpm ui:audit -- --base-url http://127.0.0.1:4173 --route /merchant --mock-tma \
  --fixtures scripts/audit-fixtures/merchant-dashboard.json --out-dir /tmp/ui-audit/c4-dashboard
# /merchant/orders
pnpm ui:audit -- --base-url http://127.0.0.1:4173 --route /merchant/orders --mock-tma \
  --fixtures scripts/audit-fixtures/merchant-orders.json --out-dir /tmp/ui-audit/c4-orders
# /merchant/customers
pnpm ui:audit -- --base-url http://127.0.0.1:4173 --route /merchant/customers --mock-tma \
  --fixtures scripts/audit-fixtures/merchant-customers.json --out-dir /tmp/ui-audit/c4-customers
```

| Route | Marker asserted (`expect.selector` / `expect.min`) | Preconditions |
| :--- | :--- | :--- |
| `/merchant` | `main ul > li` ≥4 (KPI grid), `main a[href="/merchant/orders"]` ≥1, forbid `[role=alert]`, `[aria-busy=true]` | session with `activeTenant`; products/orders/customers list stubs with non-zero totals |
| `/merchant/orders` | `main ol > li` ≥3, `[role="tab"]` ≥4, forbid `[role=alert]` | ≥3 orders spanning Pending/Paid/Cancelled; one with a history timeline; count stubs per status |
| `/merchant/customers` | `a[href^="https://t.me/"]` ≥3, `input[type="search"]` ≥1 | every listed customer carries `telegramUsername`; 2 tags attached |

`expect.min` must be ≥1 and match at least the documented count. The harness fails a mode on any unstubbed
`/api/**` request (501), so every call the page makes must be in the fixture.

## 6. Fixtures and data

### 6.1 Fixture files (`frontend/scripts/audit-fixtures/`)

Three new files: `merchant-dashboard.json`, `merchant-orders.json`, `merchant-customers.json`.
Rules (enforced by `test/audit-fixtures.test.ts`): top-level keys only `name|session|storage|api|expect|interact`;
`session` seeded with a valid token, `tenants` array and explicit `activeTenant` (a Merchant shop);
`api` is an array of stubs, each path under `/api/v1/`, matching is by method + pathname + **query subset**;
every `id` anywhere is a UUIDv4; `expect.min` ≥1; no password key or value.

Required DTO fields per stub follow the frozen `src/types/api.d.ts`:

- `GET /api/v1/merchant/products?page=1&pageSize=1` → `PagedResultOfProductDto`, `total` non-zero.
- `GET /api/v1/merchant/orders?page=1&pageSize=…` → `PagedResultOfOrderSummaryDto`; each item carries
  `id, orderNumber, customerId, customerDisplayName, status, subtotalAmount, shippingAmount, totalAmount,
  currency, paymentMethod, paymentStatus, shippingCity, carrierName, trackingCode, note, placedAt, rowVersion`.
- `GET /api/v1/merchant/orders?page=1&pageSize=1&status=<S>` → same paged shape with `total` = count of that
  status (6 stubs: Pending, Confirmed, Preparing, Shipped, Delivered, Cancelled).
- `GET /api/v1/merchant/orders/{id}` → `OrderDetailDto` (items, shipping, payment, timeline as the contract defines).
- `GET /api/v1/merchant/orders/{id}/history` → `OrderStatusHistoryDto[]` for the expanded row
  (`fromStatus`, `toStatus`, `actorRole`, `reason`, `occurredAt`).
- `GET /api/v1/merchant/customers?page=1&pageSize=…` → `PagedResultOfCustomerDto`; each item carries exactly
  `id, telegramUserId, telegramUsername, displayName, phone, notes, tags, createdAt, updatedAt` — the frozen
  DTO has **no** per-customer stats (`totalOrders`/`totalSpent`/`lastOrderAt` do not exist), so none may be
  stubbed or displayed. The chat link uses `telegramUsername` → `https://t.me/<username>`, `phone` → `tel:`,
  else no link (`resolveChatHref`); there is no `phoneNumber` field.
- `GET /api/v1/merchant/tags` → tag list for the filter/manage sheet.
- `GET /api/v1/merchant/customers/{id}/orders` → the customer's order rows for the detail grid, as the paged
  `PagedResultOfCustomerOrderDto` (`CustomerOrderDto`: `id, orderNumber, status, totalAmount, note, placedAt`).

No stub may invent a field that is not in `api.d.ts`; the fixture is a client of the frozen contract, not a wish list.

### 6.2 Tabs and counts (C4-A3)

Counts are **real totals**, obtained with six cached `pageSize=1&status=<S>` queries (one per status,
`staleTime: 60_000`, `enabled` only on `/merchant/orders`), reading `total`. A failing count query must render
the tab **without** a count (never a fake `0`) and must not block the list. The "All" tab uses the unfiltered
list's `total`. This is the only extra-request pattern allowed in this chunk; it is budgeted in the ADR.

### 6.3 Data-availability matrix

| Reference block | Data source | Decision |
| :--- | :--- | :--- |
| Dashboard KPI 2×2 grid | products/orders/customers list `total` (existing calls, `pageSize=1`) | build; 2-up base, 4-up `lg` |
| "Needs action" list | `GET /merchant/orders?status=Pending` + payment status filter (existing) | build (existing behaviour, restyled) |
| Shop link | session `activeTenant.slug` via `buildOpenInTelegramUrl` | keep |
| Sales-target ring / chart / promo banner / growth map / per-product delta | **no endpoint or field** in the frozen contract | **not built — no data** (D-C4-3) |
| Orders status tabs + counts | `GET /merchant/orders` per status (§6.2) | build |
| Orders toolbar search | list endpoint has no `q` parameter (only `page/pageSize/status/customerId`) | **not built for orders** — no server-side search; do not fake client-side filtering across pages |
| Orders toolbar Filter | `status` + `paymentStatus` client-side chips (payment filter is client-side over the page) | build, existing semantics |
| Orders toolbar Export | no existing i18n key; adding one is forbidden | **not built** (D-C4-1); mechanism documented in ADR §6 |
| Orders accent "New Order" | no `POST /merchant/orders` in the contract | **not built** (D-C4-2) |
| Order expanded row | `GET /merchant/orders/{id}` + `/history` | build; replaces the modal path |
| Customers toolbar search | `GET /merchant/customers?q=` (exists) | build |
| Customers "Add Customer" | `POST /merchant/customers` (exists) | build as a bottom sheet |
| Customer detail grid | `GET /merchant/customers/{id}` + `/orders` + tags endpoints | build |
| Chat link | `telegramUsername` → `https://t.me/<username>`; `phoneNumber` → `tel:`; else no link | build (existing `resolveChatHref`) |

## 7. Owner decisions (do not implement until answered)

- **D-C4-1 Export:** the reference shows Export, but no locale key exists and `locales/*.json` is locked.
  Proposal: defer to Chunk 5 with one new key, client-side CSV of loaded rows, zero dependency.
- **D-C4-2 New Order:** no `POST /merchant/orders`; the merchant cannot create orders. Proposal: not built.
- **D-C4-3 Dashboard blocks with no data:** sales target, chart, promo, growth map and per-product deltas have no
  endpoint. Proposal: not built; a later backend chunk may add an aggregate endpoint.

Default if unanswered at Gate 1: all three stay **not built**, recorded in the ADR, and the chunk ships without them.

## 8. What NOT to do

1. No new dependency, no new `design-tokens-allow`, no raw colour/physical class/`100vh`/arbitrary z-index.
2. No new i18n key and no locale edit; reuse verified existing keys only.
3. No backend/contract/api.d.ts change; no `shared/api/client.ts` diff.
4. No new fetch without tenant key (`['merchant', tenantKey, …]`).
5. No `role="alert"` for derived conditions; no new `aria-live`.
6. No fake client-side pagination, search or counts; no invented data.
7. No edits outside the 5 files + 3 fixtures + the two new tests + `STRICT_DIRS` + docs; the six Chunk 5 files are untouchable.
8. No raising `ENTRY_MAX`/`TOTAL_JS_MAX`/`CSS_MAX`; a budget overrun is a stop-and-escalate event.
9. No commit, push or PR before the owner approves the gate report and contact sheets.

## 9. Definition of done

- `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm tokens:check` (0/0), `pnpm bundle:check` (total ≤ 291,840 B)
  all green on a clean build; three `ui:audit` runs exit 0 with the documented markers.
- Per-page gzip deltas recorded against §2 and each inside its ADR allocation.
- `STATUS.md` carries the PR #21 merge record and the chunk result; `TASKS.md` carries the C4 task rows.
- Owner has seen the three contact sheets; `devops` then commits, pushes and opens the PR.
