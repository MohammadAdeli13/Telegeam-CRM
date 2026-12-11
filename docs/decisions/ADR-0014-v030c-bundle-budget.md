# ADR-0014 — v0.3.0-c bundle budget (total JS 352,000 → 372,000 B, CSS 9,728 → 10,496 B)

- **Status:** Accepted (owner pre-authorised the ADR-0009 §2.10 method in the v0.3.0-c request)
- **Date (UTC):** 2026-12-10
- **Wave:** v0.3.0-c — order completion, bulk print and advanced coupons
- **Supersedes (total-JS and CSS caps only):** ADR-0013 total-JS cap, ADR-0007 CSS cap; entry unchanged
- **Design input:** `docs/requests/v030c-orders-bulk-print-and-coupons.md`

## Context

Baseline measured on base commit `7e6cf58` with a production build (`pnpm build` + the gzip -9
walker in `frontend/scripts/check-bundle-budget.mjs`):

| Item | Measured | Cap | Headroom |
| --- | --- | --- | --- |
| Entry JS (the chunk `index.html` references) | 129,297 B | 130,000 B | 703 B |
| Total JS (every emitted `.js`, entry included) | 350,159 B | 352,000 B | 1,841 B |
| CSS | 9,510 B | 9,728 B | 218 B |

v0.3.0-c adds five UI surfaces on top of that tree: the orders filter drawer, the bulk bar plus
its status dialog, the print preview and invoice/label builder, the coupon form/eligibility
additions, and the locale growth both of those need in `fa` and `en`. 1,841 B cannot host them,
and 218 B of CSS cannot host `@media print` rules at all.

The entry chunk is **not** the pressure point. Every merchant route is already `lazy()` in
`src/app/router.tsx`, so page-level code never reaches the entry chunk; the wave's growth is a
total-JS problem. That asymmetry drives the split decision below.

## Decision

**1. Entry ceiling stays at 130,000 B, backed by a rule rather than a reserve:** every new UI
surface must be reached through `React.lazy` / dynamic `import()`. No new component may be
imported statically by `MerchantLayout` or `router.tsx`, and new code may only reuse primitives
from chunks already emitted. The 703 B of entry headroom stays unspent: it is the only signal that
catches an accidental static import of a new page module, and spending it would hide exactly the
regression the cap exists to detect.

**2. Raise `TOTAL_JS_MAX` 352,000 → 372,000 B and `CSS_MAX` 9,728 → 10,496 B**, following the
ADR-0009 §2.10 method used by ADR-0006/0007/0011/0012/0013: the cap is the measured tree plus an
allocation, never a round number.

| Item | Bytes |
| --- | --- |
| Measured total JS (gzip -9, base `7e6cf58`) | 350,159 |
| Surface allocation (table below) | 15,100 |
| Unallocated reserve | 6,741 |
| **New `TOTAL_JS_MAX`** | **372,000** |

| Item | Bytes |
| --- | --- |
| Measured CSS (gzip -9, base `7e6cf58`) | 9,510 |
| Print stylesheet rules + coupon/print utilities | 758 |
| **New `CSS_MAX`** | **10,496** |

### Per-surface allocation (all figures gzip -9 bytes, ceilings not entitlements)

| Surface | Cap (B) | Notes |
| --- | --- | --- |
| Order filter drawer (`OrderFilterSheet`, filter chips, date range) | 3,600 | New lazy chunk; consumes existing `Sheet`/`Select` primitives. |
| Bulk bar + bulk status dialog | 2,600 | Lives inside the already-lazy orders page chunk. |
| Print preview + invoice/label builder | 4,200 | Largest surface: layout builder, print CSS entry, window/bluff-free preview. |
| Coupon UI additions (form fields, eligibility badges, error copies) | 1,300 | Two new form controls on an existing lazy route. |
| Locale / i18n growth (`fa` + `en`) | 1,800 | ~60 new keys × 2 files, already minified into the entry-adjacent i18n chunk. |
| New lazy-chunk overhead (chunk wrappers, shared print helpers) | 1,600 | Module plumbing and shared imports duplicated across new chunks. |
| **Allocated total** | **15,100** | |
| **Unallocated reserve** | **6,741** | 30.9 % of the 21,841 B of new headroom, held for reviewer-pass fixes. |

