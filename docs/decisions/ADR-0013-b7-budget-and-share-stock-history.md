# ADR-0013 — v0.3.0-b7 bundle budget (total JS 349,000 → 352,000 B)

- **Status:** Accepted (owner pre-authorised the ADR-0009 §2.10 method in the b7 request)
- **Date (UTC):** 2026-12-10
- **Wave:** v0.3.0-b7 — JARAS polish, runtime bot identity and stock history
- **Supersedes (ceiling only):** ADR-0012 total-JS cap; entry and CSS caps unchanged

## Context

The b7 wave shipped three surfaces that could not fit inside the b6 reserve:

1. **Runtime bot identity** — `tma-entry.ts` is now a base-link module fed by
   `GET /api/v1/public/config`; every previously hardcoded `t.me` literal was replaced by a
   helper, so the module carries normalisation, null-safety and a product-deep-link builder.
2. **Merchant share card** — `ShopShareDialog` gained prepared-share issuance, clipboard
   fallback and single-use-token bookkeeping (+`Copy`/`Share2` icons).
3. **Stock history** — `StockHistorySheet` (filters, infinite paging, localised timestamps,
   RTL-correct arrows) plus its wiring in the product card menu, the category products sheet
   and the stock-adjust sheet, the header-less spec table on both PDP and merchant editor,
   stock presets, the nested category tree with collapse controls, and the MoneyInput labels.

b6 closed at 346,956 B total JS with a 2,044 B reserve. The first complete b7 gate measured
**350,159 B** — 1,159 B over the 349,000 B ceiling — with entry at **129,297 B** (703 B under
its 130,000 B cap) and CSS at **9,510 B** (218 B under its 9,728 B cap).

## Decision

Raise **only** `TOTAL_JS_MAX` from **349,000 B to 352,000 B**, following the ADR-0009 §2.10
method that every previous raise used (ADR-0006/0007/0011/0012): the cap is the measured tree
plus a reserve, never a round number pulled from a budget table.

| Item | Bytes |
| --- | --- |
| Measured total JS (gzip -9, final b7 tree, 42 files) | 350,159 |
| Reserve (rounding slack for the next reviewer-pass fixes) | 1,841 |
| **New `TOTAL_JS_MAX`** | **352,000** |

Entry (130,000 B) and CSS (9,728 B) do **not** move: both still pass with headroom
(699 B / 218 B).

## Consequences

- All four budget constants stay in one place (`frontend/scripts/check-bundle-budget.mjs`) and
  are pinned by `frontend/src/test/bundle-budget.test.ts`; the raise lands in the same commit
  as this ADR, the script, the test and `DESIGN_SPEC` §7.
- The reserve is deliberately small (1,841 B ≈ 0.6 % of the tree): b7 is a polish wave, and the
  next feature wave must earn its own cap rather than living on this one.
- `AGENTS.md` still quotes the pre-b4 ceilings (128,000 / 307,200 / 8,704 B). That file is
  protected from agent writes; the authoritative numbers are the script and `DESIGN_SPEC` §7,
  as already noted in `docs/ui-reference/icon-migration.md`.

## Alternatives considered

- **Shave ~1.0 kB in b7.** Rejected: the only candidates were removing the stock-history paging
  control or downgrading the prepared-share dialog, both of which are contracted features of
  this wave; micro-shaving imports of a 42-chunk tree would spend the wave's remaining review
  budget on minifier trivia.
- **Leave the ceiling and ship over budget.** Rejected: `bundle:check` is a hard CI gate.
