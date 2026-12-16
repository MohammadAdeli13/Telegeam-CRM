# ADR-0023 — v0.7.0 ProductVariants bundle budget: one measured total-JS raise (PR-2)

- Status: **Accepted** (owner licence in the v0.7.0 wave brief: raise `TOTAL_JS_MAX` once, after the final measurement, to `measured + ≤ 1,000 B`, behind this ADR; executed by `frontend`)
- Date: 2026-12-16
- Owner: `frontend` (measurement), approved in advance by the owner's v0.7.0 PR-2 brief
- Supersedes: nothing. Amends `TOTAL_JS_MAX` in ADR-0021 as of this measured build.
- Related: ADR-0009 §2.10 (reserve method), ADR-0021 (previous raise, `449,000 B`), `docs/requests/v0.7.0-product-variants.md` §3.5 (lazy-panel requirement), `docs/ui-reference/DESIGN_SPEC.md` §7

## 1. Context

v0.7.0 PR-2 is the **frontend-only** half of product variants. PR-1 (backend, merged on
`main` @ `03fe13f`) already exposes every route, DTO and problem code, so PR-2 adds no
backend surface — only merchant management UI, storefront variant display, cart lines keyed
on `(productId, variantId)`, order/invoice variant snapshots and the bilingual copy that
travels with them.

The locked contract (§3.5) requires the variant management panel to be a **lazy**
component so the entry ceiling is not touched. It explicitly notes that `TOTAL_JS_MAX`
counts lazy chunks too, and that the price of the new lazy surface is paid there.

Ceilings in force before this PR, read from `frontend/scripts/check-bundle-budget.mjs`:

| Instrument | Ceiling | Constant |
|---|---|---|
| Entry JS | 130,000 B | `ENTRY_MAX` |
| Total JS | 449,000 B | `TOTAL_JS_MAX` |
| CSS | 13,000 B | `CSS_MAX` |
| Pinned copies | 130000 / 449000 / 13000 | `frontend/src/test/bundle-budget.test.ts` |
| Documented copies | §7 bundle table | `docs/ui-reference/DESIGN_SPEC.md`, `AGENTS.md:25` |

## 2. Baseline — measured on `03fe13f`, not inherited

`git worktree add /tmp/base-v070 03fe13f`, same `node_modules`, `vite build` +
`node scripts/check-bundle-budget.mjs` (gzip -9):

| Metric | Baseline (`03fe13f`) | Ceiling | Headroom |
|---|---|---|---|
| Entry JS | 127,217 B | 130,000 B | 2,783 B |
| Total JS | 447,821 B (73 files) | 449,000 B | 1,179 B |
| CSS | 10,897 B | 13,000 B | 2,103 B |

## 3. Final measurement — the PR-2 tree

Same toolchain, full chained gate green before measuring
(`typecheck && lint && tokens:check && test && build && bundle:check`):

| Metric | Baseline | Final | Δ | Ceiling | Headroom |
|---|---|---|---|---|---|
| Entry JS | 127,217 B | **127,550 B** | +333 B | 130,000 B | 2,450 B |
| Total JS | 447,821 B (73 files) | **457,309 B** (76 files) | **+9,488 B** | 449,000 B | −8,309 B (over) |
| CSS | 10,897 B | **10,933 B** | +36 B | 13,000 B | 2,067 B |

Entry stayed under its ceiling: the only entry growth is the four new problem codes
(`variant_required`, `variant_stock_managed`, `variant_in_use`, `last_active_variant`) and
their `errors.*` copy in the base locale (the fifth, `sku_taken`, already existed). Every
page-level surface is a lazy chunk, and the merchant panel is its own chunk that the
products page requests only when the «گزینهها و تنوع» section is opened.

### Per-chunk attribution (gzip -9, `.js` + `.css` assets)

| Chunk | Before | After | Δ | What it is |
|---|---|---|---|---|
| `MerchantProductVariantsPanel.js` | — | 4,248 B | **+4,248 B** | new lazy panel: create/edit/toggle/reorder/delete, options editor, per-variant stock adjust, image picker |
| `i18n-v070-variants.js` | — | 2,683 B | **+2,683 B** | new lazy bilingual copy bundle (fa + en) for all variant surfaces |
| `cart-store.js` | — | 1,149 B | **+1,149 B** | cart line keyed on `(productId, variantId)` — extracted into its own shared chunk (it is now imported by the catalog, PDP, cart and order paths) |
| `MerchantProductsPage.js` | 24,404 B | 24,957 B | +553 B | section shell, guards (product-level stock lock, digital × variants hint), lazy import wiring |
| `StorefrontProductDetailPage.js` | 6,352 B | 6,801 B | +449 B | chip selector, live price/compare-at/stock/image switch, variant back-in-stock bell |
| `index.js` (entry) | 127,217 B | 127,550 B | +333 B | 4 problem codes + copy |
| `StorefrontCartPage.js` | 10,338 B | 10,583 B | +245 B | variant rows, `variant_required` line recovery |
| `wishlist.js` | 2,566 B | 2,677 B | +111 B | variant-scoped status key + cache write |
| `ProductCardV2.js` | 2,263 B | 2,366 B | +103 B | «از X تومان» / «ناموجود» states |
| `StorefrontOrderDetailPage.js` | 6,532 B | 6,611 B | +79 B | immutable variant snapshot |
| `MerchantOrdersPage.js` | 9,800 B | 9,868 B | +68 B | variant label/options (+SKU) in the merchant detail |
| `MerchantSettingsPage.js` | 15,508 B | 15,570 B | +62 B | `affectedVariantCount` in the currency-change preview |
| `StorefrontFavoritesPage.js` | 1,754 B | 1,800 B | +46 B | from-price/OOS in the grid card |
| `index.css` | 10,897 B | 10,933 B | +36 B | chip/row styles |
| `StorefrontCatalogPage.js` | 4,001 B | 4,036 B | +35 B | card wiring |
| small shifts | | | ±1–3 B each | gzip byte shifts |
| shrunk chunks | | | −678 B | `cart-context`, `useMerchantFeatures`, icon/dialog splits after `cart-store` extraction |