Reserve arithmetic: 372,000 − 350,159 − 15,100 = **6,741 B** (6.58 KiB / 6.74 kB decimal). A full
6,800 B decimal reserve would require `TOTAL_JS_MAX` 372,059; the owner-frozen ceiling is 372,000,
so the reserve is recorded at its exact byte value and each per-surface cap above is a ceiling the
lane must come in **under**, not a balance it may spend.

### CSS

The 758 B CSS growth is for `@media print` rules in `src/features/orders/print/print.css` and the
bulk/filter utilities that cannot reuse an emitted selector. Print rules must use existing semantic
tokens (`DESIGN_SPEC` §3); a new colour, radius or spacing token is a Gate-2 concern, not budget
slack.

## Stop line (mid-implementation)

This wave runs with a checkpoint, not a single final measurement:

1. **After the two frontend lanes each have one green gate** (`typecheck && lint && test` on their
   own surface), run `bundle:check` on the merged tree. If total JS exceeds **372,000 B**, CSS
   exceeds **10,496 B**, or entry exceeds **130,000 B** — stop, report the measured numbers, and do
   **not** raise a ceiling inside the wave. Reconcile by cutting a surface, not by moving the line.
2. **Mid-wave spend check:** when the first lane's surfaces land, if their measured growth already
   exceeds 60 % of the 15,100 B allocation (9,060 B), stop before the second lane starts and report.
   Two half-waves that each look affordable is how the last two ceilings were exhausted.
3. Entry is checked at every stop, because an entry overshoot means a static import, which is a
   defect to fix rather than a budget to raise.

## Recording the ceilings (three files, one change, owned by the orchestrator)

The three numbers must land **simultaneously** in:

1. `frontend/scripts/check-bundle-budget.mjs` — `TOTAL_JS_MAX = 372000`, `CSS_MAX = 10496`,
   `ENTRY_MAX` unchanged at `130000`, plus the header-comment rationale pointing at this ADR;
2. `frontend/src/test/bundle-budget.test.ts` — the pinned constants and any ceiling assertions;
3. `docs/ui-reference/DESIGN_SPEC.md` §7 — the published ceilings table.

A single-file edit is a red gate: the script, the test and the spec are three views of one number.
These three files are **owned by the orchestrator (`default`), not by `architect`**; this design
pass writes only `docs/`.

## Consequences

- The budget stays in one executable place (`check-bundle-budget.mjs`) pinned by one test; the ADR
  explains *why* the numbers moved, the script enforces *that* they hold.
- Total JS ceiling rises 5.7 % (352,000 → 372,000 B) and CSS 7.9 % (9,728 → 10,496 B). Cumulative
  JS growth since v0.3.0-a1 is now 21 % of the 307,200 B baseline — worth a dedicated reduction wave
  before the next feature wave, and explicitly out of scope here.
- The lazy-only rule is the load-bearing constraint: it is what keeps the entry cap honest while
  total JS grows. A reviewer who sees a static import of a new page module should treat it as a
  blocking defect, not a style nit.
- `AGENTS.md` still quotes pre-b4 ceilings (128,000 / 307,200 / 8,704 B). That file is protected
  from agent writes; the script and `DESIGN_SPEC` §7 remain authoritative.

## Alternatives considered

- **Keep 352,000 B and code-split harder.** Rejected: `TOTAL_JS_MAX` sums every emitted `.js`, so
  splitting moves bytes between chunks without removing them — the ledger already records this
  after b6. Only a feature cut frees total bytes.
- **Raise the entry ceiling instead.** Rejected: entry carries no page code, has 703 B of headroom,
  and the cap is the only automated detector of an accidental static import.
- **One ADR per surface (five small raises).** Rejected: five ceilings acquired in five commits
  drift, and each raise would be judged against a different measured tree.
