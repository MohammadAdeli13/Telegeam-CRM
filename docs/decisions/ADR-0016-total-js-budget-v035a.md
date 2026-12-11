# ADR-0016 — v0.3.5-a bundle budget (total JS 372,000 → 378,000 B, entry untouched at 130,000 B)

- **Status:** Accepted (owner pre-authorised this path in the v0.3.5-a request and the implementation plan)
- **Date (UTC):** 2026-12-11
- **Wave:** v0.3.5-a — public web catalog + v0.3.0-c live-test fixes
- **Supersedes (total-JS cap only):** ADR-0014 total-JS ceiling `372,000 B`. The entry ceiling (`130,000 B`) and the CSS ceiling (`10,496 B`) are **not** superseded and do not move.
- **Design input:** `docs/requests/v0.3.5-a-public-catalog-and-c-fixes.md`; allocation plan `docs/requests/v0.3.5-a-plan.md` §6
- **Related:** ADR-0015 (this wave's feature ADR), ADR-0014 (previous ceilings), ADR-0009 §2.10 (measured + reserve method)

## 1. Context — measured, not estimated

All figures are `gzip -9` bytes from `frontend/scripts/check-bundle-budget.mjs` on a production
`pnpm build` of this branch.

| Item | Measured at the branch point (post v0.3.0-c) | Measured on this wave's tree (before the copy fix) | Cap | Headroom at that cap |
| --- | --- | --- | --- | --- |
| Entry JS (`index.html` chunk) | 129,644 B | **130,268 B** | 130,000 B | **−268 B (over)** |
| Total JS (every emitted `.js`) | 363,814 B | **375,734 B** | 372,000 B | **−3,734 B (over)** |
| CSS | 9,792 B | 9,848 B | 10,496 B | 648 B |

The plan (§6) allocated 8,700 B of surfaces against 8,186 B of headroom and declared a stop line:
"if the real total exceeds 372,000 B, the only sanctioned response is a new `ADR-0016` raising
`TOTAL_JS_MAX` … the entry ceiling is never raised". The gate went red on both JS numbers, so the
wave is handled in two separate moves: the entry overshoot is fixed (it is a defect, §3), and the
total overshoot is budgeted here (§4).

### What the 3,734 B is (per-surface, measured or bounded)

| Contribution | Approx. cost (gzip -9) | Notes |
| --- | --- | --- |
| Iran province/city dataset | 3,354 B | `shared/data/iran-locations.json` (10,093 B raw), behind its own `import()` — a lazy chunk, but `TOTAL_JS_MAX` sums every emitted `.js`, so laziness does not exempt it |
| Searchable combobox + filter-picker surfaces | ~1,300 B | New shared primitives (search input, option list, keyboard handling) used by four pickers |
| Web-mode storefront UI (banner, Telegram deep link, catalog-only gates) | ~700 B | `storefront.webMode.*` surface + `StorefrontLayout` changes |
| Print-document flow (client side of the capability URL, download ladder, retry) | ~600 B | `OrderPrintDialog` download state machine; the renderer itself moved to the backend |
| Locale growth (`v035a.{fa,en}.json` = 57 leaves × 2 languages) | ~1,400 B | Already code-split out of the entry chunk, still part of total |

Those costs are shipped behaviour under contract, not slack: the public catalog is the wave's
headline feature, and the dataset is what makes the province/city pickers usable offline.

## 2. Decision

**Raise `TOTAL_JS_MAX` from 372,000 B to 378,000 B (+6,000 B, +1.61 %).** Nothing else moves.

| Item | Bytes |
| --- | --- |
| Previous `TOTAL_JS_MAX` (ADR-0014) | 372,000 |
| Measured total JS on the final tree of this wave | 375,867 |
| New `TOTAL_JS_MAX` | **378,000** |
| Headroom under the new cap | **2,133** (0.56 %) |

Method: ADR-0009 §2.10 — the cap is the measured tree rounded up to the next 1,000 B plus a
documented reserve, never a round kB. 375,867 → 376,000, plus a 2,000 B reserve for the wave's
review-pass fixes = 378,000 B. The reserve is small on purpose: the wave has already spent its
allocation, and a large cushion would only defer the trim decision to the next wave.

**The entry ceiling stays at 130,000 B and stays enforced.** It is not raised, not "temporarily"
widened, and `check-bundle-budget.mjs` keeps failing the build above it. After the copy fix in §3
the entry measures **129,839 B (161 B headroom)**. Entry carries no page code — every route is
`lazy()` — so an entry overshoot is always a defect (an eager import or eager copy), which is
exactly what §3 proved and fixed. Raising it would delete the only automated detector of that
class of regression.

CSS is untouched: 9,848 B against 10,496 B, 648 B headroom.

## 3. The entry regression was copy, and it was fixed rather than budgeted

The 268 B entry overshoot came from the eight `errors.print_document_*` /
`errors.print_download_not_found` sentences added to **both** eager base bundles
(`src/locales/{fa,en}.json`), plus the eight long `PROBLEM_CODE_KEYS` values that referenced them
in the eagerly-loaded `shared/api/client.ts`. Nothing else from the wave was in the entry chunk:
the strings appeared in `dist/index-*.js` for both languages, and no combobox or locations code did.

Fix, applied in this pass:

- the eight leaves moved from `src/locales/{fa,en}.json` into `src/locales/v035a.{fa,en}.json`
  under the **same** `errors.*` paths, so the merged key tree and every key path are unchanged;
- they are safe to lazy-load because their only renderer is the lazy `OrderPrintDialog` (print POST
  and download ladder both live there), which imports `@/shared/lib/i18n-v035a` for its side effect;
  any other surface that ever receives one of those codes falls back to `app.errorGeneric` rather
  than printing a raw key path;
- `b6-copy-parity.test.ts` now pins that those eight paths resolve from the v0.3.5-a bundle and from
  no base bundle (merged total stays 1,099 leaves: 967 base + 75 v0.3.0-c + 57 v0.3.5-a);
  `safe-error-copy.test.tsx` asserts the same split against the files on disk.

Measured effect: entry **130,268 → 129,839 B (−429 B)**, back under the 130,000 B cap with 161 B of
headroom; total JS nudged **375,734 → 375,867 B (+133 B)**, because the same bytes now sit in an
already-emitted lazy chunk whose compression is slightly worse than the entry chunk's — which is why
the total cap, not the entry cap, is the one this ADR raises.

## 4. Recording the ceiling (three files, one change)

The number must land simultaneously in:

1. `frontend/scripts/check-bundle-budget.mjs` — `TOTAL_JS_MAX = 378000`, header comment pointing at
   this ADR; `ENTRY_MAX` still `130000`, `CSS_MAX` still `10496`;
2. `frontend/src/test/bundle-budget.test.ts` — the pinned `TOTAL_JS_MAX` assertion;
3. `docs/ui-reference/DESIGN_SPEC.md` §7 — the published hard-gate line.

A single-file edit is a red gate: the script, the test and the spec are three views of one number.

## 5. Rollback / re-raise trigger

If a future wave lands with total JS above **378,000 B**, the response is to **trim before raising
again**: cut or defer a surface, or reclaim bytes (dataset compression, dead-code pruning, copy
splitting) and re-measure. A second consecutive raise is not an option — two raises in a row means
the wave's allocation discipline has failed, and the ceiling would be tracking drift instead of
bounding it. The same rule applies to the entry cap at 130,000 B, permanently.

## 6. Alternatives considered

- **Move the Iran locations dataset out of JS into a fetch (static JSON under `public/`).** Rejected.
  It would trade ~3,354 B of budget for a runtime network dependency and a new failure mode: the
  province/city pickers would need their own loading, error and retry states, an offline fallback,
  and a cache-busting story — all for an 11 KB table that never changes. The dataset also has to be
  importable by tests and by the address form's validation path, which a `fetch()` cannot serve
  synchronously. Bytes that are static, tiny and content-stable belong in the bundle.
- **Raise the entry ceiling to 130,500 B instead.** Rejected: the overshoot was copy that belongs to
  one lazy surface; the split in §3 costs less than the raise would have and keeps the cap honest.
- **Shave an earlier wave's surface to fund this one.** Rejected: order filters, bulk print, coupons
  and the b7 share/stock surfaces are contracted, shipped behaviour — there is no shave candidate
  that does not remove a feature.
- **Raise CSS at the same time "for symmetry".** Rejected: CSS has 648 B of headroom and no
  pressure; a ceiling that moves without a measurement is how reserves get spent twice.
