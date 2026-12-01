# telegram-crm — UI execution plan (5 chunks)

| Field | Value |
| :--- | :--- |
| **Status** | Draft execution plan — `docs` only, uncommitted |
| **Owner** | `architect` (this document); `frontend` implements; `qasec` verifies; `devops` owns git/GitHub |
| **Branch inspected** | `feat/ui-foundation-step3` @ `d1073c3` (clean working tree at time of writing) |
| **Scope** | Migrate every route in `frontend/src/app/router.tsx` from the legacy v0.2.5 layer (`src/shared/ui`, `type-*`, `bg-surface*`, `--success/--warning`) to the DESIGN_SPEC v1 layer (`src/components/ui` + `src/styles/tokens.css`), then delete the legacy CSS. |
| **Hard constraints** | No source edits from this document. No PR/commit/push from `architect`. Every `.tsx` change obeys `docs/ui-reference/DESIGN_SPEC.md` + `/home/ubuntu/.hermes/skills/software-development/telegram-miniapp-ui/SKILL.md`. |
| **Non-goals** | API contract changes, `TmaOnlyGate` behaviour, `EntryRedirect` logic, `== null` rules, `localStorage` write policy, new runtime dependencies. |

---

## Table of contents

1. [How to read this plan](#1-how-to-read-this-plan)
2. [Verified ground truth](#2-verified-ground-truth)
3. [Cross-chunk ordering and dependencies](#3-cross-chunk-ordering-and-dependencies)
4. [Shared instrumentation: audit harness v2](#4-shared-instrumentation-audit-harness-v2)
5. [Chunk 1 — App shell, navigation, theme/language, `/auth`](#chunk-1--app-shell-navigation-themelanguage-auth)
6. [Chunk 2 — Storefront showcase: catalog + product detail](#chunk-2--storefront-showcase-catalog--product-detail)
7. [Chunk 3 — Cart, checkout, customer order tracking](#chunk-3--cart-checkout-customer-order-tracking)
8. [Chunk 4 — Merchant panel: dashboard, orders, customers](#chunk-4--merchant-panel-dashboard-orders-customers)
9. [Chunk 5 — Merchant panel: products, account/settings, legacy CSS deletion](#chunk-5--merchant-panel-products-accountsettings-legacy-css-deletion)
10. [Completeness matrix](#6-completeness-matrix)
11. [Per-chunk delivery gate checklist](#7-per-chunk-delivery-gate-checklist)
12. [Risks](#8-risks)
13. [Open questions and corrections to the brief](#9-open-questions-and-corrections-to-the-brief)
14. [Traceability](#10-traceability)
15. [Owner decisions and pre-implementation notes](#11-owner-decisions-and-pre-implementation-notes)

---

## 1. How to read this plan

Each `## Chunk N` section has exactly five subsections:

| Letter | Question it answers |
| :--- | :--- |
| **a** | Which routes and which **real** files in `frontend/src/` (plus their tests) move in this chunk. |
| **b** | Which `/home/ubuntu/ui-kit-refs/manifest.json` sections and `docs/ui-reference/templates/*.ref.tsx` files are the visual reference — and where nothing exists, what the fallback is. |
| **c** | The exact `STRICT_DIRS` value at the **end** of the chunk (cumulative). |
| **d** | The exact `ui:audit` invocation per route, its data source, fixture name, preconditions, and the non-empty DOM marker the harness must assert. |
| **e** | Checkable acceptance criteria and the regression tests that must run. |

Two rules hold everywhere:

- **Ownership is exclusive.** Every file under `src/app`, `src/features`, `src/shared`, `src/components/ui` appears exactly once in the matrix in §6.1. A later chunk may *read* an earlier chunk's file but must not restyle it; if it needs a variant, it adds one via `cva` in `src/components/ui/` (owner: Chunk 1 baseline) and records it.
- **The gate is cumulative and monotonic.** Once a directory is in `STRICT_DIRS`, it never leaves, and its warning count must be zero at the end of every later chunk.

---

## 2. Verified ground truth

Everything below was read out of the working tree, not from memory.

### 2.1 Routes — 16 route entries in `frontend/src/app/router.tsx` (176 lines)

| # | Path | Element chain | Chunk |
| --: | :--- | :--- | :--- |
| 1 | `/` | `EntryRedirect` | 1 |
| 2 | `/auth` | `AuthPage` | 1 |
| 3 | `/onboarding` | `OnboardingPage` | 1 |
| 4 | `/merchant` | `TmaOnlyGate > LazyRoute > MerchantLayout` (layout route) | 1 (gate/plumbing) / 4 (layout) |
| 5 | `/merchant` (index) | `LazyRoute > MerchantDashboardPage` | 4 |
| 6 | `/merchant/products` | `MerchantProductsPage` | 5 |
| 7 | `/merchant/orders` | `MerchantOrdersPage` | 4 |
| 8 | `/merchant/customers` | `MerchantCustomersPage` | 4 |
| 9 | `/merchant/settings` | `MerchantSettingsPage` | 5 |
| 10 | `/s/:shopSlug` | `TmaOnlyGate > LazyRoute > StorefrontLayout` (layout route) | 2 |
| 11 | `/s/:shopSlug` (index) | `StorefrontCatalogPage` | 2 |
| 12 | `/s/:shopSlug/products/:productId` | `StorefrontProductDetailPage` | 2 |
| 13 | `/s/:shopSlug/cart` | `StorefrontCartPage` | 3 |
| 14 | `/s/:shopSlug/orders` | `StorefrontOrdersPage` | 3 |
| 15 | `/s/:shopSlug/orders/:orderId` | `StorefrontOrderDetailPage` | 3 |
| 16 | `*` | `<Navigate to="/" replace />` | 1 |

Router facts that constrain the plan (verified in the file):

- `AuthPage` and `OnboardingPage` are **statically imported** — they live in the entry bundle. `MerchantLayout`, all 5 merchant pages, `StorefrontLayout` and all 5 storefront pages are `lazy()`.
- Both authenticated trees are wrapped in `TmaOnlyGate`; `/auth` and `/onboarding` are **outside** the gate.
- `MerchantLayout` redirects to `/auth` when `status === 'unauthenticated' | 'reopen_required'`, and to `/onboarding` when `session.tenants.length === 0` (verified `MerchantLayout.tsx:79-86`).

### 2.2 File inventory (verified with `find`)

| Area | Count | Notes |
| :--- | --: | :--- |
| `src/app/` | 7 code files + `.gitkeep` | `App.tsx`, `EntryRedirect.tsx`, `LazyRoute.tsx`, `TmaOnlyGate.tsx`, `providers.tsx`, `router.tsx`, `tma-entry.ts` |
| `src/features/auth/` | 4 | `AuthPage`, `AuthProvider`, `OnboardingPage`, `auth-context` |
| `src/features/merchant/` | 11 | see §6.1 |
| `src/features/storefront/` | 12 | see §6.1 |
| `src/shared/api/` | 3 | `client.ts`, `session.ts`, `uploads.ts` |
| `src/shared/lib/` | 6 | `ThemeProvider`, `cn`, `format`, `i18n`, `telegram`, `theme-context` |
| `src/shared/ui/` | 22 | legacy primitives, see §6.1 |
| `src/components/ui/` | 9 | new primitives + `index.ts` barrel (already strict) |
| `src/test/` | 37 `*.test.ts(x)` + `setup.ts` | vitest reported 38 files / 385 tests at step 3 |
| `src/index.css` | 171 lines / **5,284 B** | legacy v0.2.5 layer still in force |
| `src/styles/tokens.css` | **6,695 B** | DESIGN_SPEC v1 tokens, imported *before* the legacy `:root` |

### 2.3 What `src/index.css` actually contains (this defines "legacy v0.2.5 CSS")

| Lines | Block | Fate in Chunk 5 |
| :--- | :--- | :--- |
| 1-13 | `@import "tailwindcss"`, two `@source not` exclusions, `@import './styles/tokens.css'` | **keep** |
| 15-37 | legacy `:root` (Telegram-first v0.2.5 values: `--surface`, `--surface-elevated`, `--secondary`, `--border-strong`, `--success`, `--warning`, `--radius`) | **delete** after aliasing (§Chunk 5) |
| 39-58 | legacy `.dark` block | **delete** |
| 60-79 | legacy `@theme inline` (v0.2.5 colour + radius mapping) | **delete** |
| 81-112 | `@layer base` (border-color default, font stacks, `overflow-x: clip`, focus ring) | **keep**, minus duplicated declarations |
| 114-139 | `.type-display/.type-title/.type-body/.type-caption` inside `@layer components` | **move** to `tokens.css`, delete here |
| 141-160 | `.tabular-nums`, `.safe-top`, `.safe-bottom`, `.no-scrollbar` | **keep** (move next to the type roles) |
| 162-171 | `prefers-reduced-motion` reset | **keep** |

Legacy utilities are still load-bearing — measured usage in `src/**/*.tsx` excluding tests: `bg-surface` 63, `surface-elevated` 34, `type-caption` 73, `type-title` 23, `text-success` 21, `bg-warning` 9, `bg-success` 8, `text-warning` 8, `border-strong` 6, `type-body` 5, `safe-bottom` 5, `bg-secondary` 4, `type-display` 3, `text-secondary` 3. Chunk 5 therefore **aliases** rather than rewrites: each legacy name is re-declared in `tokens.css` as `var(<DESIGN_SPEC token>)`, so no page changes and no new colour literals appear.

### 2.4 Gates that exist today

| Gate | Command | Current state |
| :--- | :--- | :--- |
| typecheck | `pnpm --dir frontend typecheck` | 0 |
| lint | `pnpm --dir frontend lint` | 0 |
| tokens | `pnpm --dir frontend tokens:check` | 0 errors, 4 pre-existing warnings (`src/shared`) |
| tests | `pnpm --dir frontend test` | 38 files / 385 tests |
| build | `pnpm --dir frontend build` | 0 |
| bundle | **no automation** — measured by hand (`gzip -9`) | entry 121,717 B / total JS 283,076 B / CSS 9,060 B |
| visual audit | `pnpm --dir frontend ui:audit -- --base-url … --route … [--out-dir …] [--mock-tma]` | works for `/auth` only; no API mocking, no session seeding |

Budgets (`DESIGN_SPEC.md` §7): Entry JS **128,000 B** (125 kB), total JS **291,840 B** (285 kB), CSS **9,728 B** (9.5 kB) during migration → **8,704 B** (8.5 kB) at the end of Chunk 5.

`check-design-tokens.mjs` (167 lines) exports `STRICT_DIRS = ['src/components/ui']` and classifies a hit as `error` when the relative path equals a strict entry or starts with `entry + '/'` — so **file paths work as strict entries**, which is what lets a folder become strict only when every file in it has been migrated.

### 2.5 References available

`manifest.json` `sections` keys (exact, verified): `dashboard`, `orders-list`, `order-detail`, `customers-list`, `customer-detail`, `products-list`, `product-create`, `product-edit`, `account-profile`, `account-security`, `settings`.
Screens present: 8 screens × 2 themes = 16 PNGs (dashboard, orders, customers, product-list, add-product, edit-product, account-profile, account-security). **There is no storefront, cart, checkout, auth or onboarding reference.**

`docs/ui-reference/templates/` (4 files, all marked "REFERENCE ONLY — not part of the build"): `storefront-header.ref.tsx` (5,350 B), `product-card.ref.tsx` (5,093 B), `product-detail.ref.tsx` (8,780 B), `cart-summary.ref.tsx` (10,392 B).

### 2.6 The audit gap (stated plainly)

`ui-visual-audit.mjs` (731 lines) today: 4 modes (`fa|en × light|dark`), viewport 375×812 dsf2, forcing via `sessionStorage['telegram-crm:lang']` / `['telegram-crm:theme']`, `--mock-tma` injecting a **fake, unsigned** `initData`, then 5 checks (`no-horizontal-scroll`, `touch-targets`, `input-font-size`, `direction-and-images`, `sticky-header-z-order`), `report.json`, 4 PNGs, `contact-sheet.png`, exit 0/1/2.

Consequences, unsoftened:

1. **No API mocking.** Every page hits the real `/api/v1/**`. With the backend down, data pages render `ErrorState` (`role="alert"`) or `EmptyState`.
2. **The mock `initData` cannot authenticate.** `POST /api/v1/auth/telegram` verifies the HMAC, so an unsigned `hash=mock` yields 401 → `AuthProvider` sets `unauthenticated` → `MerchantLayout` immediately `<Navigate to="/auth">`, and storefront order pages render "login required". A naïve audit of `/merchant/orders` would photograph `/auth`.
3. **No precondition gate.** A screenshot of a skeleton or an error card passes all five geometric checks — green report, meaningless image. This is the exact failure mode the brief calls out.

§4 defines the one shared instrumentation change that fixes all three, delivered as the **first task of Chunk 1** (it touches `frontend/scripts/`, never `src/`).

---

## 3. Cross-chunk ordering and dependencies

```
Chunk 1  shell + /auth + harness v2 + bundle:check script
   │  (hard prerequisite for every other chunk: without fixtures/session seeding,
   │   no authenticated route can be audited at all)
   ├──> Chunk 2  storefront shell/catalog/PDP  (+ cart store infra)
   │        └──> Chunk 3  cart/checkout/tracking  (needs cart store + layout from C2)
   ├──> Chunk 4  merchant layout/dashboard/orders/customers (needs nothing from C2/C3,
   │              but must run after C1 for the token baseline)
   └──> Chunk 5  merchant products/settings/account + legacy CSS deletion
                (needs C1–C4 complete: cannot delete legacy CSS while any page
                 still depends on the legacy token names)
```

| Dependency | Why it is real |
| :--- | :--- |
| C1 → C2, C3, C4, C5 | Fixture-driven audit + session seeding + `bundle:check` exist only after C1. |
| C2 → C3 | `StorefrontCartProvider`/`cart-store` are mounted by `StorefrontLayout` (C2); the cart page (C3) consumes them. |
| C2/C3 → C3 audit | The cart-detail screenshot needs an authenticated session **and** a pre-seeded cart (`sessionStorage['telegram-crm:cart:noor-gallery']`). |
| C1–C4 → C5 | Legacy CSS deletion is only safe when no unmigrated page uses `bg-surface*`, `text-success`, `type-*`, `--border-strong`. |
| C5 → bucket | `DESIGN_SPEC.md` §7 must be reverted 9.5 kB → 8.5 kB in the same change; `typography.test.ts` and `tokens.test.ts` must be re-pointed (they parse `index.css`). |

Non-overlapping chunks 2 and 4 may run in parallel after C1 (the token gate is per-file, so the two `STRICT_DIRS` sets do not collide). C3 must wait for C2. C5 must run last.

---

## 4. Shared instrumentation: audit harness v2

Delivered inside **Chunk 1** (task C1-1). Files touched: `frontend/scripts/ui-visual-audit.mjs` (modify), `frontend/scripts/audit-fixtures/*.json` (add), `frontend/scripts/check-bundle-budget.mjs` (add), `frontend/package.json` (one script line: `"bundle:check": "node scripts/check-bundle-budget.mjs"`). No `dependencies`/`devDependencies` change; no `src/` change.

### 4.1 New CLI flags (additive — existing invocations keep working)

| Flag | Meaning |
| :--- | :--- |
| `--fixtures <path>` | JSON scenario (schema below). Enables route interception + storage seeding + precondition gate. |
| `--init-data <raw>` | Real-stack path: inject a **server-signed** `initData` (what `frontend/e2e/full-stack.mjs` already builds with `TELEGRAM_BOT_TOKEN`). Mutually exclusive with `--fixtures`. |
| `--expect <selector>` / `--expect-min <n>` | Manual override of the fixture's readback assertion. |
| `--out-dir <dir>` | Unchanged. |

### 4.2 Fixture schema (`frontend/scripts/audit-fixtures/<name>.json`)

```json
{
  "name": "merchant-orders",
  "session": {
    "accessToken": "audit-token",
    "expiresAt": "2027-01-01T00:00:00.000Z",
    "user": { "id": "11111111-1111-4111-8111-111111111111", "firstName": "Noor", "lastName": "Merchant", "username": "audit_bot", "languageCode": "fa" },
    "tenants": [ { "id": "22222222-2222-4222-8222-222222222222", "slug": "noor-gallery", "name": "گالری نور", "role": "owner", "defaultLanguage": "fa", "currency": "IRR", "logoUrl": null, "defaultProductImageUrl": null, "miniAppUrl": "https://t.me/audit_bot/noor-gallery" } ],
    "activeTenant": { "…": "same object" }
  },
  "storage": { "sessionStorage": { "telegram-crm:cart:noor-gallery": "…" } },
  "api": [
    { "method": "GET",  "path": "/api/v1/merchant/orders", "query": { "page": "1" }, "status": 200, "json": { "items": [], "page": 1, "pageSize": 20, "total": 0 } }
  ],
  "expect": { "selector": "main ol > li", "min": 3, "url": null, "forbid": ["[role=alert]", "[aria-busy=true]"] },
  "interact": [ { "role": "button", "name": { "fa": "محصول جدید", "en": "New product" }, "waitFor": "#product-name" } ]
}
```

Semantics the implementation must honour:

1. **Storage seeding** happens in `context.addInitScript`, *before* the first render, and must not clobber the two mode keys (`telegram-crm:lang`, `telegram-crm:theme`) that the harness already sets — the session key is `telegram-crm:session` (`shared/api/session.ts`) and must pass `isValidSession()`; the cart key is `telegram-crm:cart:<slug.toLowerCase()>` (`cart-store.ts:33-35`).
2. **`page.route('**/api/**', handler)`** installed after `newPage()` and **before** `page.goto()`. Match on method + pathname (+ optional `query` subset). Fulfil with `status` + `JSON.stringify(json)` and `content-type: application/json`. The glob covers every `/api/**` path; the fixture's own `api[].path` values (all `/api/v1/...`) are the match keys.
3. **Unmatched `/api/**` requests must fail loudly**: fulfil `501` with `{ "code": "audit_no_fixture", "path": "…" }`, append to `modes[mode].unmatchedApi[]`, and fail the mode. A silent passthrough would re-create the "green report, wrong screenshot" bug.
4. **Precondition gate**, run after the existing readiness wait (`html[lang]`, `html[dir]`, dark class, `#root` non-empty) and after any `interact` steps:
   - only **rendered** matches count: an element counts toward `expect.min` only when it has no `[hidden]` ancestor, computed `display`/`visibility` is not `none`/`hidden`/`collapse`, its rect has non-zero area and `offsetParent !== null` (a `position: fixed` node is judged by its painted rect). The gate is `visible >= expect.min` (default `1`) and the detail reads `N matched / M visible (min K)`;
   - every `forbid` selector returns 0 matches (default `["[role=alert]", "[aria-busy=true]"]` — `ErrorState` is `role="alert"` at `shared/ui/state-views.tsx:72`, `SkeletonGroup` carries `aria-busy="true"`, verified);
   - if `expect.url` is set, `page.url()` must end with it.
   Recorded as `modes[mode].precondition = { pass, detail }` **outside** `checks` so the documented five-key contract (`ui-foundation-step3.md` §4.4/§4.5) is untouched. A precondition failure sets `modes[mode].pass = false` and pushes `{ "check": "precondition", "selector": "…", "detail": "…" }` into `failures[]` → exit `1`.
5. **`interact`** is a click-by-role list with per-language accessible names, resolved from the fixture (`options.lang`), then `waitFor` the follow-up selector. This is how add/edit-product **modals** are photographed without touching page code.
6. **Images**: every fixture image URL is a `data:image/png;base64,…` 1×1 PNG constant (same 68-byte PNG `e2e/full-stack.mjs` uses), so `direction-and-images` (broken-image check) stays honest and no network is involved.

### 4.3 Fixture inventory (all under `frontend/scripts/audit-fixtures/`)

| File | Used by chunk | Seeds | Stubs |
| :--- | :--- | :--- | :--- |
| `shell-auth-anon.json` | 1 | nothing (audited **without** `--mock-tma`, no auth call fires) | — |
| `shell-auth-select-shop.json` | 1 | session with 2 tenants + activeTenant | — |
| `shell-onboarding.json` | 1 | session with `tenants: []`, `activeTenant: null` | — |
| `onboarding-advanced.json` | 1 | same session as `shell-onboarding` | same + `interact` click `Advanced settings` → `waitFor "#shop-lang"` (covers `#shop-lang` / `#shop-currency`) |
| `root-redirect.json` | 1 | session with activeTenant | — |
| `storefront-catalog.json` | 2 | — (public) | `GET /api/v1/storefront/noor-gallery`, `…/categories`, `…/products`, `…/products/{id}` |
| `storefront-catalog-empty.json` | 2 | — | same, `items: []`, `total: 0` (branch proof, run once) |
| `storefront-catalog-404.json` | 2 | — | `GET /api/v1/storefront/noor-gallery` → 404 (not-found screen proof, run once) |
| `storefront-product-detail.json` | 2 | — | shop + one product + images |
| `storefront-cart.json` | 3 | session + `telegram-crm:cart:noor-gallery` with 2 lines | shop, `…/shipping-methods`, `…/addresses`, `POST …/cart/validate` |
| `storefront-orders.json` | 3 | session | shop, `…/orders` (3 items) |
| `storefront-order-detail.json` | 3 | session | shop, `…/orders/{id}` |
| `merchant-dashboard.json` | 4 | session + activeTenant | `GET /api/v1/merchant/{products,orders,customers}` |
| `merchant-orders.json` | 4 | session + activeTenant | `GET /api/v1/merchant/orders`, `…/orders/{id}` |
| `merchant-customers.json` | 4 | session + activeTenant | `GET /api/v1/merchant/{customers,tags}`, `…/customers/{id}`, `…/customers/{id}/orders` |
| `merchant-products.json` | 5 | session + activeTenant | `GET /api/v1/merchant/{products,categories}`, `…/products/{id}/images` |
| `merchant-product-create.json` | 5 | session + activeTenant | same + `interact` click `New product` → `waitFor` product form |
| `merchant-product-edit.json` | 5 | session + activeTenant | same + `interact` click `Edit product` |
| `merchant-settings.json` | 5 | session + activeTenant | `GET /api/v1/merchant/{shop,shipping-methods,settings}` |

**Real-stack variant (mandatory once per chunk, `qasec`):** `docker compose -f infrastructure/docker-compose.yml --env-file .env up -d --build --wait`, seed with `node e2e/full-stack.mjs` (needs `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`), then re-run `ui:audit --base-url http://localhost:8080 --route <route> --init-data <signed raw initData>`. This proves the fixtures are not lying. Fixtures are the default for the 4-mode matrix (deterministic, no backend, runs in CI).

### 4.4 Change log — Chunk 1 harness corrections

All five changes are implemented in `frontend/scripts/ui-visual-audit.mjs` plus the pure module `frontend/scripts/lib/audit-touch-target.mjs` (Chunk 1). None relaxes a DESIGN_SPEC §4 requirement.

| # | Change | Why | Invariants that must NOT change |
| :--- | :--- | :--- | :--- |
| 1 | `touch-targets` measures interactive controls only — `button`, `a[href]`, `input`, `select`, `textarea`, `summary`, `[role="button"\|"tab"\|"switch"\|"checkbox"\|"radio"\|"menuitem"]`, `[tabindex="0"]` — instead of every element | The old "every element" scope produced false FAILs: `label 309x20` on `/onboarding` (the hit box belongs to its input) and `a.sr-only 1x1` on `/` (hidden by design). Neither is a DESIGN_SPEC §4 44x44 finger target, so the false FAILs would have been "fixed" by inflating real UI | 44x44 for visible controls; the inline-text-link exclusion; the five-check report key set; the 4-mode matrix. Exclusions are limited to (a) elements not visible at all and (b) inline text links, and every skipped element is counted in `report.json` (`hidden` / `excluded` in the `touch-targets` detail) so the exclusion is auditable, never silent |
| 2 | Report shape: the precondition result lives in `modes[mode].precondition` (outside `checks`), and api stubs record `modes[mode].unmatchedApi[]` | A fixture-readback gate and an unexpected-network-call failure are not layout checks; folding them into `checks` would break every consumer of the five-key contract | Additive only — the five keys in `docs/requests/ui-foundation-step3.md` §4.4/§4.5 keep their names, order and meaning; anything reading `modes[mode].checks` is unaffected |
| 3 | Precondition gate counts **rendered** matches only: the detail is `N matched / M visible (min K)` and the pass test is `visible >= min`, where `isRendered()` = connected, no `[hidden]` ancestor, computed `display`/`visibility` not none/hidden/collapse, non-zero rect area, and `offsetParent !== null` (a `position: fixed` node is exempt from only that last test, its painted rect being the proof). | Fixture readbacks were being satisfied by hidden nodes — `main#main-content form` on `/auth` and `#shop-lang`/`#shop-currency` on `/onboarding` all matched while collapsed, so the gate could pass on a screen nobody had ever photographed. | `selector` / `expect.url` / `forbid` semantics, `min` default `1`, and `modes[mode].precondition` staying outside `checks` are unchanged; the gate is strictly stricter, never looser |
| 4 | The 44x44 skip policy left the DOM for a pure module `frontend/scripts/lib/audit-touch-target.mjs` (`TOUCH_TARGET_MIN`, `hasNoPaintBox`, `isInlineTextLink`, `evaluateTouchTarget`) covered by 9 node-only tests in `frontend/scripts/ui-visual-audit.test.mjs`; the blanket `clip-path` exemption is **removed** — a skip now requires a genuine **no-paint-box** (≤1x1, `display`/`visibility` none, `inset(50%)` or zero-area `clip`, fully off-canvas). `label[for]` stays out of the measured control set and inline text links stay excluded. | Item 1's rule lived inside the browser where it could not be unit-tested, and a blanket clip exemption could silently hide a real 40x40 clipped control — exactly the false PASS this gate exists to prevent. | `TOUCH_TARGET_MIN` stays `44`, `TOUCH_SELECTOR` keeps item 1's control list, and every skip is still counted in the `touch-targets` detail (`hidden` / `excluded`), so no control disappears from the report |
| 5 | The API interception glob widened from `**/api/v1/**` to `**/api/**`; anything under `/api` with no stub is fulfilled `501 {"code":"audit_no_fixture","path":"…"}`, recorded in `modes[mode].unmatchedApi[]` and fails the mode, while fixture matching still keys on each stub's exact `/api/v1/...` path. | Calls such as `/api/health` and `/api/metrics/summary` fell outside the old glob and reached the real backend, so an unintended request was invisible in an otherwise green report. | No request under `/api` can pass through silently; non-`/api` paths (e.g. `/apix/...`) still pass through untouched, and `unmatchedApi: []` remains the gate expectation |

---

## Chunk 1 — App shell, navigation, theme/language, `/auth`

**Goal:** the chrome that every other screen sits in — router/entry wiring, `TmaOnlyGate` **appearance only**, theme + language switching, `/auth`, `/onboarding`, `OpenInTelegramPage`, and the audit/budget tooling that makes chunks 2-5 verifiable.

### a) Routes and files

| Route | Files (real paths under `frontend/src/`) |
| :--- | :--- |
| `/` | `app/EntryRedirect.tsx` |
| `/auth` | `features/auth/AuthPage.tsx`, `features/auth/AuthProvider.tsx`, `features/auth/auth-context.ts` |
| `/onboarding` | `features/auth/OnboardingPage.tsx` |
| gate (all authenticated routes) | `app/TmaOnlyGate.tsx` (appearance only), `features/storefront/OpenInTelegramPage.tsx` |
| plumbing | `app/App.tsx`, `app/LazyRoute.tsx`, `app/providers.tsx`, `app/router.tsx`, `app/tma-entry.ts`, `main.tsx`, `vite-env.d.ts` |
| shared lib | `shared/lib/ThemeProvider.tsx`, `shared/lib/cn.ts`, `shared/lib/format.ts`, `shared/lib/i18n.ts`, `shared/lib/telegram.ts`, `shared/lib/theme-context.ts`, `lib/utils.ts` |
| shared api | `shared/api/client.ts`, `shared/api/session.ts`, `shared/api/uploads.ts` |
| shared/ui (shell furniture) | `badge.tsx`, `button.tsx`, `card.tsx`, `dialog.tsx`, `input.tsx`, `label.tsx`, `overlay-behaviour.ts`, `select.tsx`, `skeleton.tsx`, `state-views.tsx`, `toolbar-controls.tsx` |
| primitives baseline | `components/ui/*` (9 files) — no rewrites; extend only via `cva` |
| i18n data | `locales/en.json`, `locales/fa.json` (parity is a test gate) |
| tooling | `frontend/scripts/ui-visual-audit.mjs`, `frontend/scripts/check-bundle-budget.mjs`, `frontend/scripts/audit-fixtures/{shell-auth-anon,shell-auth-select-shop,shell-onboarding,root-redirect}.json`, `frontend/package.json` |

Tests: `test/app-shell.test.tsx`, `test/entry-redirect.test.tsx`, `test/entry-routing.test.ts`, `test/tma-gate.test.tsx`, `test/merchant-auth-storage.test.tsx`, `test/session.test.ts`, `test/progressive-disclosure.test.tsx`, `test/open-in-telegram.test.tsx`, `test/i18n-parity.test.ts`, `test/ux-copy-audit.test.ts`, `test/rtl-audit.test.ts`, `test/typography.test.ts`, `test/tokens.test.ts`, `test/tokens-v2.test.ts`, `test/ui-foundation.test.tsx`, `test/design-system-primitives.test.tsx`, `test/overlay-behaviour.test.tsx`, `test/format-and-v020a.test.ts`.

### b) References

| Need | Reference | Note |
| :--- | :--- | :--- |
| shell header / avatar / icon-button rhythm | manifest `dashboard` → `dashboard-dark.png` (primary), `dashboard-light.png` (secondary) | Only for the §6.1 top-bar pattern; do **not** copy the dashboard body. Load at most 2 images. |
| language/theme segmented control | `docs/ui-reference/templates/storefront-header.ref.tsx` | Reuse the "one row, never a second toolbar" rule; the segmented control itself comes from `components/ui`/`shared/ui/segmented-control` (Chunk 2) — in Chunk 1 use `toolbar-controls`. |
| auth / onboarding / open-in-telegram | **none exists** | Fallback: `DESIGN_SPEC.md` §4 (gutter `px-4`, `h-14` bar, `space-y-4`), §3 (type roles), §6.7 (form section cards: every input has a persistent `<Label>`), §2 (`--primary` only on the Tier-1 CTA). `account-profile-dark.png` may be consulted **only** for form-card rhythm, not copied. |

### c) `STRICT_DIRS` at the end of Chunk 1

```js
export const STRICT_DIRS = [
  'src/components/ui',            // baseline from step 3
  'src/app',                      // fully migrated this chunk (7 files)
  'src/features/auth',            // fully migrated this chunk (4 files)
  'src/shared/lib',               // ThemeProvider/i18n/telegram/format — no colour literals allowed
  'src/shared/api',               // client/session/uploads
  'src/shared/ui/badge.tsx', 'src/shared/ui/button.tsx', 'src/shared/ui/card.tsx',
  'src/shared/ui/dialog.tsx', 'src/shared/ui/input.tsx', 'src/shared/ui/label.tsx',
  'src/shared/ui/overlay-behaviour.ts', 'src/shared/ui/select.tsx',
  'src/shared/ui/skeleton.tsx', 'src/shared/ui/state-views.tsx',
  'src/shared/ui/toolbar-controls.tsx',
];
```

Reason: folder entries only where **every** file is migrated; `shared/ui` stays file-precise because 11 of its 22 files belong to chunks 2-3.

### d) `ui:audit` — 3 routes / 4 runs, no empty/Unauthorized screenshots

| Route | Command | Data source | Marker asserted | Preconditions |
| :--- | :--- | :--- | :--- | :--- |
| `/auth` (first visit) | `pnpm --dir frontend ui:audit -- --base-url http://127.0.0.1:5173 --route /auth --fixtures scripts/audit-fixtures/shell-auth-anon.json` | fixture, **no** API | `main#main-content h2#auth-entry, main#main-content button[aria-expanded]`, `min: 2` → detail reads `2 matched / 2 visible (min 2)`; `[role=alert]` **0**, `[aria-busy=true]` **0** | `--mock-tma` stays deliberately **omitted**: without `initData` the app stays `unauthenticated` and fires no auth call (verified `AuthProvider.tsx:35-38`), so what is photographed is the shipped anon state. The old marker `main#main-content form` is retired — that node sits inside `hidden={!advancedOpen}`, so it matched on every run while never being rendered. |
| `/auth` (shop picker) | `… --route /auth --mock-tma --fixtures scripts/audit-fixtures/shell-auth-select-shop.json` | fixture | `main#main-content button[type="button"]` ≥2 (one per tenant) | Session seeded in `sessionStorage` ⇒ `status === 'authenticated'` before first render; no `POST /api/v1/auth/telegram` fires. |
| `/onboarding` | `… --route /onboarding --mock-tma --fixtures scripts/audit-fixtures/shell-onboarding.json` | fixture | `#shop-name, #shop-slug`, `min: 2` → detail reads `2 matched / 2 visible (min 2)` | Session with `tenants: []`, `activeTenant: null`. `#shop-lang` / `#shop-currency` sit inside the collapsed disclosure (ADR-0004 §3.8), so this run photographs the shipped collapsed state. |
| `/onboarding` (advanced) | `… --route /onboarding --mock-tma --fixtures scripts/audit-fixtures/onboarding-advanced.json --out-dir /tmp/ui-audit/c1-onboarding-advanced` | fixture + **`interact`** | after the `interact` click (`role=button`, name `{fa: "تنظیمات پیشرفته", en: "Advanced settings"}`, `waitFor: "#shop-lang"`) the marker is `#shop-name, #shop-slug, #shop-lang, #shop-currency`, `min: 4` → detail reads `4 matched / 4 visible (min 4)` in every mode | Covers the two selects that the collapsed run cannot reach, and proves the harness `interact` capability end-to-end before Chunk 5 depends on it for the product modals. |
| `/` | `… --route / --mock-tma --fixtures scripts/audit-fixtures/root-redirect.json` | fixture | `expect.url: "/merchant"` (session variant) | Second run with `shell-auth-anon.json` asserts `expect.url: "/auth"`. |

**Every precondition counts rendered matches only.** The detail string is `N matched / M visible (min K)` and the gate fails whenever `visible < min` — a selector satisfied only by `[hidden]`, `display:none` or zero-area nodes is a FAIL, not a PASS. `selector`, `expect.url`, `forbid` and `min` (default `1`) keep their meaning; only the counting changed.

Runbook:

```bash
cd frontend
pnpm dev -- --host 127.0.0.1 --port 5173        # separate shell; backend :8080 may be down
pnpm ui:audit -- --base-url http://127.0.0.1:5173 --route /auth --fixtures scripts/audit-fixtures/shell-auth-anon.json
pnpm ui:audit -- --base-url http://127.0.0.1:5173 --route /auth --mock-tma --fixtures scripts/audit-fixtures/shell-auth-select-shop.json
pnpm ui:audit -- --base-url http://127.0.0.1:5173 --route /onboarding --mock-tma --fixtures scripts/audit-fixtures/shell-onboarding.json
pnpm ui:audit -- --base-url http://127.0.0.1:5173 --route / --mock-tma --fixtures scripts/audit-fixtures/root-redirect.json
```

### e) Acceptance criteria + regression tests

| # | Criterion (checkable) | Proof |
| --: | :--- | :--- |
| C1-A1 | Harness v2 accepts `--fixtures`, seeds `telegram-crm:session` + cart key, intercepts every `/api/**`, and **fails** on an unmatched API call | `report.json` shows `precondition.pass: true` and `unmatchedApi: []`; a deliberate missing stub turns the run red |
| C1-A2 | Precondition gate is real: deleting `expect.selector` from a fixture produces exit `1` with a `precondition` failure | observed red run, quoted in the handoff |
| C1-A3 | `/auth`, `/onboarding`, `/` pass all 5 geometric checks in **all 4 modes** | `report.json` × 4 routes, `contact-sheet.png` reviewed |
| C1-A4 | `EntryRedirect` behaviour byte-identical (target chosen from session/tenant state) | `test/entry-redirect.test.tsx` untouched and green |
| C1-A5 | `TmaOnlyGate` renders `OpenInTelegramPage` when `initData` is empty and enforcement is on — **logic untouched**, only appearance changed | `test/tma-gate.test.tsx`, `test/open-in-telegram.test.tsx` |
| C1-A6 | `localStorage` write policy unchanged (`localStorage` untouched by auth/server state) | `test/merchant-auth-storage.test.tsx` |
| C1-A7 | 401 refresh loop still single-flight and still short-circuits `telegram_auth_required` | `test/session.test.ts`, `test/merchant-auth-storage.test.tsx` |
| C1-A8 | Theme/language switching survives reload and beats `telegram.colorScheme` | `test/app-shell.test.tsx`, harness 4-mode determinism |
| C1-A9 | Every input has a persistent `<Label>`, 16px, 44px hit area | harness `input-font-size` + `touch-targets`; `rtl-audit.test.ts` |
| C1-A10 | `bundle:check` exists and enforces entry/total/CSS ceilings; entry stays ≤128,000 B | `pnpm --dir frontend bundle:check` after `build` |
| C1-A11 | 0 errors **and 0 warnings** in every strict path | `pnpm --dir frontend tokens:check` |

Tests to run: the 18 files listed in (a) — all must pass untouched unless a change is genuinely required; any test edit must be named in the PR body with a before/after diff reason.

New tests to add:

1. `test/audit-fixtures.test.ts` — loads every `scripts/audit-fixtures/*.json`, asserts: schema keys present, `session` passes `isValidSession()`, every `id` is a UUID, every `api[].path` starts with `/api/v1/`, every `expect.selector` is a non-empty string, and no fixture contains a plaintext password.
2. `test/bundle-budget.test.ts` (or a `bundle:check` self-test) — asserts the ceiling constants are `128000 / 291840 / 9728` so Chunk 5's flip to `8704` is a visible, reviewed diff.

---

## Chunk 2 — Storefront showcase: catalog + product detail

**Goal:** the shop window — storefront shell, product grid, product detail, share links, plus the cart **store** infrastructure the layout mounts (the cart *page* is Chunk 3).

### a) Routes and files

| Route | Files |
| :--- | :--- |
| `/s/:shopSlug` (layout) | `features/storefront/StorefrontLayout.tsx`, `features/storefront/StorefrontCartProvider.tsx`, `features/storefront/cart-context.ts`, `features/storefront/cart-store.ts` |
| `/s/:shopSlug` (index) | `features/storefront/StorefrontCatalogPage.tsx`, `features/storefront/ProductCardV2.tsx` |
| `/s/:shopSlug/products/:productId` | `features/storefront/StorefrontProductDetailPage.tsx` |
| shared/ui (first visual use) | `shared/ui/pagination.tsx`, `shared/ui/filter-chips.tsx`, `shared/ui/segmented-control.tsx`, `shared/ui/lightbox-image.tsx`, `shared/ui/sticky-action-bar.tsx` |

Tests: `test/storefront-layout.test.tsx`, `test/storefront-catalog.test.tsx`, `test/storefront-product-detail.test.tsx`, `test/product-card-v2.test.tsx`, `test/lightbox-image.test.tsx`.
(Read-only cross-dependency: `test/storefront-cart.test.tsx` also asserts `cart-store.ts` — it belongs to Chunk 3 but must stay green here.)

### b) References

| Need | Reference | Note |
| :--- | :--- | :--- |
| storefront header | `docs/ui-reference/templates/storefront-header.ref.tsx` | sticky bar → logo \| inline search \| actions (cart badge, menu); one row, never a second toolbar |
| product card | `docs/ui-reference/templates/product-card.ref.tsx` + `DESIGN_SPEC.md` §6.8 | `article relative isolate`, media `pointer-events-none`, stretched `Link z-10`, CTA wrapper `relative z-20` |
| product detail | `docs/ui-reference/templates/product-detail.ref.tsx` | stacked column → buy box under title → attributes accordion → sticky add-to-cart bar |
| **manifest** | **no storefront, catalog or product-grid screen exists** | Explicit: `manifest.json` has zero storefront sections. Do not substitute a merchant list screenshot for a PLP; the templates are normative here. `product-list-dark.png` may be opened **only** to compare list density, never layout. |

### c) `STRICT_DIRS` at the end of Chunk 2 (cumulative, Chunk 1 entries shown as `…`)

```js
export const STRICT_DIRS = [
  …Chunk 1…,
  'src/features/storefront/StorefrontLayout.tsx',
  'src/features/storefront/StorefrontCatalogPage.tsx',
  'src/features/storefront/StorefrontProductDetailPage.tsx',
  'src/features/storefront/ProductCardV2.tsx',
  'src/features/storefront/StorefrontCartProvider.tsx',
  'src/features/storefront/cart-context.ts',
  'src/features/storefront/cart-store.ts',
  'src/shared/ui/filter-chips.tsx', 'src/shared/ui/lightbox-image.tsx',
  'src/shared/ui/pagination.tsx', 'src/shared/ui/segmented-control.tsx',
  'src/shared/ui/sticky-action-bar.tsx',
];
```

### d) `ui:audit` — 2 routes

| Route | Command | Data source | Marker asserted | Preconditions |
| :--- | :--- | :--- | :--- | :--- |
| `/s/noor-gallery` | `pnpm --dir frontend ui:audit -- --base-url http://127.0.0.1:5173 --route /s/noor-gallery --mock-tma --fixtures scripts/audit-fixtures/storefront-catalog.json --out-dir /tmp/ui-audit/c2-catalog` | fixture (public, no session) | `main article` ≥6, `main article img` ≥6, `[role=alert]` 0, `[aria-busy=true]` 0 | Shop `noor-gallery` with `defaultLanguage: fa`, 8 products, 4 categories; images are 1×1 PNG data URIs. |
| `/s/noor-gallery/products/<uuid>` | `… --route /s/noor-gallery/products/33333333-3333-4333-8333-333333333333 --mock-tma --fixtures scripts/audit-fixtures/storefront-product-detail.json --out-dir /tmp/ui-audit/c2-pdp` | fixture | `[data-testid="product-gallery-track"]` ≥1 (verified in `StorefrontProductDetailPage.tsx:245`), `main h1` ≥1 | Product in stock, 3 gallery images, sticky bar present. |
| branch proof (once, not part of the 4-mode gate) | `… --route /s/noor-gallery --mock-tma --fixtures scripts/audit-fixtures/storefront-catalog-empty.json` | fixture | `[role=alert]` 0 **and** the empty-state card present (`main` non-empty, 0 `article`) | Proves the empty branch renders deliberately, not by accident. |

Also exercise the real stack once: `--base-url http://localhost:8080 … --init-data <signed>` against `e2e/full-stack.mjs` seeded data.

### e) Acceptance criteria + regression tests

| # | Criterion | Proof |
| --: | :--- | :--- |
| C2-A1 | 4 modes PASS on catalog + PDP at 375 and 360 px, zero horizontal scroll | `report.json`, `contact-sheet.png` |
| C2-A2 | Card stacking correct: `article.isolate`, link `z-10` clickable over media, CTA `z-20` wins | `test/product-card-v2.test.tsx`; harness `touch-targets` |
| C2-A3 | Add-to-cart increments the header badge and persists `telegram-crm:cart:<slug>` | `test/storefront-catalog.test.tsx`, `test/storefront-cart.test.tsx` (read-only here) |
| C2-A4 | Share link + gallery gestures work; gallery slides are keyboard reachable | `StorefrontProductDetailPage` `data-testid="product-share-link"`; `test/product-share-links.test.tsx` runs in C5 (merchant side) — PDP share covered in `test/storefront-product-detail.test.tsx` |
| C2-A5 | No broken images, prices `tabular-nums`, order-code/SKU LTR-isolated | harness `direction-and-images`; `test/typography.test.ts` |
| C2-A6 | Sticky add-to-cart bar clears `safe-area-inset-bottom`, content keeps `pb-24` | harness `no-horizontal-scroll` + visual review |
| C2-A7 | Shop 404 renders a real not-found screen, not an error card | add fixture variant `storefront-catalog-404.json`, assert `[role=alert]` 0 |
| C2-A8 | `tokens:check` 0 errors **and 0 warnings in the strict paths** including the 12 new entries (the one remaining warning, `src/shared/ui/bottom-sheet.tsx:65`, is Chunk 3-owned and out of this chunk's scope) | `pnpm --dir frontend tokens:check` |

New tests to add: `test/storefront-catalog-empty.test.tsx` (empty + 404 branches), `test/storefront-cart-store.test.ts` (persistence/migration of the cart key, idempotency key stability) — moved out of `storefront-cart.test.tsx` so the store is covered independently of the page.

---

## Chunk 3 — Cart, checkout, customer order tracking

**Goal:** the money path — cart page with staged checkout, address sheet, order list, order detail with timeline. This is the chunk where a broken state costs a sale, so the audit preconditions are the strictest.

### a) Routes and files

| Route | Files |
| :--- | :--- |
| `/s/:shopSlug/cart` | `features/storefront/StorefrontCartPage.tsx`, `features/storefront/CustomerAddressModal.tsx` |
| `/s/:shopSlug/orders` | `features/storefront/StorefrontOrdersPage.tsx` |
| `/s/:shopSlug/orders/:orderId` | `features/storefront/StorefrontOrderDetailPage.tsx` |
| shared/ui (first visual use) | `shared/ui/bottom-sheet.tsx`, `shared/ui/confirm-dialog.tsx`, `shared/ui/payment-badge.tsx`, `shared/ui/status-badge.tsx`, `shared/ui/switch.tsx`, `shared/ui/textarea.tsx` |

Tests: `test/storefront-cart.test.tsx`, `test/storefront-order-detail.test.tsx`, `test/customer-address-sheet.test.tsx`, `test/bottom-sheet.test.tsx`.

### b) References

| Need | Reference | Note |
| :--- | :--- | :--- |
| cart summary | `docs/ui-reference/templates/cart-summary.ref.tsx` | sheet header → free-shipping progress → scrollable line list → pinned summary footer → trust row; every price `tabular-nums` |
| checkout steps | **no reference** | Fallback: `DESIGN_SPEC.md` §6.7 (form section cards, persistent labels, inline `aria-describedby` errors) + §4 (sticky bar + safe area) |
| order list | manifest `orders-list` → `orders-dark.png` / `orders-light.png` | Reuse only the *row grammar* (id over title, meta line, status pill, chevron); this is a **merchant** screenshot, not a storefront design — structure only |
| order detail | manifest `order-detail` (primary `orders-light.png`, secondary `orders-dark.png`) | Note recorded in the manifest: "no standalone order-detail screen" — only the expanded-row anatomy exists. Timeline/summary layout falls back to `DESIGN_SPEC.md` §6.5 |
| address sheet | **no reference** | Fallback: `DESIGN_SPEC.md` §5 (`z-40` sheet), §6.7 (labels, error placement), `cart-summary.ref.tsx` for footer/pinned-action rhythm |

### c) `STRICT_DIRS` at the end of Chunk 3

```js
export const STRICT_DIRS = [
  …Chunk 1…,
  …Chunk 2…,
  'src/features/storefront/StorefrontCartPage.tsx',
  'src/features/storefront/StorefrontOrdersPage.tsx',
  'src/features/storefront/StorefrontOrderDetailPage.tsx',
  'src/features/storefront/CustomerAddressModal.tsx',
  'src/shared/ui/bottom-sheet.tsx', 'src/shared/ui/confirm-dialog.tsx',
  'src/shared/ui/payment-badge.tsx', 'src/shared/ui/status-badge.tsx',
  'src/shared/ui/switch.tsx', 'src/shared/ui/textarea.tsx',
  // collapse: every file is now migrated
  'src/features/storefront',
  'src/shared/ui',
];
```

The seven per-file storefront entries and the eleven per-file `shared/ui` entries are **removed** in the same commit that adds the two folder entries (otherwise the list lies about its own coverage).

### d) `ui:audit` — 3 routes

| Route | Command | Data source | Marker asserted | Preconditions |
| :--- | :--- | :--- | :--- | :--- |
| `/s/noor-gallery/cart` | `pnpm --dir frontend ui:audit -- --base-url http://127.0.0.1:5173 --route /s/noor-gallery/cart --mock-tma --fixtures scripts/audit-fixtures/storefront-cart.json --out-dir /tmp/ui-audit/c3-cart` | fixture + **seeded cart** | `li[data-step="1"]` ≥1 (checkout step list only renders when authenticated **and** the cart is non-empty, `StorefrontCartPage.tsx:597-599`), `main h1` ≥1, `[role=alert]` 0 | Session with `activeTenant`; `sessionStorage['telegram-crm:cart:noor-gallery']` = `{ items: [2 lines], idempotencyKey: "audit-…" }`; `POST …/cart/validate` stubbed 200 with matching lines so no "price changed" banner appears. |
| `/s/noor-gallery/orders` | `… --route /s/noor-gallery/orders --mock-tma --fixtures scripts/audit-fixtures/storefront-orders.json --out-dir /tmp/ui-audit/c3-orders` | fixture + session | `a[href*="/orders/"]` ≥3 (`StorefrontOrdersPage.tsx:123`), `main h1` ≥1 | 3 orders across statuses (pending / confirmed / cancelled) so every `OrderStatusBadge` variant is on screen. |
| `/s/noor-gallery/orders/<uuid>` | `… --route /s/noor-gallery/orders/44444444-4444-4444-8444-444444444444 --mock-tma --fixtures scripts/audit-fixtures/storefront-order-detail.json --out-dir /tmp/ui-audit/c3-order-detail` | fixture + session | `main h1.tabular-nums` ≥1 (`StorefrontOrderDetailPage.tsx:335`), `main ol > li` ≥2 (timeline) | Order with a 2-event timeline; `GET …/orders/{id}` stubbed. |

Never audit the cart with an empty cart — that renders the empty-state card plus the "login to checkout" card and every geometric check would pass on a page no user ever sees in that shape.

### e) Acceptance criteria + regression tests

| # | Criterion | Proof |
| --: | :--- | :--- |
| C3-A1 | 4 modes PASS on all 3 routes; cart screenshot shows ≥2 line items and the pinned footer | `report.json` + `contact-sheet.png` |
| C3-A2 | Checkout is idempotent: the same `idempotencyKey` never creates two orders; key survives a retry | `test/storefront-cart.test.tsx` (`data-testid="idem"` probe) |
| C3-A3 | Stale price/stock from `POST …/cart/validate` surfaces as a per-line issue with a one-tap "adjust to available", never a silent total change | `test/storefront-cart.test.tsx` |
| C3-A4 | 16px inputs, every field labelled, errors via `aria-describedby`; phone/order code LTR-isolated | harness `input-font-size`; `test/rtl-audit.test.ts`; `test/storefront-order-detail.test.tsx` |
| C3-A5 | Address sheet: `z-40`, focus trap, 44px rows, no background scroll leak | `test/customer-address-sheet.test.tsx`, `test/bottom-sheet.test.tsx`, `test/overlay-behaviour.test.tsx` |
| C3-A6 | Tracking timeline readable without colour (status pill always paired with a label) | visual review + `test/storefront-order-detail.test.tsx` |
| C3-A7 | Cancel flow confirms before mutating (dialog `z-50`), then refetches | `test/storefront-order-detail.test.tsx` |
| C3-A8 | After the collapse, `src/features/storefront` and `src/shared/ui` are folder-strict and clean | `tokens:check` 0/0 |

New tests: `test/storefront-orders-list.test.tsx` (status grouping + pagination, currently only the detail page is covered), `test/cart-checkout-steps.test.tsx` (step gating: shipping → address → payment, keyboard order).

---

## Chunk 4 — Merchant panel: dashboard, orders, customers

**Goal:** the merchant's daily driver. Highest information density in the app; every reference in the manifest lives here.

### a) Routes and files

| Route | Files |
| :--- | :--- |
| `/merchant` (layout) | `features/merchant/MerchantLayout.tsx` |
| `/merchant` (index) | `features/merchant/MerchantDashboardPage.tsx` |
| `/merchant/orders` | `features/merchant/MerchantOrdersPage.tsx` |
| `/merchant/customers` | `features/merchant/MerchantCustomersPage.tsx` |
| shared logic | `features/merchant/merchant-state.ts` |

Tests: `test/merchant-dashboard.test.tsx`, `test/merchant-orders.test.tsx`, `test/merchant-customers.test.tsx`, `test/merchant-panel.test.tsx`, `test/v020b-checkout.test.ts` (imports `merchant-state` + `format`), plus read-only `test/app-shell.test.tsx` (asserts the layout renders).

### b) References

| Need | Section key | Primary / Secondary | Note carried from the manifest |
| :--- | :--- | :--- | :--- |
| dashboard | `dashboard` | `dashboard-dark.png` / `dashboard-light.png` | block order: header → sales target → chart → **2×2 KPI grid with deltas** → promo → growth map → popular products |
| orders list | `orders-list` | `orders-dark.png` / `orders-light.png` | status tabs with counts + toolbar (search, Filter, Export, accent New Order) + rows + pagination inside the card |
| order detail (expanded row) | `order-detail` | `orders-light.png` / `orders-dark.png` | expanded-row anatomy only; no standalone screen |
| customers list | `customers-list` | `customers-dark.png` / `customers-light.png` | same grammar as orders with an accent "Add Customer" and a detail grid |
| customer detail | `customer-detail` | `customers-light.png` / `customers-dark.png` | expanded-row detail; reuse the row-detail grid |

Templates: **none applies** — all four templates are storefront. Do not force `product-card.ref.tsx` into a merchant row.

### c) `STRICT_DIRS` at the end of Chunk 4

```js
export const STRICT_DIRS = [
  …Chunk 1–3…,
  'src/features/merchant/MerchantLayout.tsx',
  'src/features/merchant/MerchantDashboardPage.tsx',
  'src/features/merchant/MerchantOrdersPage.tsx',
  'src/features/merchant/MerchantCustomersPage.tsx',
  'src/features/merchant/merchant-state.ts',
];
```

`src/features/merchant` **cannot** be a folder entry yet: 6 files belong to Chunk 5.

### d) `ui:audit` — 3 routes

| Route | Command | Data source | Marker asserted | Preconditions |
| :--- | :--- | :--- | :--- | :--- |
| `/merchant` | `pnpm --dir frontend ui:audit -- --base-url http://127.0.0.1:5173 --route /merchant --mock-tma --fixtures scripts/audit-fixtures/merchant-dashboard.json --out-dir /tmp/ui-audit/c4-dashboard` | fixture + session | `main ul > li` ≥4 (KPI grid, `MerchantDashboardPage.tsx:278-280`), `main a[href="/merchant/orders"]` ≥1, `[role=alert]` 0, `[aria-busy=true]` 0 | Session `status=authenticated` **with** `activeTenant` (otherwise `MerchantLayout` redirects — `MerchantLayout.tsx:81-86`); `GET /api/v1/merchant/{products,orders,customers}` stubbed with non-zero totals so KPI values are not all `0`. |
| `/merchant/orders` | `… --route /merchant/orders --mock-tma --fixtures scripts/audit-fixtures/merchant-orders.json --out-dir /tmp/ui-audit/c4-orders` | fixture + session | `main ol > li` ≥3, `[role="tab"]` ≥4 (status tabs), `[role=alert]` 0 | 3+ orders spanning paid / pending / cancelled; one order with an event timeline for the expanded-row grid. |
| `/merchant/customers` | `… --route /merchant/customers --mock-tma --fixtures scripts/audit-fixtures/merchant-customers.json --out-dir /tmp/ui-audit/c4-customers` | fixture + session | `a[href^="https://t.me/"]` ≥3 (per-row chat link, `MerchantCustomersPage.tsx:802` via `resolveChatHref`), `input[type="search"]` ≥1 | Customers must carry `telegramUsername` (else `resolveChatHref` falls back to `tel:` and the marker fails); 2 tags attached. |

Real-stack equivalent (once): `--base-url http://localhost:8080 --init-data <signed>` after `node e2e/full-stack.mjs`, which already seeds a shop, a category, a product and an order.

### e) Acceptance criteria + regression tests

| # | Criterion | Proof |
| --: | :--- | :--- |
| C4-A1 | 4 modes PASS on 3 routes; KPI grid is 2-up at 375 px, 4-up only at `lg` | `report.json`, `contact-sheet.png` |
| C4-A2 | All KPI/money/count/date values carry `tabular-nums`; primary figures use `text-primary` per §1 Tier-1 only | `test/merchant-dashboard.test.tsx`, `test/typography.test.ts` |
| C4-A3 | Status tabs show real counts; empty filter result renders `EmptyState`, a failed query renders `ErrorState` with retry | `test/merchant-orders.test.tsx`, `test/merchant-customers.test.tsx` |
| C4-A4 | Row expand/collapse keeps 44px hit areas, no layout shift, chevron flips in RTL | harness `touch-targets`; `test/rtl-audit.test.ts` |
| C4-A5 | Status transitions are optimistic-safe: failure rolls back and shows a message; illegal transition rejected client-side | `test/merchant-orders.test.tsx`, `test/merchant-panel.test.tsx` |
| C4-A6 | Tenant isolation untouched — no new fetch keyed without tenant context; 403 renders a permission message, not a crash | `test/merchant-dashboard.test.tsx`; **no** diff to `shared/api/client.ts` |
| C4-A7 | Mobile bottom nav ≤5 items, `aria-current="page"` on the active tab, safe-area padding | `test/app-shell.test.tsx` + harness |
| C4-A8 | `tokens:check` 0/0 with 5 new strict merchant files | gate output |

New tests: `test/merchant-orders-detail.test.tsx` (expanded-row grid + transition buttons, currently folded into the list test), `test/merchant-tenancy.test.tsx` (403/`NOT_FOUND` masking surface as a message, no retry storm).

---

## Chunk 5 — Merchant panel: products, account/settings, legacy CSS deletion

**Goal:** the last two screens **and** the destructive cleanup that closes the migration: delete the v0.2.5 CSS from `src/index.css`, port the surviving names into `tokens.css`, and drop the CSS ceiling from 9.5 kB back to 8.5 kB.

### a) Routes and files

| Route | Files |
| :--- | :--- |
| `/merchant/products` | `features/merchant/MerchantProductsPage.tsx` (list + add/edit form + category manager + image manager), `features/merchant/category-slug.ts` |
| `/merchant/settings` | `features/merchant/MerchantSettingsPage.tsx`, `features/merchant/CurrencyChangeWizard.tsx`, `features/merchant/currency-wizard-rules.ts`, `features/merchant/ShippingMethodModal.tsx` |
| CSS cleanup | `src/index.css` (delete lines 15-79 + 114-139; keep 1-13, 81-112, 141-171), `src/styles/tokens.css` (aliases + type roles) |
| budget | `frontend/scripts/check-bundle-budget.mjs` (`CSS_MAX` 9,728 → **8,704**) |
| docs | `docs/ui-reference/DESIGN_SPEC.md` §7 (revert 9.5 → 8.5 kB) — **`architect`** prepares this one-line docs change; `frontend` does not edit the spec |

Tests: `test/category-form.test.tsx`, `test/currency-sheet.test.tsx`, `test/currency-wizard.test.tsx`, `test/category-slug.test.ts`, `test/product-share-links.test.tsx`, plus the two tests that parse `index.css`: `test/typography.test.ts` (re-point `CSS` to `styles/tokens.css`) and `test/tokens.test.ts` (retire — see C5-A6).

### b) References

| Need | Section key | Primary / Secondary |
| :--- | :--- | :--- |
| products list | `products-list` | `product-list-dark.png` / `product-list-light.png` |
| add product | `product-create` | `add-product-dark.png` / `add-product-light.png` |
| edit product | `product-edit` | `edit-product-dark.png` / `add-product-dark.png` |
| shop settings / profile | `settings`, `account-profile` | `account-profile-dark.png` / `account-profile-light.png` |
| currency + shipping (2 modals) | `settings` only | `account-profile-dark.png`; **no dedicated reference** → fallback `DESIGN_SPEC.md` §6.7 + §5 (`z-40`), `cart-summary.ref.tsx` for the pinned footer |

`account-security` (`account-security-dark.png` / `-light.png`) is **not** applicable: this app authenticates through Telegram `initData`, it has no password form. Do not invent one. The manifest's own warning ("sample password is visible in the mock — never copy it into code, tests, fixtures or commits") is why no fixture in §4.3 contains a password field.

Also: `product-share-links.test.tsx` covers `/merchant/products` share output; keep it green (it also imports `OnboardingPage` and `app/tma-entry`, both Chunk 1).

### c) `STRICT_DIRS` at the end of Chunk 5 (final state)

```js
export const STRICT_DIRS = [
  'src/components/ui',
  'src/app',
  'src/features',   // auth + storefront + merchant all migrated by now
  'src/shared',     // api + lib + ui all migrated by now
];
```

The 6 per-file merchant entries are removed in the same commit that adds `src/features`. Final coverage = every `.ts/.tsx` under `src/` except `src/test/**`, `src/types/api.d.ts` (generated, skipped by the script) and `src/locales/**` (JSON, not scanned).

### d) `ui:audit` — 2 routes, 3 screens (2 via `interact`)

| Screen | Command | Data source | Marker asserted | Preconditions |
| :--- | :--- | :--- | :--- | :--- |
| products list | `pnpm --dir frontend ui:audit -- --base-url http://127.0.0.1:5173 --route /merchant/products --mock-tma --fixtures scripts/audit-fixtures/merchant-products.json --out-dir /tmp/ui-audit/c5-products` | fixture + session | `main img` ≥3 (thumbnail per row), `input[type="search"]` ≥1, `[role=alert]` 0 | 6 products, 4 categories; images are data URIs (no broken-image FAIL). |
| add product (modal) | `… --fixtures scripts/audit-fixtures/merchant-product-create.json --out-dir /tmp/ui-audit/c5-product-create` | fixture + `interact` | after `interact` (`role=button`, name `{fa: "محصول جدید", en: "New product"}`, verified `fa.json:125` / `en.json:125`) → form visible: `#product-name` ≥1, `label[for]` ≥4 | Click happens **after** the readiness wait and before screenshots; `waitFor` prevents photographing a mid-animation sheet. |
| edit product (modal) | `… --fixtures scripts/audit-fixtures/merchant-product-edit.json --out-dir /tmp/ui-audit/c5-product-edit` | fixture + `interact` | `interact` name `{fa: "ویرایش محصول", en: "Edit product"}` → filled form, `#product-name` has a non-empty `value` | Fixture product must be fully populated; this is the only screen where "filled vs placeholder" contrast is judged. |
| settings | `… --route /merchant/settings --mock-tma --fixtures scripts/audit-fixtures/merchant-settings.json --out-dir /tmp/ui-audit/c5-settings` | fixture + session | `#settings-shop-name` ≥1 (`MerchantSettingsPage.tsx:526`), `label[for]` ≥3, `[role=alert]` 0 | Shop + `shipping-methods` + `settings` stubbed; one shipping method so the delete/confirm path renders a row. |
| CSS ceiling proof | `pnpm --dir frontend build && pnpm --dir frontend bundle:check` | built `dist/` | prints the byte table and exits 0 with CSS ≤ 8,704 B | Legacy CSS deleted; expect a drop of roughly 1.5-2.5 kB gzip from the 9,060 B measured at step 3. |

### e) Acceptance criteria + regression tests

| # | Criterion | Proof |
| --: | :--- | :--- |
| C5-A1 | 4 modes PASS on products (list + create + edit) and settings | `report.json` × 4 routes, `contact-sheet.png` |
| C5-A2 | `src/index.css` contains **no** legacy `:root`/`.dark`/`@theme inline` block and no `.type-*` rules | `grep -c` proof + `test/typography.test.ts` reading `styles/tokens.css` |
| C5-A3 | Every surviving legacy name is aliased in `tokens.css` (`--surface`, `--surface-elevated`, `--secondary`, `--secondary-foreground`, `--border-strong`, `--success`, `--warning`, `--radius`, `.type-*`, `.tabular-nums`, `.safe-*`, `.no-scrollbar`) so **no page class changes are needed** | visual diff of all 4-mode screenshots before/after + `tokens:check` |
| C5-A4 | Aliases introduce **zero** new hex literals: each is `var(<DESIGN_SPEC token>)` (`--surface: var(--card)`, `--surface-elevated: var(--muted)`, `--border-strong: var(--input)`, `--success: var(--success-foreground)`, `--warning: var(--warning-foreground)`, `--secondary: var(--muted)`, `--radius: var(--radius-control)`) | `tokens-v2.test.ts` extended with an alias-table assertion |
| C5-A5 | CSS ≤ **8,704 B** gzip; `CSS_MAX` constant is 8,704; `DESIGN_SPEC.md` §7 says 8.5 kB with the migration note removed | `bundle:check` output + spec diff |
| C5-A6 | `test/tokens.test.ts` (the ADR-0004 **legacy** contract that parses `index.css :root`) is retired or rewritten against `tokens.css`, and the retired assertions are listed in the PR (they documented the layer being deleted) | diff review by `qasec` |
| C5-A7 | Form correctness: persistent labels, 16px inputs, inline `aria-describedby` errors, `Discard`/`Save` pair, image dropzone tiles at 3-up | harness `input-font-size`/`touch-targets`; `test/category-form.test.tsx` |
| C5-A8 | Currency change wizard: preview → confirm → irreversible warning; `PATCH` payload unchanged; rules unit-tested | `test/currency-wizard.test.tsx`, `test/currency-sheet.test.tsx` |
| C5-A9 | Shipping method modal keeps `z-50`/`z-40` discipline and confirms destructive delete | `test/currency-sheet.test.tsx`, `test/overlay-behaviour.test.tsx` |
| C5-A10 | No `account-security` password UI invented; no plaintext password anywhere in fixtures/tests | `test/audit-fixtures.test.ts` (password scan) |
| C5-A11 | Final `STRICT_DIRS` covers `src/app`, `src/features`, `src/shared`, `src/components/ui` with **0 warnings** | `tokens:check` output |

New tests: `test/design-token-aliases.test.ts` (alias table → DESIGN_SPEC token identity), `test/css-layer-cleanup.test.ts` (asserts `index.css` has no legacy `:root`/`@theme`/`type-*`, so a regression cannot silently reintroduce the old layer).

---

## 6. Completeness matrix

### 6.1 Every route (16/16) and every source file

Legend: C1…C5 = owning chunk; `—` = not chunk-scoped.

**Routes** — covered in §2.1: 16 entries, each mapped to exactly one owning chunk (route 4 is split: gate plumbing C1, layout appearance C4 — the *layout file* has one owner, C4; the *gate* file has one owner, C1).

**`src/app` (7)**

| File | Chunk |
| :--- | :--- |
| `App.tsx` | C1 |
| `EntryRedirect.tsx` | C1 |
| `LazyRoute.tsx` | C1 |
| `TmaOnlyGate.tsx` | C1 |
| `providers.tsx` | C1 |
| `router.tsx` | C1 |
| `tma-entry.ts` | C1 |

**`src/features/auth` (4)** — `AuthPage.tsx` C1, `AuthProvider.tsx` C1, `OnboardingPage.tsx` C1, `auth-context.ts` C1.

**`src/features/storefront` (12)**

| File | Chunk |
| :--- | :--- |
| `OpenInTelegramPage.tsx` | C1 |
| `StorefrontLayout.tsx` | C2 |
| `StorefrontCatalogPage.tsx` | C2 |
| `StorefrontProductDetailPage.tsx` | C2 |
| `ProductCardV2.tsx` | C2 |
| `StorefrontCartProvider.tsx` | C2 |
| `cart-context.ts` | C2 |
| `cart-store.ts` | C2 |
| `StorefrontCartPage.tsx` | C3 |
| `StorefrontOrdersPage.tsx` | C3 |
| `StorefrontOrderDetailPage.tsx` | C3 |
| `CustomerAddressModal.tsx` | C3 |

**`src/features/merchant` (11)**

| File | Chunk |
| :--- | :--- |
| `MerchantLayout.tsx` | C4 |
| `MerchantDashboardPage.tsx` | C4 |
| `MerchantOrdersPage.tsx` | C4 |
| `MerchantCustomersPage.tsx` | C4 |
| `merchant-state.ts` | C4 |
| `MerchantProductsPage.tsx` | C5 |
| `MerchantSettingsPage.tsx` | C5 |
| `CurrencyChangeWizard.tsx` | C5 |
| `ShippingMethodModal.tsx` | C5 |
| `currency-wizard-rules.ts` | C5 |
| `category-slug.ts` | C5 |

**`src/shared` (31)**

| File | Chunk |
| :--- | :--- |
| `api/client.ts`, `api/session.ts`, `api/uploads.ts` | C1 |
| `lib/ThemeProvider.tsx`, `lib/cn.ts`, `lib/format.ts`, `lib/i18n.ts`, `lib/telegram.ts`, `lib/theme-context.ts` | C1 |
| `ui/badge.tsx`, `ui/button.tsx`, `ui/card.tsx`, `ui/dialog.tsx`, `ui/input.tsx`, `ui/label.tsx`, `ui/overlay-behaviour.ts`, `ui/select.tsx`, `ui/skeleton.tsx`, `ui/state-views.tsx`, `ui/toolbar-controls.tsx` | C1 |
| `ui/filter-chips.tsx`, `ui/lightbox-image.tsx`, `ui/pagination.tsx`, `ui/segmented-control.tsx`, `ui/sticky-action-bar.tsx` | C2 |
| `ui/bottom-sheet.tsx`, `ui/confirm-dialog.tsx`, `ui/payment-badge.tsx`, `ui/status-badge.tsx`, `ui/switch.tsx`, `ui/textarea.tsx` | C3 |

**`src/components/ui` (9)** — `accordion.tsx`, `badge.tsx`, `button.tsx`, `card.tsx`, `input.tsx`, `label.tsx`, `sheet.tsx`, `tabs.tsx`, `index.ts` → **C1 baseline owner**. No chunk rewrites them; a new variant is added with `cva` by whichever chunk needs it and noted in that chunk's PR body.

**Root / non-chunk**

| File | Treatment |
| :--- | :--- |
| `main.tsx`, `vite-env.d.ts`, `lib/utils.ts` | C1 |
| `index.css` | **C5** (destructive edit owner; C1 must not touch it) |
| `styles/tokens.css` | **C5** (alias + type-role port) |
| `locales/en.json`, `fa.json` | C1 owner; extended by any chunk — parity enforced by `test/i18n-parity.test.ts` on every run |
| `types/api.d.ts` | **—** generated by `gen:api`; skipped by the token gate (`SKIP_FILES`); regenerate only if `contracts/openapi.json` changes (it does not, in this plan) |
| `test/**` (37 `.test.*` + `setup.ts`) | see 6.2 |

### 6.2 Every test file (37/37)

| Chunk | Test files |
| :--- | :--- |
| C1 (18) | `app-shell`, `entry-redirect`, `entry-routing`, `tma-gate`, `merchant-auth-storage`, `session`, `progressive-disclosure`, `open-in-telegram`, `i18n-parity`, `ux-copy-audit`, `rtl-audit`, `typography`, `tokens`, `tokens-v2`, `ui-foundation`, `design-system-primitives`, `overlay-behaviour`, `format-and-v020a` |
| C2 (5) | `storefront-layout`, `storefront-catalog`, `storefront-product-detail`, `product-card-v2`, `lightbox-image` |
| C3 (4) | `storefront-cart`, `storefront-order-detail`, `customer-address-sheet`, `bottom-sheet` |
| C4 (5) | `merchant-dashboard`, `merchant-orders`, `merchant-customers`, `merchant-panel`, `v020b-checkout` |
| C5 (5) | `category-form`, `currency-sheet`, `currency-wizard`, `category-slug`, `product-share-links` |

Coverage check: 18 + 5 + 4 + 5 + 5 = 37 = the number of `*.test.ts(x)` files in `src/test` (verified with `ls | wc -l`), plus the non-test helper `setup.ts`.

---

## 7. Per-chunk delivery gate checklist

Every chunk ships as **one** PR, opened by `devops` only after all boxes are ticked and the contact sheet is approved.

| # | Gate | Command / artefact | Pass condition |
| --: | :--- | :--- | :--- |
| 1 | typecheck | `pnpm --dir frontend typecheck` | exit 0 |
| 2 | lint | `pnpm --dir frontend lint` | exit 0, no new warnings |
| 3 | tokens (strict) | `pnpm --dir frontend tokens:check` | `0 error(s), 0 warning(s)` for all strict paths (C1 onward; the 4 pre-existing `src/shared` warnings must be gone by the end of C1) |
| 4 | tests | `pnpm --dir frontend test` | all green; file count and test count quoted in the PR |
| 5 | build | `pnpm --dir frontend build` | exit 0 |
| 6 | bundle budget | `pnpm --dir frontend bundle:check` | entry ≤ 128,000 B, total JS ≤ 291,840 B, CSS ≤ 9,728 B (C1–C4) → ≤ 8,704 B (C5) |
| 7 | `ui:audit`, 4 modes × every route of the chunk | one command per route, §a/§d tables | `report.json` shows `fa-light/fa-dark/en-light/en-dark` **PASS**, `unmatchedApi: []`, `precondition.pass: true` |
| 8 | honest failure check | one deliberate red run (delete a fixture stub or a marker) | exits `1` with a `precondition`/`no-horizontal-scroll` failure quoted in the PR — proves the gate is not vacuous |
| 9 | real-stack smoke (once per chunk) | `docker compose … up -d --build --wait` + `node e2e/full-stack.mjs` + `ui:audit --base-url http://localhost:8080 --init-data <signed>` | same 5 checks pass against real seeded data |
| 10 | `contact-sheet.png` | per route, `--out-dir` | 2×2 grid of the 4 modes, real content, sent to Telegram for the owner's visual approval |
| 11 | vision self-review (conditional) | `vision_analyze` on a **≤800 px wide JPEG** of the contact sheet | ≤2 fix-verify rounds; if vision is unavailable, record `visual_review: skipped (auxiliary.vision unavailable)` — never block |
| 12 | `STRICT_DIRS` | `frontend/scripts/check-design-tokens.mjs` | matches §c exactly; folder entries only where the folder is 100% migrated |
| 13 | `STATUS.md` | append one timestamped entry (role tag `frontend`/`qasec`, files, gates with **real numbers**, open risks) | no duplicate of a previous entry |
| 14 | acceptance criteria | §e table for the chunk | every row ticked, each with the artefact that proves it |
| 15 | PR | `devops` opens it; body lists routes, fixtures added, `STRICT_DIRS` delta, bundle numbers, and any test edited with reason | `architect` reviews contracts; `qasec` reviews evidence |

Chunk-specific gate deltas:

| Chunk | Delta |
| :--- | :--- |
| C1 | Gate 3 tightens from "0 errors" to "0 errors **and** 0 warnings"; gates 6 and 7 do not exist yet at the start of the chunk — the chunk *creates* them (`check-bundle-budget.mjs`, harness v2) and must prove them working. |
| C2 | First chunk to audit a **public** route; proves fixtures work without a session. |
| C3 | Cart audit must fail if the pre-seeded cart is dropped (assert this explicitly). |
| C4 | Highest reference coverage — declare which of the 5 manifest sections was opened, per the "1–2 images per section" rule. |
| C5 | Gate 6 tightens to 8,704 B; `DESIGN_SPEC.md` §7 pointer updated by `architect` in the same PR series. |

---

## 8. Risks

| ID | Risk | Impact | Mitigation |
| :--- | :--- | :--- | :--- |
| R1 | **Entry bundle headroom is only 6,283 B** (121,717 of 128,000). `AuthPage` + `OnboardingPage` are statically imported, so every shared/ui primitive they pull is entry-loaded. | A shell refactor can break the hard gate with no visible regression. | Chunk 1 checks `bundle:check` after **every** file, not at the end; keep new primitives out of `/auth`/`/onboarding`; if needed, lazy-load the storefront-slug form inside `AuthPage`. |
| R2 | Total JS headroom is 8,764 B (283,076 of 291,840). Four chunks of page rewrites plus new shared components. | A later chunk fails the gate and is blocked. | Same per-file discipline; measure after each file; prefer deleting legacy wrappers over adding new ones; never add a Radix package casually. |
| R3 | **Deleting legacy CSS is not a pure deletion** — 63 `bg-surface`, 34 `surface-elevated`, 21 `text-success`, 23 `type-title`, 73 `type-caption` usages depend on it. | A naive delete blanks entire screens in one commit. | Aliases in `tokens.css` (§C5-A3/A4) + a before/after screenshot diff per route. Zero page class changes is the success criterion. |
| R4 | `test/tokens.test.ts` parses `index.css :root` and encodes the **legacy** ADR-0004 contract; `test/typography.test.ts` parses `index.css` too. | Chunk 5 cannot go green without retiring/re-pointing them. | Named explicitly in C5 (A6) and in the PR body; `qasec` reviews the removed assertions rather than accepting a deleted file silently. |
| R5 | **The audit can lie.** Fixtures that stub every endpoint can photograph a page state the backend never produces (e.g. `total: 0` KPI, missing field). | Green audit, broken product. | Mandatory real-stack smoke per chunk (gate 9) + `unmatchedApi` fail-loud + KPI/order/customer fixtures with non-zero data. |
| R6 | `--mock-tma` uses an unsigned `hash=mock`; the backend must reject it. | Anyone "fixing" a 401 by loosening server verification would break the security model. | Never change server-side verification for audits; use `--init-data <signed>` for real stacks (same HMAC path `e2e/full-stack.mjs` already uses). |
| R7 | Harness v2 grows a mini-framework (routing, storage, interactions) inside a "script". | Maintenance burden, silent drift from the documented §4 contract. | Keep it dependency-free; every new behaviour gets a line in `ui-foundation-step3.md`'s successor (§4.2 of this plan is the contract) and a unit test (`audit-fixtures.test.ts`). |
| R8 | `shared/ui` primitives are shared by chunks 1-3; a Chunk 1 styling change can visually break a Chunk 3 page not yet audited. | Late-surfacing regressions. | Chunk 1's `STRICT_DIRS` is file-precise, and gate 7 audits *every already-migrated* route at each chunk (cumulative smoke: 1 route per earlier chunk), not just the new ones. |
| R9 | Vision review may be unavailable (401/402/429/timeout), and full-size tall PNGs time out the route. | Blocks sign-off if treated as mandatory. | Skill rule: downscale to ≤800 px wide JPEG q≈75, max 2 rounds, graceful fallback string in the report; contact sheet still goes to the owner. |
| R10 | Legacy `--success`/`--warning` semantics differ from DESIGN_SPEC (`--success-foreground` on `card` vs on `success-soft`). Aliasing `--success → --success-foreground` changes a few contrast pairs. | A previously "fine" pill becomes marginal. | `tokens-v2.test.ts` contrast block already measures the DESIGN_SPEC pairs; add the two alias pairs (`success-foreground` on `card`, `warning-foreground` on `card`) to that block in C5 and require ≥4.5:1. |
| R11 | Shopify-style data volume assumptions (e.g. `pageSize: 20`) vs fixtures with 3 rows can hide pagination bugs. | Pagination untested at the audit level. | Fixtures use `total: 57` with 3 rendered rows so `1–3 of 57` and the Prev/Next states are both visible. |

---

## 9. Open questions and corrections to the brief

Verified corrections (the brief's numbers differ from the tree; the tree wins):

| # | Brief said | Verified |
| --: | :--- | :--- |
| Q1 | manifest keys `customers`, `product-list`, `product-add` | Actual keys are `customers-list`, `customer-detail`, `products-list`, `product-create`, `product-edit`, plus `settings`. §C2/C4/C5 use the real keys. |
| Q2 | "src/test: 40 test files" | **37** `*.test.ts(x)` + `setup.ts` (38 files in the directory; vitest reported "38 files, 385 tests" at step 3). §6.2 matrix covers all 37. |
| Q3 | "`ui:audit` … 4 modes, 5 checks" | Confirmed: 4 modes × 5 checks, 731-line harness, flags exactly `--base-url --route --out-dir --mock-tma`. |
| Q4 | "CSS budget 9.5 kB with a note to revert to 8.5 kB" | Confirmed in `DESIGN_SPEC.md` §7. Note the step-3 STATUS used two conversions (8,704 B and 8,500 B); this plan fixes the arithmetic at `8.5 × 1024 = 8,704` and `9.5 × 1024 = 9,728`. |

Genuinely open (needs an owner decision, not a guess):

| ID | Question | Proposed default if unanswered |
| :--- | :--- | :--- |
| O1 | Should `ui:audit` gain a **contrast** assertion (§2) now that mid-migration screens mix layers? | No — the contrast contract is already static and deterministic in `tokens-v2.test.ts`; duplicating it in a browser gate adds flake. Revisit after C5. |
| O2 | Do we migrate the remaining `type-*` classes to the DESIGN_SPEC §3 `text-*` roles, or keep `type-*` as aliases? | Keep as aliases in `tokens.css` (zero visual delta, reversible); register the rename as debt in `STATUS.md`. |
| O3 | `shared/ui` deletion: after C5, do we keep the thin wrappers or delete the folder? | Keep for C5; a separate "delete `src/shared/ui`" change is out of scope here (it would move ~40 call sites at once). |
| O4 | Where does the real-stack seed fixture live (docker init script vs `e2e/full-stack.mjs` reuse)? | Reuse `e2e/full-stack.mjs`; do not add a second seeding path. |

---

## 10. Traceability

| DESIGN_SPEC / request item | Where it lands in this plan |
| :--- | :--- |
| §1 no hardcoded colours | `STRICT_DIRS` progression (§c per chunk) + gate 3 |
| §1 brand blue only on Tier-1 moments | C1 CTA, C4 KPI figures, C5 save/primary buttons (§e rows) |
| §2 tokens | C5 alias table (no new hexes), `tokens-v2.test.ts` untouched until C5 |
| §3 typography + RTL | `rtl-audit.test.ts` + `typography.test.ts` in every chunk's test set; harness `input-font-size` |
| §4 layout / 44px / safe area | harness `no-horizontal-scroll`, `touch-targets`; C3 gate C3-A5 |
| §5 z-index scale | C2 products/cards, C3 sheets/dialogs, C5 modals (`overlay-behaviour.test.tsx`) |
| §6 canonical patterns | §b reference tables per chunk (KPI grid, accordion rows, form cards, product card) |
| §7 budgets | gate 6 (`bundle:check`), C5 flip 9,728 → 8,704 B, `DESIGN_SPEC.md` §7 revert |
| `ui-foundation-step3.md` §4.4/§4.5 (5 checks, report shape) | §4.2 item 4 — precondition lives **outside** `checks`, the documented contract is preserved |
| `token-gate-notes.md` "scan `frontend/src`, not just `components/ui`" | §c: the end state is `src/app`, `src/features`, `src/shared`, `src/components/ui` |
| skill `telegram-miniapp-ui` pre-delivery gate | §7 gates 1-15 (STRICT_DIRS, real commands, 4-mode audit, contact sheet, vision fallback) |
| No API / gate / storage behaviour change | Chunks 1-5 acceptance rows C1-A4…A7, C4-A6; explicit non-goals in the header |

---

*End of plan. This document is the contract for chunks 1-5; any deviation must be raised to `default` before implementation, and every deviation accepted must be appended to `STATUS.md` as debt.*

---

## 11. Owner decisions and pre-implementation notes

Recorded by `architect` on `feat/ui-chunk1-shell-auth`, 2026-12-01. Binding for chunks 1-5. Where a note here contradicts an earlier section, this section wins and the earlier text stays as the historical record.

### 11.1 Decisions on the open questions (O1-O4)

| ID | Question (§9) | Owner decision | Effect on this plan |
| :--- | :--- | :--- | :--- |
| O1 | Contrast assertion in `ui:audit` | **REJECTED.** `src/test/tokens-v2.test.ts` stays the one deterministic contrast contract; nothing about contrast is added to the browser gate. | §4.1 gains no flag; gate 7 stays 4 modes × 5 checks. |
| O2 | `type-*` → §3 `text-*`, or keep aliases? | **KEEP `type-*` as aliases** in `tokens.css` — the Chunk 5 aliasing step stays exactly as planned. Every **new or rebuilt** component in chunks 1-5 must use the DESIGN_SPEC §3 roles (`text-page-title`, `text-section-title`, `text-card-title`, `text-body`, `text-input`, `text-label`, `text-caption`, `text-kpi`) and never the legacy `type-display` / `type-title` / `type-body` / `type-caption` names. `type-*` survives only on markup that has not yet been rebuilt. |
| O3 | Delete `src/shared/ui` after C5? | **OUT OF SCOPE** for chunks 1-5. It is a separate change, owned outside this plan. | Chunk 5 §c keeps `src/shared` strict with the wrappers in place; no deletion task is added. |
| O4 | Where does the real-stack seed live? | **REUSE `frontend/e2e/full-stack.mjs`.** Do not add a second seeding path — no docker init script, no duplicate fixture seeder. | Gate 9 already runs `node e2e/full-stack.mjs`; it remains the only seed. |

O1-O4 are **closed**. These decisions supersede the "Proposed default if unanswered" column in §9; §9's table itself is retained unchanged as the historical record.

### 11.2 Token cascade finding (must be handled in Chunk 1, before restyling)

Verified in the working tree, not inferred:

- `frontend/src/index.css:13` imports `./styles/tokens.css`; the legacy `:root` block starts at `frontend/src/index.css:15` and `.dark` at `frontend/src/index.css:39` — **later in the same stylesheet**. Same specificity + later source ⇒ the legacy values win for every name both files declare. The comment at `index.css:9-12` documents that intent, so this is deliberate-but-unfinished, not a defect in `tokens.css`.
- Colliding names today (10): `--background`, `--foreground`, `--primary`, `--primary-foreground`, `--destructive`, `--destructive-foreground`, `--muted`, `--muted-foreground`, `--border`, `--ring`.
- Consequence if untouched — new DESIGN_SPEC v1 components would render with the legacy palette:

| Token | Legacy wins today | DESIGN_SPEC v1 (`tokens.css`) |
| :--- | :--- | :--- |
| `--primary` light | `#0f766e` (`index.css:21`) | `#1A73E8` |
| `--primary` dark | `#14b8a6` (`index.css:44`) | `#257AFD` |
| `--destructive-foreground` dark | `#450a0a` (`index.css:54`) | `#FFFFFF` |

…so **every Chunk 1-4 screenshot would show the old theme** even after the pages are rebuilt.

- **Legacy-exclusive names that must survive until Chunk 5:** `--surface`, `--surface-elevated`, `--secondary`, `--secondary-foreground`, `--border-strong`, `--success`, `--warning`, `--radius`, plus the `.type-*` component classes, `.tabular-nums`, `.safe-top`, `.safe-bottom`, `.no-scrollbar`.
- **Decision:** in Chunk 1, strip **only** the colliding declarations out of the legacy `:root` / `.dark` blocks in `index.css` (and their `@theme inline` mappings) so `tokens.css` wins; keep the legacy-exclusive declarations and their `@theme` mappings untouched. **No token value changes in `tokens.css`** — DESIGN_SPEC §2 is frozen.
- **Ownership delta:** §6.1 and Chunk 5 (a) currently assign `index.css` to C5 alone ("C1 must not touch it"). 11.2 overrides that for the colliding declarations only: C1 owns the `:root` / `.dark` trim plus its `@theme inline` mapping lines; C5 keeps the destructive deletion of the surviving legacy blocks. The line ranges in §2.3 and Chunk 5 (a) must be re-verified after the trim, not assumed.
- **Known consequence to state:** not-yet-migrated screens (`features/merchant`, `features/storefront`) shift accent teal → blue immediately, plus slightly different surface/border hexes. They must be proven non-broken (contrast + no layout change) with **before/after screenshots** and recorded in `STATUS.md` as a deliberate delta.
- **Test consequence:** `frontend/src/test/tokens.test.ts` parses `index.css` `:root` / `.dark` for the legacy ADR-0004 palette. It must be re-pointed to `src/styles/tokens.css` for the colliding names (and keep asserting the legacy-exclusive names against `index.css`), and that edit must be named explicitly in the Chunk 1 PR body.

### 11.3 Auth page defects to fix in Chunk 1

Owner-reported visual defects, verbatim:

- **(a)** The English subtitle must not clip at 375 px width.
- **(b)** The login CTA icon must flip in Persian via `rtl:rotate-180`.
- **(c)** Authentication error messages must be localized instead of showing the raw English API string.

Plus the owner's explicit permission: converting `OnboardingPage` to `lazy()` with `LazyRoute` **is allowed iff** the entry bundle approaches the 128,000 B ceiling. It is not a default task — measure first, then decide, and record the number in the PR body.