Net: **+9,488 B**, of which **6,931 B** is the two brand-new lazy chunks
(panel + copy bundle) and **1,149 B** the extracted cart-store chunk.

## 4. What was not reclaimed, and why

- **The copy bundle is not inlined into the panel/route chunks.** It is shared by the
  merchant panel, catalog card, PDP, cart page, both order-detail pages and the currency
  wizard; inlining would add its bytes to each of those route chunks and break the
  entry-neutrality of the storefront. ADR-0021 §D2 already measured that trade as a
  per-route regression and rejected it.
- **No dead-leaf pruning was available**: the new bundle carries only keys the new surfaces
  render; the parity test (`v070-variants-copy.test.ts`) and the `b6-copy-parity` count
  pins (`fa` = `en`) fail on an orphan leaf.
- **No further splitting**: the panel is one dialog-like surface; splitting its options
  editor would buy a few hundred bytes at the cost of an extra request round-trip in TMA.
- **Entry growth is irreducible** (the four problem codes must be in `PROBLEM_CODE_KEYS`,
  which the shared `client.ts` owns) and it stayed within the unchanged 130,000 B ceiling.

## 5. Decision

Raise **only** `TOTAL_JS_MAX`, once, to `measured + ≤ 1,000 B`:

```
457,309 B (measured)  →  TOTAL_JS_MAX = 458,000 B   (headroom 691 B)
```

- `ENTRY_MAX` stays **130,000 B**; `CSS_MAX` stays **13,000 B**. Both currently pass.
- The same value is pinned in `frontend/src/test/bundle-budget.test.ts` and documented on
  the single ceiling line of `AGENTS.md:25` and the §7 bundle paragraph of
  `DESIGN_SPEC.md`. Note: `AGENTS.md` is **not tracked in git** (it is listed in
  `.git/info/exclude`), so the tracked pins that ship with this PR are the script, the test
  and `DESIGN_SPEC.md`; the on-disk `AGENTS.md:25` line was kept in sync locally only.
- `frontend/scripts/check-bundle-budget.mjs` remains the single source of truth.

## 6. Consequences & rollback

- The next wave starts with **691 B** of total-JS headroom. Any wave that lands page code
  must either reclaim its bytes or bring its own measured ADR — never a round-number raise,
  and never an entry/CSS raise.
- Rollback trigger: if `TOTAL_JS_MAX` is still over at the end of the next wave, trim a
  surface; do not cascade raises.
- The panel chunk (4,248 B) is the first thing to re-examine if a future wave needs space:
  it can drop to a read-only list with the edit dialog behind a second lazy import.

## 7. Post-review re-measurement — final PR-2 tree

The 375-px visual audit, the full-stack E2E and the qasec review then changed the tree in
three ways, all inside the same PR: the order-line `data-testid="order-item-variant"`, the
variants-panel `creating` flag (a zero-variant product could not open the editor), and the
qasec fixes — variant-aware reorder-from-order, the variant image picker, the sold-out
variant back-in-stock bell, the client-side 100-variant cap (the lazy `variants.limitReached`
leaf was folded into the base `errors.variant_limit_exceeded` copy), the
`variant_not_applicable` cart copy and their tests. Re-measured with the same toolchain
(`pnpm build && pnpm bundle:check`, gzip -9) on the final tree:

| Metric | Final tree | Ceiling | Headroom |
|---|---|---|---|
| Entry JS | **127,594 B** | 130,000 B | 2,406 B |
| Total JS | **457,904 B** (76 files) | 458,000 B | 96 B |
| CSS | **10,962 B** | 13,000 B | 2,038 B |

The same numbers were reproduced under Node 20 (the CI toolchain) against the same `dist`:
entry 127,594 B, total 457,904 B, CSS 10,962 B. The ceilings did not move; the raise
decision stands. The §3 per-chunk table is the measurement taken at the raise.
