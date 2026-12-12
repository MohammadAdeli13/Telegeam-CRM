# ADR-0018 — v0.4.0 bundle budget (total JS 378,000 → 404,000 B, entry and CSS untouched)

- **Status:** Accepted — the repository owner explicitly approved this raise in-session on 2026-12-11/12, choosing "one documented total-JS raise, entry and CSS untouched, new ceiling set after the final F2 measurement" over cutting shipped UI surfaces.
- **Date (UTC):** 2026-12-12
- **Wave:** v0.4.0 — merchant order/warehouse operations + channel ↔ shop sync
- **Supersedes (total-JS cap only):** ADR-0016 `TOTAL_JS_MAX = 378,000 B`. The entry ceiling (`130,000 B`) and the CSS ceiling (`10,496 B`) are **not** superseded and do not move.
- **Related:** ADR-0017 (this wave's feature ADR), ADR-0016 and ADR-0009 (§2.10 measurement-plus-reserve method)

## 1. Context — measured, not estimated

All figures are `gzip -9` bytes from `frontend/scripts/check-bundle-budget.mjs` on a production
`pnpm build`. The baseline column was produced by building `origin/main` (`4a57c4d`) in a clean
worktree with `--frozen-lockfile`, so both sides are the same toolchain.

| Item | Baseline (`origin/main`, 49 files) | This wave (57 files) | Ceiling | Verdict |
| --- | --- | --- | --- | --- |
| Entry JS | 129,839 B | **129,976 B** | 130,000 B | PASS, 24 B headroom |
| Total JS | 375,867 B | **401,702 B** (+25,835) | 378,000 B | **FAIL, +23,702 B** |
| CSS | 9,848 B | **9,949 B** | 10,496 B | PASS, 547 B headroom |

The entry ceiling was never breached: the wave adds no eager page code, only one router constant,
one flag hook and `useSearchParams` in the products chunk (+137 B total).

### What the 25,835 B bought (per-chunk, measured on the same build)

| Contribution | Δ gzip | Notes |
| --- | --- | --- |
| Shared v0.4.0 copy chunk (`order-ops-copy`, filter labels, fa+en leaves) | +7,607 B | The single largest item; it holds the bilingual strings for filters, bulk status, quick table and import, including the 10 new error codes |
| `MerchantChannelDraftsPage` (lazy route) | +3,442 B | Drafts inbox: session grouping, merge, duplicate badges, TTL, partial completion report |
| `TrackingImportDialog` | +2,587 B | Upload, dry-run preview table, per-row report, atomic rejection rendering |
| `ChannelDraftSheet` | +2,549 B | Per-draft review: images, price/stock, category, merge targets |
| `QuickOrderTable` | +2,397 B | Editable grid with keyboard traversal and row-version concurrency |
| `MerchantOrdersPage` growth | +1,681 B | Filter chips, quick-table toggle, import entry, bulk selection wiring |
| `MerchantSettingsPage` growth | +1,313 B | Channel connection section (link/unlink, permission state) |
| `OrderBulkStatusDialog` growth | +1,193 B | Atomic/partial mode switch, preview, 409 report |
| `MerchantProductsPage` growth | +1,063 B | Publish panel, caption-sync toggle, `?product=` deep link |
| `OrderFilterSheet` growth | +692 B | Carrier/date/tracking filters and multi-status |
| Smaller copy/id helper chunks | +907 B | `channel-copy`, `idempotency-key`, print/share hooks |
| Entry chunk | −308 B | Net shrink (dead code dropped while wiring the new routes) |

Every line is shipped behaviour under the frozen contract (§3–§6); none of it is slack, and the
review brief's "2,133 B headroom" premise no longer held once F1 landed (+12,724 B), which is why the
owner was asked before F2 rather than after.

## 2. Decision

`TOTAL_JS_MAX` becomes **404,000 B** (`394.53 kB`): the measured tree plus a **2,298 B** reserve, by the
ADR-0009 §2.10 method (measurement rounded up, never a round number chosen in advance).

- `ENTRY_MAX` stays **130,000 B**. The measured entry keeps only **24 B** headroom, so any future eager
  import must first free its own bytes.
- `CSS_MAX` stays **10,496 B** (547 B headroom).

## 3. Consequences

- A future wave that exceeds `404,000 B` **must reclaim** before raising again; ADR-0016 already
  recorded that two consecutive raises are not an entitlement. The first candidates for reclaim are
  the shared v0.4.0 copy chunk (`7,607 B`, partly duplicated labels that already exist in the eager
  and v030c bundles) and the two dialogs that each re-implement a preview table.
- Nothing here weakens a gate: the script, the unit test that asserts the constants, and
  `DESIGN_SPEC.md` §7 are updated in the same commit, so the ceiling is enforced, not documented away.
- Rollback is a normal revert of the commit that raises the constant; no data, migration or API change
  is involved.

## 4. Alternatives rejected

1. **Cut the quick table or the tracking import** to fit 378,000 B — rejected: the owner's directive
   forbids scope reduction without explicit approval, and both are headline capabilities of the wave.
2. **Split the wave into two PRs** so each fits the old cap — rejected: the directive requires one
   branch and one PR, and the two axes share the same order/product surfaces.
3. **Raise the entry ceiling too** — rejected: entry is a hard cold-start budget, it passes with 24 B
   headroom, and ADR-0016 states the entry ceiling never moves.
