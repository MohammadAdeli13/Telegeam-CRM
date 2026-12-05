# ADR-0006 — Total-JS bundle ceiling raised 285 kB → 300 kB

| Field | Value |
| --- | --- |
| Status | Accepted |
| Date (UTC) | 2026-12-05 |
| Decision owner | Repository owner (explicit instruction to `default`) |
| Branch | `feat/wave7-merchant-panel-support` |
| Supersedes (partially) | DESIGN_SPEC §7 total-JS ceiling `291,840 B`; `TOTAL_JS_MAX` in `frontend/scripts/check-bundle-budget.mjs` |
| Unchanged | `ENTRY_MAX = 128,000 B`, `CSS_MAX = 8,704 B` |

## Context

DESIGN_SPEC §7 has enforced three independent gzip ceilings since Chunk 5: entry JS ≤ 128,000 B,
total JS (the sum over **every** emitted `.js`, lazy chunks included) ≤ 291,840 B, CSS ≤ 8,704 B.
`TOTAL_JS_MAX` is a budget on the sum, so `React.lazy`/manual chunking has never been a lever — moving
code between chunks only changes which row grows.

Measured on this branch before the change (`node frontend/scripts/check-bundle-budget.mjs`, gzip -9,
two consecutive builds producing byte-identical assets):

```
entry JS    112,903 B <=   128,000 B  PASS (15,097 B headroom)  [index-BDy8ZZHL.js]
total JS    291,072 B <=   291,840 B  PASS (   768 B headroom)  [33 files]
CSS           8,530 B <=     8,704 B  PASS (  174 B headroom)  [index-oZe6euEY.css]
```

The three ceilings are not interchangeable: the *sum* was at 0.26 % headroom while the entry chunk still
had ~15 kB free. Wave 7 (11 items: five multi-value contact channels, accordion-ised settings, shared
receipt panel, dashboard receipt modal, orders-card restructure) had already been implemented under the
285 kB ceiling with the consolidation levers from `docs/architecture/wave7-bundle-risk.md` (one
dynamic-row builder, one receipt panel, one contact descriptor array, two deleted buttons) and landed at
**+1,730 B vs the `main` baseline (289,342 → 291,072)**, i.e. inside budget without the last reserve
lever (L6, dropping the accordion-trigger icons). Wave 8 was already queued behind it.

The realistic alternatives were:

1. **Apply L6** (drop the leading icon from the 8 accordion triggers, ≈ −260 B). Rejected by the owner:
   it is a visual downgrade of a shipped surface, buys less than one wave of headroom, and the icons stay.
2. **Raise only the total-JS ceiling** to 300 kB (307,200 B). Chosen.
3. **Raise entry or CSS too.** Rejected: entry has 15 kB free (a raise there would hide an accidental
   eager import, which is exactly what the entry ceiling exists to catch) and CSS at 174 B is the
   *binding* constraint for W7/W8 utility usage — raising it would let the stylesheet creep.
4. **Remove features from Wave 7.** Rejected: every item is an owner-requested defect fix.

## Decision

`TOTAL_JS_MAX` becomes **307,200 B (300 KiB / `300 kB`)**.

* `frontend/scripts/check-bundle-budget.mjs` — `export const TOTAL_JS_MAX = 307200;` plus the header
  comment naming this ADR.
* `frontend/src/test/bundle-budget.test.ts` — the pinned constant moves in the same change
  (`300 * KIB`, `307200`), so a silent raise/revert is still a visible test diff.
* `docs/ui-reference/DESIGN_SPEC.md` §7 — the hard-gate line now reads 300 kB with a one-paragraph
  rationale and a link here.
* `AGENTS.md` — the ceiling line agents read before starting work. **Local-only:** this repo excludes
  `AGENTS.md` through `.git/info/exclude`, so that edit does not travel with the merge; the tracked record is the
  script, its pinned test, DESIGN_SPEC §7 and this ADR.

`ENTRY_MAX = 128,000 B` and `CSS_MAX = 8,704 B` are **untouched**. A change to either still requires its
own decided ADR and its own pinned-test diff.

## Consequences

* **Per-artifact enforcement is unchanged.** Entry and CSS are still gated individually, so the wider
  total cannot mask a regression in the eagerly-loaded path, and the CSS deny list in
  `docs/architecture/wave7-bundle-risk.md` §1.1 remains in force.
* **Headroom on the shipped tree:** total 291,165 / 307,200 (**16,035 B**), entry 112,925 / 128,000
  (15,075 B), CSS 8,521 / 8,704 (183 B). CSS is once again the binding constraint for new UI, not JS.
  (At decision time the tree measured 291,072 / 112,903 / 8,530; the final text fixes and the removal of a
  self-inflicted `.size-20` rule moved those last bytes — the conclusion is unchanged.)
* **Discipline does not relax.** `total JS` is still the sum over all chunks; the Wave 7 spend (+1,823 B)
  and every later wave must still be measured before/after and reported per item. The consolidation
  levers are still the preferred way to pay for new UI.
* **Historical records are not rewritten.** STATUS.md entries and earlier wave/ADR documents keep the
  ceiling that was in force when they were written; only the live gate, its pinned test, DESIGN_SPEC §7
  and AGENTS.md carry 307,200 B.
* **Wave 8 planning input:** JS headroom is now ~16 kB while CSS headroom is 174 B — a Wave 8 that adds
  utility classes must plan against CSS first.
