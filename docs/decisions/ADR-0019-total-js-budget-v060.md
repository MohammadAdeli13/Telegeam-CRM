# ADR-0019 — v0.6.0 bundle budget: five features inside a frozen entry ceiling

- Status: **Accepted** (pre-approved by the owner in the v0.6.0 intake, `docs/requests/v0.6.0-wishlist-a11y-automation.md` §0)
- Date: 2026-12-14
- Owner: `architect` (design), executed by `default` at step W4
- Supersedes: nothing. Amends the numbers in ADR-0018 (total JS) as of the final measured build.
- Related: ADR-0007 (lazy-loading method), ADR-0009 §2.10 (reserve rule: measured + ~2 KB), ADR-0014 (CSS raise precedent), ADR-0016/ADR-0018 (total-JS raises), `docs/architecture/v0.6.0-contract.md` §11.5

## 1. Context

v0.6.0 ships five feature families — wishlist (products + shops), a colorblind-safe palette, automatic digital delivery, back-in-stock / low-stock alerts, and targeted campaigns with a dispatch worker. The intake freezes the Entry ceiling at 130,000 B and pre-approves exactly **one** raise of `TOTAL_JS_MAX` (and of `CSS_MAX` only if the palette rows need it), to be applied after the final measured build.

Ceilings in force at `2ea4c29`, all three instruments read in this tree:

| Instrument | Value | File |
|---|---|---|
| Entry | 130,000 B | `frontend/scripts/check-bundle-budget.mjs` (`ENTRY_MAX`) |
| Total JS | 404,000 B | same script (`TOTAL_JS_MAX`), ADR-0018 |
| CSS | 10,496 B (10.25 KiB) | same script (`CSS_MAX`), ADR-0014 |
| Pinned copies | 130000 / 404000 / 10496 | `frontend/src/test/bundle-budget.test.ts:34,68,71` |
| Documented copies | §7 table + history | `docs/ui-reference/DESIGN_SPEC.md` §7 |

## 2. Baseline — measured on this branch, not inherited

Measured with `pnpm --dir frontend build && node frontend/scripts/check-bundle-budget.mjs` (gzip -9, 57 files):

| Metric | Measured | Ceiling | Headroom |
|---|---|---|---|
| Entry JS | **129,633 B** | 130,000 B | **367 B** |
| Total JS | **402,612 B** | 404,000 B | **1,388 B** |
| CSS | **9,910 B** | 10,496 B | **586 B** |

For comparison, the v0.5.0 ledger recorded 401,702 / 129,976 / 9,949 — the branch point is 910 B lighter on total, 343 B lighter on entry and 39 B lighter on CSS (the v0.5.0 fix wave removed more than it added). **Headroom is 367 B on Entry and 1,388 B on total: five features cannot land inside the current total ceiling, and cannot touch Entry at all.**

## 3. Decisions

### D1 — Entry stays frozen at 130,000 B; this wave adds **0 B** to Entry

Every new surface is a lazy route or a section inside an already-lazy chunk. Concretely: `favorites` and `campaigns` are `React.lazy` entries in `router.tsx`; the colorblind palette's pre-paint bootstrap is a static inline `<script>` in `index.html` (0 B of JS budget); the palette switch lives in already-lazy surfaces (`MerchantSettingsPage` chunk 62.25 kB / 15.47 kB gz, storefront menu inside `StorefrontLayout` chunk 13.31 kB / 4.45 kB gz). Nothing new is imported by `main.tsx` or `App.tsx`.

Verification: `check-bundle-budget.mjs` reports `entry JS 129,633 B <= 130,000 B` before **and** after the wave, and a test asserts that `main.tsx` and `app/App.tsx` do not import `a11y-palette`, `FavoriteHeart`, or any `features/*` module of this wave.

### D2 — Per-surface lazy-chunk allocation

| # | Surface | Chunk it lands in | Cap (gzip) |
|---|---|---|---|
| 1 | Favorites page, two tabs, empty states | new `FavoritesPage` | 5,500 B |
| 2 | Heart button + catalog hydration (`productIds`) | `StorefrontCatalogPage` / `ProductCardV2` | 1,600 B |
| 3 | PDP heart, back-in-stock button, status icons | `StorefrontProductDetailPage` | 2,200 B |
| 4 | Merchant digital-delivery section (form) | `MerchantProductsPage` | 8,000 B |
| 5 | Digital codes sheet, uploader, counters | new `DigitalCodesSheet` | 6,500 B |
| 6 | Buyer digital-delivery card | `StorefrontOrderDetailPage` | 2,600 B |
| 7 | Campaign composer (audience, editor, preview, confirm) | new `CampaignsPage` | 11,000 B |
| 8 | Campaign history + progress + cancel | same `CampaignsPage` chunk | 4,200 B |
| 9 | Notification-preferences switch | `StorefrontOrdersPage` / menu sheet | 1,100 B |
| 10 | `v060` copy bundle | lazy i18n chunk (`i18n-v060`) | 5,000 B |
| | **Allocated** | | **47,700 B** |
| | **Unallocated reserve** | | **≥ 4,000 B** |

Total after the wave, if every cap is hit exactly: 402,612 + 47,700 = **450,312 B**. With the reserve, the planning number is **454,312 B**; §5 fixes the ceiling at the *measured* value + ~2 KB, not at this plan.

Each cap is a review criterion: a lane whose chunk exceeds its cap either justifies it in the PR body with a measured table or cuts (§4 stop line).

