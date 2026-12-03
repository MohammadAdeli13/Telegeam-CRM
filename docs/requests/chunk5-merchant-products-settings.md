# Chunk 5 — Merchant panel: products, settings, legacy CSS deletion (request + contract)

Status: **ratified at Gate 1 by `default`, 2026-12-02** (direct Gate-1 mode — no `architect` CLI run, per the
`telegram-miniapp-ui` skill's *Execution & Gate Efficiency* rule). Binding for `frontend`, `qasec`, `devops`.
Source of scope: `docs/ui-reference/EXECUTION_PLAN.md` §Chunk 5 (a–e) and §7.

## 1. Scope lock

**In scope (7 product files + 1 docs file + script/test surfaces):**

| Group | Paths |
| :--- | :--- |
| Products screen | `frontend/src/features/merchant/MerchantProductsPage.tsx`, `frontend/src/features/merchant/category-slug.ts` |
| Settings screen | `frontend/src/features/merchant/MerchantSettingsPage.tsx`, `frontend/src/features/merchant/CurrencyChangeWizard.tsx`, `frontend/src/features/merchant/currency-wizard-rules.ts`, `frontend/src/features/merchant/ShippingMethodModal.tsx` |
| CSS migration close-out | `frontend/src/index.css`, `frontend/src/styles/tokens.css` |
| Budget gate | `frontend/scripts/check-bundle-budget.mjs` (`CSS_MAX` 9,728 → 8,704) |
| Token gate | `frontend/scripts/check-design-tokens.mjs` (+ its pinned contract test) |
| Tests | the four Chunk-5 test files below, plus the two `index.css`-parsing tests (`typography.test.ts` re-pointed, `tokens.test.ts` retired per C5-A6) |
| Docs | `docs/ui-reference/DESIGN_SPEC.md` §7 (9.5 kB → 8.5 kB, migration note removed) — prepared by `default` in the same commit that proves CSS ≤ 8,704 B; `frontend` does **not** edit the spec |

**Out of scope (explicit):**

1. **Both owner polish notes stay untouched** (recorded `STATUS.md` 2026-12-02T17:45Z):
   (a) Orders — the status chip row duplicates the count-bearing tab strip; (b) the EN bottom-nav "Customers"
   label truncates at 375 px. Both live in Chunk 4 files (`MerchantOrdersPage.tsx`, `MerchantLayout.tsx`); Chunk 5
   has **no** polish phase in `EXECUTION_PLAN` §Chunk 5 and the total-JS headroom is 1,028 B, so touching them
   would be an unowned edit that spends bytes. Deferred to a separate post-migration polish change.
2. `qasec`'s non-blocking note 3 on Chunk 4 (tab → panel `aria-controls`/`id` pairing) is likewise a
   `MerchantOrdersPage.tsx` edit — deferred with the same reason, recorded in the ADR.
3. No `account-security` / password UI. This app authenticates through Telegram `initData`; no password form
   exists and none may be invented (EXECUTION_PLAN §Chunk 5(b) warning about the reference mock).
4. No backend change, no `contracts/openapi.json` or `frontend/src/types/api.d.ts` churn, no `shared/api/*` diff,
   no new dependency, no new Radix primitive, no new `design-tokens-allow`, no `locales/*.json` diff unless a
   label is provably missing (then both locales + the parity test, and the reason in the PR body).
5. `src/shared/ui` legacy wrappers are **not** deleted (EXECUTION_PLAN §11.3 O3 — separate change, owned
   outside this plan).
6. Route/layout changes: none. `router.tsx`, `MerchantLayout.tsx`, `TmaOnlyGate.tsx`, `EntryRedirect.tsx`,
   `cart-store.ts`, `ui-visual-audit.mjs` stay byte-identical.

## 2. Baseline (measured at `main` @ `50c0ed0`, not projected)

```
pnpm --dir frontend build && pnpm --dir frontend bundle:check      (gzip -9)
  entry JS    123,782 B <=   128,000 B  PASS (4,218 B headroom)   [index-2ENLkmjK.js]
  total JS    290,812 B <=   291,840 B  PASS (1,028 B headroom)   [34 files]
  CSS           9,009 B <=     9,728 B  PASS (719 B headroom)     [index-pSfEznnN.css]
per-asset: MerchantSettingsPage 9,321 · MerchantProductsPage 7,265 · merchant-state 387 · uploads 469
```

The 1,028 B total-JS headroom is the operative constraint for this chunk. It is a ceiling, not an allowance:
the chunk's own spend is capped at **+600 B** (§4 of the ADR), leaving **428 B** unallocated reserve.

## 3. Routes, files, tests

| Route | Rebuilt surface |
| :--- | :--- |
| `/merchant/products` | list (search, products/categories tabs, per-row thumbnail + actions), add/edit product form, category manager, stock adjust, image manager |
| `/merchant/settings` | shop profile (name, slug read-only, currency read-only + wizard), storefront link card, branding (logo, default product image), checkout settings, shipping methods (+ modal), key-value shop info |

Tests (must end green):

- existing: `test/category-form.test.tsx`, `test/currency-sheet.test.tsx`, `test/currency-wizard.test.tsx`,
  `test/category-slug.test.ts`, `test/product-share-links.test.tsx`, `test/typography.test.ts` (re-pointed to
  `styles/tokens.css`), `test/tokens-v2.test.ts` (alias table extended)
- retired: `test/tokens.test.ts` — C5-A6: it asserts the **legacy** ADR-0004 contract parsed out of
  `index.css :root`. Every retired assertion is listed in the PR body; a replacement lives in
  `test/css-layer-cleanup.test.ts`.
- new: `test/design-token-aliases.test.ts` (alias → DESIGN_SPEC token identity),
  `test/css-layer-cleanup.test.ts` (no legacy `:root`/`.dark`/`@theme inline`/`.type-*` in `index.css`),
  `test/category-form.test.tsx` (create/rename, slug generation, edit resends stored slug).

## 4. Requirements (binding)

| # | Requirement |
| --: | :--- |
| C5-A1 | 4 modes PASS on products (list) + create (via `interact`) + edit (via `interact`) + settings: `report.json` × 4, `contact-sheet.png` × 4 |
| C5-A2 | `src/index.css` contains **no** legacy `:root`/`.dark`/`@theme inline` block and no `.type-*` rules; `test/typography.test.ts` reads `styles/tokens.css` |
| C5-A3 | Every surviving legacy name is covered by a **bridge**: eight names aliased in `tokens.css` as `var(<DESIGN_SPEC token>)` and the four `.type-*` classes re-declared there with their **legacy metrics verbatim**, so no page regresses while the bridge lives. Wave B then replaces the residual legacy class tokens with v1 equivalents (class-string-only sweep, 14 files / 135 occurrences, each file named in the PR body) and deletes the bridge — the end state has **no** legacy layer at all |
| C5-A4 | The bridge introduces **zero** new hex literals — each alias is `var(<DESIGN_SPEC token>)` (`--surface: var(--card)`, `--surface-elevated: var(--muted)`, `--secondary: var(--muted)`, `--secondary-foreground: var(--foreground)`, `--border-strong: var(--input)`, `--success: var(--success-foreground)`, `--warning: var(--warning-foreground)`, `--radius: var(--radius-control)`); asserted in `tokens-v2.test.ts` while the bridge exists, and the sweep's own assertion in `design-token-aliases.test.ts` after it |
| C5-A5 | CSS ≤ **8,704 B** gzip; `CSS_MAX` = 8,704; `DESIGN_SPEC.md` §7 reverted to 8.5 kB with the migration note removed. **Measured floor is 8,718 B** (§4.4 of the ADR): if wave B cannot free the last 14–60 B from the rebuilt pages, the chunk stops and the owner decides — no silent ceiling change |
| C5-A6 | `test/tokens.test.ts` retired or rewritten against `tokens.css`; retired assertions listed in the PR body and reviewed by `qasec` |
| C5-A7 | Form correctness: persistent `<Label>` on every field, 16 px inputs, inline `aria-describedby` errors, `Discard`/`Save` pair, image dropzone tiles 3-up (`grid-cols-3`) |
| C5-A8 | Currency wizard: preview → confirm → irreversible warning; `PATCH`/`POST` payloads unchanged; rules unit-tested |
| C5-A9 | Shipping method modal keeps `z-50`/`z-40` discipline and confirms destructive delete |
| C5-A10 | No `account-security` password UI; no plaintext password anywhere in fixtures/tests (audit-fixture test scans for it) |
| C5-A11 | Final `STRICT_DIRS` = `src/components/ui`, `src/app`, `src/features`, `src/shared` folders, **0 error(s), 0 warning(s)** |
| C5-A12 | `bundle:check` total ≤ 291,840 B at every checkpoint, chunk spend ≤ +600 B (§4.1 of the ADR), no ceiling constant touched except `CSS_MAX` 9,728 → 8,704 |

## 5. Audit plan (built app + `vite preview`, never `vite dev`)

Start the preview **exactly** as:

```
pnpm --dir frontend build
pnpm --dir frontend preview --host 127.0.0.1 --port 4173 --strictPort
```

| Screen | Route | Fixture | Marker (`expect.selector` / `min`) | Gate |
| :--- | :--- | :--- | :--- | :--- |
| products list | `/merchant/products` | `merchant-products.json` | `main img` ≥ 3, `input[type="search"]` ≥ 1 | 6 products, 4 categories, data-URI images |
| add product | `/merchant/products` | `merchant-product-create.json` + `interact` `{fa:"محصول جدید", en:"New product"}` → `waitFor: "#product-name"` | `#product-name` ≥ 1, `label[for]` ≥ 4 | click after readiness, before screenshots |
| edit product | `/merchant/products` | `merchant-product-edit.json` + `interact` `{fa:"ویرایش محصول", en:"Edit product"}` → `waitFor: "#product-name"` | `#product-name` with non-empty `value` | the only filled-vs-placeholder screen |
| settings | `/merchant/settings` | `merchant-settings.json` | `#settings-shop-name` ≥ 1, `label[for]` ≥ 3 | shop + `shipping-methods` + `settings` stubbed; one shipping method so the delete/confirm row renders |

`#settings-shop-name` exists today (`MerchantSettingsPage.tsx:526-528`); `#product-name` does **not** exist yet —
it is a **new contract id** the rebuild must add on the product name input (the create/edit audit depends on it).
`forbid: ["[role=alert]", "[aria-busy=true]"]` on all four.

## 6. Fixtures and data availability (frozen `api.d.ts`, verified field by field)

`frontend/scripts/audit-fixtures/` — four new files, seeded session passing the real `isValidSession()` (valid
token, `tenants`, explicit `activeTenant`), `/api/v1/` stubs only, matched by method + pathname (+ query subset),
UUIDv4 ids, **only** fields that exist in `frontend/src/types/api.d.ts`:

- `ProductDto` (13): `id, categoryId, name, nameEn, description, price, stock, isActive, primaryImageUrl,
  createdAt, updatedAt, shortId, miniAppProductUrl`
- `ProductImageDto` (7): `id, productId, storagePath, url, altText, sortOrder, isPrimary`
- `CategoryDto` (8): `id, name, nameEn, slug, sortOrder, isActive, createdAt, updatedAt`
- `ShippingMethodDto` (11): `id, name, description, price, freeAboveAmount, isPayAtDestination,
  estimatedDaysText, sortOrder, isActive, createdAt, updatedAt`
- `MerchantShopDto` (18): `id, slug, name, defaultLanguage, currency, isActive, logoUrl,
  defaultProductImageUrl, requireOrderApproval, paymentExpiryMinutes, enableCardToCard, enablePayOnDelivery,
  cardNumber, cardHolderName, bankName, createdAt, updatedAt, miniAppUrl`
- `ShopSettingDto` (2): `key, value`; `UpdateSettingsRequest` = `{ settings: ShopSettingDto[] }`
- `PagedResultOfProductDto` / `OfCategoryDto`: `items, total, page, pageSize`
- `CreateProductRequest` (7): `categoryId, name, nameEn, description, price, stock, isActive`;
  `UpdateProductRequest` (6): `categoryId, name, nameEn, description, price, isActive` — **no `stock`** (stock
  moves only through `POST /merchant/products/{id}/stock-adjust`); `UpdateShippingMethodRequest` carries the
  extra `clearFreeAboveAmount`.

Endpoints to stub (all present in `contracts/openapi.json`): `GET /merchant/products`,
`GET /merchant/categories`, `GET /merchant/products/{productId}/images`, `GET /merchant/shop`,
`GET /merchant/settings`, `GET /merchant/shipping-methods`, plus any second-page/`pageSize` variant the rebuilt
pages issue. `POST /api/v1/auth/telegram` is stubbed in every `--mock-tma` fixture (proven behaviour, Chunks 2–4).

Images in fixtures are the 68-byte 1×1 PNG data URI used by `e2e/full-stack.mjs` — no network, no broken-image
FAIL.

## 7. Gate protocol (this chunk)

1. During edits (`frontend`): `pnpm --dir frontend typecheck` + only the targeted test file(s)
   (`pnpm --dir frontend test <file>`) and a per-file `build && bundle:check` at each wave boundary.
2. End of implementation, **one** combined command:
   `typecheck && lint && tokens:check && test -- --reporter=dot && build && bundle:check`.
3. `default` re-runs the combined gate + the 4-mode `ui:audit` matrix on the fresh build.
4. `qasec` reviews the diff, accessibility/security, `STRICT_DIRS`, retired assertions and the contact sheets —
   **no** re-run of typecheck/lint/test/build (skill rule: non-redundant QA).
5. Gate report + four contact sheets go to the owner. **No commit, push or PR before owner approval** (`devops`
   ships afterwards, PR to `main`, no merge).

## 8. Definition of done

- The four audit runs are 4/4 modes PASS with `precondition.pass: true` and `unmatchedApi: []`.
- CSS ≤ 8,704 B, `CSS_MAX` = 8,704, `DESIGN_SPEC.md` §7 reverted to 8.5 kB with the migration note removed.
- total JS ≤ 291,840 B with the measured table recorded against the §2 baseline.
- `tokens:check` 0 error(s), 0 warnings across the four folder entries.
- Every retired/retargeted assertion named with its reason in `STATUS.md` and the PR body.
- The two owner polish notes are untouched, and that is stated in the PR body.