- **Shave an earlier wave's surface to fund this one.** Rejected: the stock-history sheet, the
  share dialog and the icon subsystem are contracted, shipped behaviour; there is no shave
  candidate that does not remove a feature.

## Amendment — 2026-12-11: the wave's copy is code-split, the entry ceiling stays put

The first measured tree of this wave failed the entry cap: **131,240 B against 130,000 B**. The
cause was not a static import of page code — the five new surfaces were lazy as planned — but the
copy they need. The 80 new leaves (order filters, bulk actions, print documents, coupon tag and
discounted-product labels, five error sentences) were added to the two `src/locales/*.json` files
that `shared/lib/i18n.ts` imports eagerly, and two languages of them cost 1,867 B gzip in the entry
chunk. Measured proof: building the same tree with the two locale files reverted to `HEAD` produced
**129,373 B** entry, i.e. the whole overshoot was copy.

Raising the entry ceiling was rejected — it would contradict the user's hard 130,000 B constraint and
destroy the cap's purpose (it exists to catch an accidental eager import, and it would have been
raised to accommodate exactly such an eager import).

Instead the copy moves out of the eager bundle:

- `frontend/src/locales/v030c.{fa,en}.json` hold the wave's namespaces
  (`orders.filters`, `orders.bulk`, `orders.print`, `merchant.coupons` additions). The five new
  `errors.*` codes are deliberately **not** split — see the second amendment below.
- `frontend/src/shared/lib/i18n-v030c.ts` merges both into the running i18next instance with
  `addResourceBundle(..., deep = true, overwrite = true)` at module-evaluation time, so sibling keys
  that stayed in the main files are not dropped.
- Every module that resolves one of those keys imports it for its side effect: `MerchantOrdersPage`,
  `OrderFilterSheet`, `OrderBulkBar`, `OrderBulkStatusDialog`, `OrderPrintDialog`, `CouponFormSheet`,
  `MerchantCouponsTab`, `CartCouponBox`. Rollup emits one shared async chunk, fetched with the first
  surface that needs it and never with the app shell.

Measured after the split: **entry 129,644 B (356 B headroom), total 363,814 B, CSS 9,792 B** —
re-measured on the final tree, which also carries the eager error copy and the print tokens
described in the second amendment. `b6-copy-parity` and `i18n-parity` assert over the
merged tree, so a key that exists in only one language still fails the gate. No ceiling was raised
inside the wave.

## Amendment 2 — 2026-12-11: error copy stays eager, print tokens are named in DESIGN_SPEC §3

Two corrections from the independent review, recorded here because both touch this ADR's budget
and design-system claims.

1. **The five new `errors.*` codes are back in the eager locale files.** The first amendment moved
   them with the rest of the wave's copy, which is wrong for exactly one reason: they are not
   wave-only. `StorefrontOrderDetailPage` resolves `problemMessage(err, t)` and the storefront
   answers a missing order with `order_not_found`; that page never loads the wave's chunk, so a
   buyer would have read the literal key path. Cost: 250 B of entry headroom (606 B → 356 B), which
   is the correct trade — the entry ceiling exists to catch exactly this class of eager import, and
   spending headroom on it is preferable to a raw key on a customer-facing surface.
   `src/test/base-copy-resolution.test.ts` now resolves these codes through the base `i18n`
   instance without importing the wave module, and `safe-error-copy` asserts every
   `PROBLEM_CODE_KEYS` entry against `en.errors`/`fa.errors` alone.

2. **Four print-sheet tokens, documented in DESIGN_SPEC §3.** `--print-paper`, `--print-ink`,
   `--print-muted`, `--print-border` are declared on `html` (outside `:root`, whose 26 rows
   `tokens-v2.test.ts` pins) because a printed sheet must be theme-independent: inheriting
   `--foreground` would print `#F3F5F8` on white in dark mode. Each row is the light half of an
   existing semantic token — no new hue enters the palette — and the four rows plus the rationale
   are now in `docs/ui-reference/DESIGN_SPEC.md` §3 alongside the main table.