### D3 — Colorblind palette: CSS cost measured, ceiling likely unchanged

The palette is two new blocks in `frontend/src/styles/tokens.css` — `html[data-a11y-palette='colorblind']` and `html.dark[data-a11y-palette='colorblind']` — 16 declarations each, 32 rows total, no new selector machinery and no new utility classes.

Measured in isolation on this VM (`gzip -9` over the exact declaration set, newlines and indentation stripped as the Vite CSS minifier does):

| | Bytes |
|---|---|
| Raw block pair | 1,140 B |
| Minified raw | 987 B |
| **Minified gzip -9 (what the gate counts)** | **348 B** |

Projected CSS after the wave: 9,910 + 348 = **10,258 B** against a 10,496 B ceiling → **238 B headroom, `CSS_MAX` unchanged.**

That projection assumes no other CSS change (no new utility, no new keyframe, no `index.css` edit) — which the intake requires anyway, since the whole feature is a palette override. If the measured build lands above 10,496 B, the intake's pre-approval covers a single raise to measured + 2 KB, applied in the same W4 change as D4.

### D4 — One raise, at the end, in four files at once

After the final measured build, `default` sets:

- `TOTAL_JS_MAX` in `frontend/scripts/check-bundle-budget.mjs` = **measured total + 2,048 B**, rounded up to the next 1,000 B (ADR-0009 §2.10 method: ~2 KB of reserve so the next small fix wave does not need its own ADR);
- `CSS_MAX` = 10,496 unchanged, unless D3's measurement exceeds it, in which case measured + 2,048 B, same rounding;
- `ENTRY_MAX` = 130,000 unchanged, always;
- the pinned constants in `frontend/src/test/bundle-budget.test.ts` (lines 34, 68, 71 and the KiB assertions at 83–85, 99–100) — the test asserts *equality with the script*, so both move in one commit;
- the §7 table and the history paragraph in `docs/ui-reference/DESIGN_SPEC.md`;
- the final numbers into this ADR (§6) and into the append-only `STATUS.md` ledger row.

No other file may state a ceiling. `grep -rn "404000\|1548288\|10 496" frontend/ docs/` is the completeness check.

### D5 — `AGENTS.md` is intentionally **not** edited

`AGENTS.md` quotes "Total JS <= 307,200 B (300 kB, raised from 285 kB in Wave 7)". That line is stale by three waves (ADR-0018 raised to 404,000 B and v0.6.0 raises it again), but the owner's intake says *"Do not touch `AGENTS.md`"*, and the file is the agent operating guide, not a budget instrument. Resolution: the authoritative ceiling is the script, mirrored by the test and DESIGN_SPEC §7; `AGENTS.md` keeps its historical sentence this wave, and the divergence is recorded here so the next wave that touches `AGENTS.md` fixes it with a citation to this ADR. Recorded in the PR's `corrections` section.

## 4. Budget discipline for the lanes

1. **Measure before optimising.** Each frontend lane records its own delta (`node frontend/scripts/check-bundle-budget.mjs` before and after) in its commit message.
2. **Never** `pnpm test` after `pnpm build` — `dist/` must stay production output for `bundle:check` (intake §0 lane discipline).
3. **Mid-chunk stop line, in this exact order, if the total overruns its allocation:**
   1. prose in the wave's own lazy bundles — long helper sentences, empty-state paragraphs, the composer's guidance text (moves to a shorter string; no new translations);
   2. the campaign history progress bar's animated variant (static bar stays);
   3. the digital-codes sheet's live free/claimed counter becomes a value refreshed on open/save instead of on every keystroke;
   4. `v060` copy consolidation — drop duplicated keys between the storefront and merchant copy of the same concept.
   4. **Never cut:** Entry bytes, the colorblind palette, any `aria-*` attribute, any error-code copy, any 44 px touch target.
4. Reserve is not spendable inside a lane: only the orchestrator may hand out the unallocated ≥4,000 B, and only with a measured justification.

## 5. Consequences

- **Positive.** Entry does not move at all, so the "the app shell never grows" property survives a five-feature wave. Two features arrive as genuinely new lazy routes, which is the pattern the last four waves established. CSS almost certainly needs no raise, because the palette is a 348 B override rather than a new styling system.
- **Negative.** Total JS grows by ~12 % in one wave (≈ +48 kB gzip). The next wave starts with ~2 kB headroom again, so the ADR-0009 reclaim discipline applies immediately: the first candidate is the 7,607 B shared copy chunk already flagged by ADR-0018, now larger because `v060` adds a tenth copy module.
- **Risk.** Only one raise is pre-approved. If a lane overshoots badly enough that measured + 2 KB exceeds what the owner would accept, the response is §4.3's stop line, not a second ADR.
- **Rollback.** Reverting the wave reverts the constants with it; there is no partial state, because the script, the test and DESIGN_SPEC §7 are one commit.

## 6. Final measured numbers

Filled by `default` at W4, before the PR is opened. Until then this section reads **pending** and the ceiling is 404,000 B.

| Metric | Value |
|---|---|
| Entry JS | pending (must remain 129,633 B) |
| Total JS | pending |
| CSS | pending (projected 10,258 B) |
| `TOTAL_JS_MAX` set to | pending |
| `CSS_MAX` set to | pending |
| `sha256sum` of `contracts/openapi.json` (two runs) | pending |
