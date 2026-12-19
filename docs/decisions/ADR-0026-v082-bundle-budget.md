# ADR-0026 — v0.8.2 focused fix pack total-JS ceiling: 472,275 → 474,000 B

- **Status:** accepted (2026-12-19)
- **Wave:** v0.8.2 — focused, migration-free fix pack (channel post sync/caption escape, mobile
  orders two-line list, global BottomSheet top dead-space removal, adaptive ProductImageFrame)
- **Branch point:** `main` @ `d430a0b` (v0.8.1)
- **Deciders:** repository owner (the raise was pre-authorised by the wave brief §1), qasec review
- **Related:** ADR-0025 (v0.8.0 RBAC raise), ADR-0024 (ui-light-mode raise), DESIGN_SPEC §7

## Context

The wave touches four mandatory areas, all of them frontend behaviour that ships in lazy chunks:

- the mobile (<640 px) orders view becomes a two-line per-row compact list (`QuickOrderTable`);
- a new shared `ProductImageFrame` renders near-square images with `object-cover` and tall/wide
  ones with `object-contain` over a blurred, contrast-guarded copy of the same image;
- every BottomSheet/Dialog loses the dead top padding (`bottom-sheet.tsx`, `sheet.tsx`,
  `dialog.tsx`);
- the prepared-post preview decodes decimal/hex numeric entities without
  `dangerouslySetInnerHTML` (`channel-post-preview.ts`).

Two ceilings are non-negotiable and did not move:

- `ENTRY_MAX = 130,000 B` — measured `129,132 B` (868 B headroom), v0.8.1 measured `129,098 B`.
- `CSS_MAX = 13,000 B` — measured `11,160 B` (1,840 B headroom), v0.8.1 measured `11,048 B`.

## Measurement (final tree, `gzip -9`, 80 files)

| | v0.8.1 (`d430a0b`) | v0.8.2 tree | delta |
|---|---:|---:|---:|
| Entry JS | 129,098 B | 129,132 B | +34 B |
| Total JS | 471,538 B | 473,035 B | +1,497 B |
| CSS | 11,048 B | 11,160 B | +112 B |

The previous `TOTAL_JS_MAX` (472,275 B, v0.8.1 baseline unchanged) is therefore exceeded by
**737 B**.

Attribution (per-chunk `gzip -9`, compared against a fresh worktree build of `main@d430a0b` on the
same toolchain, matching chunk names):

| Chunk | delta | why it exists |
|---|---:|---|
| `ProductImageFrame-*.js` | +626 B | the adaptive frame shared by the storefront cards, PDP and cart thumbnails |
| `QuickOrderTable-*.js` | +561 B | the two-line mobile list branch (`<640 px`), status select, amount and date composition |
| `cart-*.js` | +295 B | the frame imported by cart thumbnails (chunk boundary moved) |
| `MerchantProductsPage`, `StorefrontProductDetailPage`, `StorefrontCatalogPage`, `StorefrontFavoritesPage`, `status`, `index` | +275 B | PDP contain wrapper, card integration, entity decoder wiring, sheet padding |
| `filter-*.js` | −504 B | chunk boundary rebalance (no feature removed) |

An optimisation pass was run before deciding to raise: the per-chunk diff above shows no duplicated
module and no accidental eager import; every added byte is behaviour the brief requires. Cutting
737 B would mean deleting one of the four mandatory behaviours.

## Decision

Raise `TOTAL_JS_MAX` **once**, after the final measurement, to **474,000 B**:

```
cap = min(474,000 B, measured 473,035 B + 1,000 B) = 474,000 B
```

The wave brief §1 explicitly allowed a minimal, measured raise of ≤ +2,500 B with ADR-0026 and full
sync of `check-bundle-budget.mjs`, `bundle-budget.test.ts` and `DESIGN_SPEC.md` §7. This raise is
+1,725 B against the old ceiling and stops at the hard 474,000 B wall; headroom on the final tree is
965 B.

`ENTRY_MAX` and `CSS_MAX` are unchanged.

## Alternatives considered

1. **Cut one of the four behaviours to stay under 472,275 B.** Rejected: all four are the explicit
   request, and the mobile orders bug is the live production RTL WebView overflow.
2. **Raise to a round 475,000 B.** Rejected: the wall is 474,000 B and the method is
   measurement-derived, never a round number.
3. **Move strings or helpers into another chunk to hide bytes.** Rejected: total JS is the sum of
   every emitted file, so a move cannot change the sum — only the attribution.

## Consequences

- `frontend/scripts/check-bundle-budget.mjs` (`TOTAL_JS_MAX = 474000`), `src/test/bundle-budget.test.ts`,
  `docs/ui-reference/DESIGN_SPEC.md` §7 and this ADR move together; `AGENTS.md` is owner-locked and
  still quotes the older figure — the script is the authority.
- The next wave that lands over `474,000 B` reclaims before raising; the entry ceiling never moves.
