# ADR-0021 — v0.4.0 QA-sweep bundle budget: one total-JS raise after consolidation

- Status: **Accepted** (owner rule in `docs/requests/2026-12-14-lane-consolidate-fe.md` §4; executed by `frontend`)
- Date: 2026-12-14
- Owner: `frontend` (measurement + consolidation), approved in advance by the owner's lane brief
- Supersedes: nothing. Amends `TOTAL_JS_MAX` in ADR-0019 §D3 as of this measured build.
- Related: ADR-0009 §2.10 (reserve method), ADR-0019 (v0.6.0 raise, the previous measurement), ADR-0020 (the problem-code wiring this lane closed), `docs/ui-reference/DESIGN_SPEC.md` §7

## 1. Context

Five frontend lanes (FE-A, FE-B, FE-C, FE-D, COPY) landed on `fix/v0.4.0-qa-sweep` and left the tree **red on the total-JS instrument and with no green full gate**. The consolidation lane had one owner rule for the budget, quoted from the brief:

> Rule: prefer no ceiling increase. FIRST try to recover the 9,391 B with real savings and report what you reclaimed … If still over, raise **only** the total-JS ceiling, by the minimum that leaves ≤ 1,000 B headroom … **NEVER raise the entry or CSS ceiling.**

Ceilings in force before this lane, all three instruments read in this tree:

| Instrument | Value | File |
|---|---|---|
| Entry | 130,000 B | `frontend/scripts/check-bundle-budget.mjs` (`ENTRY_MAX`), ADR-0019 §D5 |
| Total JS | 438,000 B | same script (`TOTAL_JS_MAX`), ADR-0019 §D3 |
| CSS | 13,000 B | same script (`CSS_MAX`), ADR-0019 §D3 |
| Pinned copies | 130000 / 438000 / 13000 | `frontend/src/test/bundle-budget.test.ts:72,87,107` |
| Documented copies | §7 table + history | `docs/ui-reference/DESIGN_SPEC.md` §7 |

ADR-0019 fixed 438,000 B on a **435,813 B** tree (70 files, 2,187 B headroom). The agenda for this lane is what happened to that reserve afterwards.

## 2. Baseline — measured on the merged tree, not inherited

`pnpm --dir frontend build && node frontend/scripts/check-bundle-budget.mjs` (gzip -9):

| Metric | Baseline (5 lanes merged) | Ceiling | Headroom |
|---|---|---|---|
| Entry JS | **128,495 B** | 130,000 B | **1,505 B** |
| Total JS | **447,391 B** (74 files) | 438,000 B | **−9,391 B (over)** |
| CSS | **10,844 B** | 13,000 B | **2,156 B** |

Growth since ADR-0019's measurement: **+11,578 B** total JS (435,813 → 447,391) and +471 B CSS, on **four** new lazy copy chunks (70 → 74 files). Entry did **not** grow — it moved 127,956 → 128,495 B (+539 B) and still keeps 1,505 B.

## 3. What was reclaimed before the ceiling moved

Three recovery attempts, in the order the brief asked for, each measured:

### D1 — Dead leaves and unreferenced leaves: −494 B raw, ≈ 0 B in the gate metric

COPY's sweep left keys behind, and the handover list named unreferenced leaves. Deleted from **both** language files of `v070-merchant-b` (identical key sets kept):

| Path | Leaves | Why it went |
|---|---|---|
| `merchantB.post.captionBlockTitle` | 1 | Zero references in `src/` (`rg` proof in the lane report) |
| `merchantB.drafts.status.{ready,collecting,completed,discarded,expired}` | 5 | The drafts list renders `merchantB.drafts.filter.*`, not `status.*` — zero references |
| `merchantB.settings.shippingSummary` | 1 | A second, lazy copy of the eager `merchant.settings.shippingSummary`; the duplicate **shadowed** the eager leaf for `MerchantSettingsPage.tsx:1854`, a real defect, not just bytes. Call site repointed at the eager key, lazy copy deleted |

Kept because they are referenced: `merchantB.drafts.filter.*` (the filter chips).

A/B measurement (leaves restored → rebuilt → pruned → rebuilt, matched per artifact):

| Artifact | With leaves | Pruned | Delta |
|---|---|---|---|
| `channel-copy` chunk (raw) | 8,147 B | 7,653 B | **−494 B** |
| Total JS (gzip -9, 74 files) | 448,150 B | 448,153 B | **+3 B (noise)** |

So 14 short bilingual strings reclaimed **494 raw B** and **nothing measurable** under `gzip -9`: the strings share a dictionary with the rest of the bundle. This is the expected shape of copy pruning, and it is why the 9,391 B gap could not be closed this way.

### D2 — Merge the four `i18n-v070-*` loaders into one module: −577 B, REJECTED

Measured, not estimated: one module importing all eight locale files, the four loaders reduced to side-effect barrels, rebuilt.

| Metric | Four loaders | One loader | Delta |
|---|---|---|---|
| Total JS | 448,153 B (74 files) | **447,576 B** (73 files) | **−577 B** |
| Entry JS | 128,497 B | 128,470 B | −27 B |

Rejected on purpose:

1. It does not close the gap — 447,576 B is still 9,576 B over 438,000 B, so the ceiling raises either way.
2. It trades per-route payload for the total: with one module, every surface that needs one bundle (`StorefrontProductDetailPage`, `StorefrontCartPage`, `MerchantCampaignsPage`, `MerchantSettingsPage`, `theme-mode-menu`, …) loads **all four** (~3,000 B gz beyond what it renders). The two instruments that are actually frozen — the 130,000 B entry ceiling and per-route laziness — exist to protect first paint; buying 577 B of total-JS headroom with a 2–3 kB gz regression on six routes is the wrong direction, and a future wave would pay it back by re-splitting.

The lane brief said this merge "may be near zero". It measured −577 B, i.e. the four loader wrappers plus one chunk boundary, and it is documented here so nobody re-proposes it without this number.

### D3 — Duplicated helpers and unused bilingual strings: none found

- **Jalali grid vs `shared/lib/jalali.ts`:** no duplicated helper. `features/coupons/jalali-grid.ts` holds only grid concerns (`monthGrid`, `jalaliMonthTitle`, `jalaliDayLabel`, `parseJalaliInput`, `toIsoDate`) and `shared/lib/jalali.ts` holds the calendar/instant conversions (`toJalali`, `jalaliToDate`, `jalaliMonthLength`, `formatJalali`, …); the two import from each other rather than restating a rule. Nothing to merge without re-coupling two features.
- **Components shipping fa+en strings they never render:** not a thing in this codebase — copy lives in per-language JSON, and a component renders keys. The real duplication class is **value-duplicated leaves**: 52 lazy leaves repeat an eager string verbatim (39 of them in `v060`, mostly short shared words like `ذخیره`, `ویرایش`, `حذف`). Repointing them at the eager keys would couple unrelated surfaces to one namespace, break the per-surface copy ownership the parity test enforces, and save single-digit bytes per leaf. Rejected.

Conclusion: the gap is the wave's features, not waste. **Recovered: 494 raw B / ~0 B in the gate metric.**

## 4. Where the 9,391 B went

Measured chunk costs of what this QA sweep added (gzip -9, this build):

| Surface | Chunk | gz |
|---|---|---|
| Storefront v0.4.0 copy | `i18n-v070-storefront` (new, lazy) | 968 B |
| Merchant order/print/campaign copy | `i18n-v070-merchant-a` (new, lazy) | 976 B |
| Merchant channel/drafts/digital copy | `channel-copy` (new copy module, lazy) | 3,072 B |
| Theme picker copy | inlined into `theme-mode-menu` (lazy) | ≈ 0 B extra |
| | **Copy bundles** | **≈ 5,016 B** |
| Storefront + merchant surfaces themselves | existing chunks (`StorefrontCartPage` 10,336, `StorefrontProductDetailPage` 6,219, `MerchantChannelDraftsPage` 4,618, `ChannelDraftSheet` 3,351, …) | the remainder |

So **half of the growth is the four lazily-loaded copy bundles** — the price of keeping the new strings out of the 130,000 B entry — and the other half is the two new surfaces plus the storefront/merchant refinements, spread across chunks that already existed.

## 5. Decisions

### D4 — `TOTAL_JS_MAX` 438,000 → **449,000 B** (measured + 847 B)

| Metric | Baseline | Final (after consolidation) | Ceiling | Headroom |
|---|---|---|---|---|
| Entry JS | 128,495 B | **128,497 B** | **130,000 B — unchanged** | 1,503 B |
| Total JS | 447,391 B | **448,153 B** (74 files) | **449,000 B** (was 438,000) | **847 B** |
| CSS | 10,844 B | **10,849 B** | **13,000 B — unchanged** | 2,151 B |

The raise is the minimum that satisfies the owner rule: measured 448,153 B + ≤1,000 B headroom = 449,000 B (847 B). No round-number padding, no reserve beyond the rule.

Consolidation's net effect on the gate metric: **+762 B** — `−494 B` from pruning (D1) against `+1,256 B` from the ADR-0020 wiring this lane had to land (`MERCHANT_PROBLEM_LEAVES` / `BUYER_PROBLEM_LEAVES` code tables, the `retryAfterSeconds` field, and the four-member back-in-stock resolver in `wishlist.ts`). The wiring is the deliverable, so it is not a saving to find.

### D5 — Entry and CSS do not move

Entry measures 128,497 B (1,503 B headroom) and CSS 10,849 B (2,151 B headroom) — both pass unchanged, so neither ceiling is touched. Every new surface in this sweep is either a lazy route or a lazy copy chunk; nothing new is imported by `main.tsx` / `app/App.tsx`.

### D6 — The three instruments stay in sync in one change

`check-bundle-budget.mjs` (`TOTAL_JS_MAX` + a comment pointing here), `frontend/src/test/bundle-budget.test.ts` (two pinned assertions) and `docs/ui-reference/DESIGN_SPEC.md` §7 are updated in the same diff, by the ADR-0019 §D3 precedent: a constant that the test or the spec contradicts is worse than either alone.

## 6. Rollback / review triggers

- Any future wave over 449,000 B reclaims before raising, and each raise carries its own ADR with measured numbers.
- The entry ceiling never moves; neither does CSS without its own measurement.
- If a future wave needs per-route relief, the lever is splitting the copy bundles per surface again (the D2 experiment is the cautionary number).
- Next wave's `frontend` lane should re-measure with the same command and record the delta against **448,153 B**, not against this ADR's ceiling.
