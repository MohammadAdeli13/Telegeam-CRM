# LANE CONSOLIDATE-FE — one green tree, the v0.4.0 error codes wired, one build, one budget decision

- Date: 2026-12-14
- Branch: `fix/v0.4.0-qa-sweep` (no commit, no push — `devops` owns git)
- Inputs: `docs/requests/2026-12-14-lane-fe-{a,b,c,d}.md`, `docs/requests/2026-12-14-lane-copy.md`, `docs/decisions/ADR-0020-v040-qa-sweep.md`
- Output: this report + `docs/decisions/ADR-0021-total-js-ceiling.md`
- Scope discipline: frontend only. No backend, no `contracts/`, no new dependencies, no theme-API change, no test deleted without an equivalent assertion replacing it.

## 1. The copy lane's handovers, closed

### 1.1 The eight problem codes (ADR-0020 D3) — `frontend/src/shared/api/digital.ts`

Statuses are the backend's real mapping (`backend/src/TelegramCrm.Api/Infrastructure/ExceptionHandlingMiddleware.cs:134–208` + `NotFoundException` = 404), not assumptions. Persian strings are the shipped leaves in `frontend/src/locales/v060.fa.json`.

| # | Server code | HTTP | fa message (shipped) | Mapping | Rendered by |
|---|---|---|---|---|---|
| 1 | `digital_delivery_not_found` | 404 | این سفارش تحویل دیجیتال ندارد؛ چیزی برای ارسال مجدد نیست. | `digital.ts:200` → `merchant.digital.errorDeliveryNotFound` (`v060.fa.json:79`) | `merchant/digital/OrderDigitalCard.tsx:91` |
| 2 | `digital_delivery_not_retryable` | 409 | همهٔ اقلام این سفارش تحویل شده‌اند؛ کاری برای تکمیل تحویل نمانده است. | `digital.ts:199` → `errorNotRetryable` (`v060.fa.json:78`) | `OrderDigitalCard.tsx:91`, `DigitalDeliverySection.tsx:137` |
| 3 | `digital_resend_rate_limited` | 429 | سقف ارسال مجدد این سفارش پر شده است؛ کمی بعد دوباره تلاش کنید. | `digital.ts:201` (merchant) / `:210` (buyer) → `errorRateLimited` (`:80`, `:195`) | `OrderDigitalCard.tsx:91`, `storefront/DigitalDeliveryCard.tsx:73,93` |
| 4 | `robot_blocked` | 403 | ربات فروشگاه در تلگرام مشتری مسدود شده است؛ تا مشتری آن را باز نکند، ارسال انجام نمی‌شود. | `digital.ts:204` / `:216` → `errorRobotBlocked` (`:81`, `:201`) | both surfaces above |
| 5 | `telegram_unavailable` | 503 | تلگرام این ارسال را نپذیرفت؛ چند دقیقه بعد دوباره تلاش کنید. | `digital.ts:205` / `:217` → `errorTelegramUnavailable` (`:82`, `:202`) | both surfaces above |
| 6 | `product_in_stock` | 409 | این کالا موجود است؛ نیازی به اعلان نیست. همین حالا می‌توانید بخرید. | `wishlist.ts:157` (`backInStockFailure`) → `storefront.backInStock.productInStock` (`v060.fa.json:240`) | `StorefrontProductDetailPage.tsx:1018` |
| 7 | `product_not_available` | 422 | این کالا دیگر برای فروش عرضه نمی‌شود؛ اعلان موجودی هم ثبت نمی‌شود. | `wishlist.ts:159` → `storefront.backInStock.productNotAvailable` (`:241`) | `StorefrontProductDetailPage.tsx:1018` |
| 8 | `resend_rate_limited` (legacy) | 429 | buyer: درخواست ارسال مجدد زیاد بود؛ کمی بعد دوباره تلاش کنید. | `digital.ts:203` / `:209` → `errorRateLimited` (`:195`) | same as #3 |

Both tables stay in one place (`digitalProblemKey`, `digital.ts:229`); `digital_config_invalid`, `digital_codes_invalid`, `digital_code_claimed` stay from FE-C's lane (`digital.ts:196–198`). Unknown, uncoded and transport failures fall through to `*.digital.errorGeneric` (`:83`, `:203`); allow-listed shared codes (`product_not_found`, `file_too_large`, …) still resolve through `PROBLEM_CODE_KEYS` → `errors.*`, so no code has two translation homes (§11.2). The legacy key is kept in **both** tables so records written before the split keep their copy.

### 1.2 Back-in-stock result union — `frontend/src/features/storefront/wishlist.ts`

`BackInStockFailure = 'failed' | 'alreadyBack' | 'productInStock' | 'productNotAvailable'`, resolved by `backInStockFailure(error)`:

| Input | Result | Why |
|---|---|---|
| code `product_in_stock` (409) | `productInStock` | code wins: a 409 alone is ambiguous |
| code `product_not_available` (422) | `productNotAvailable` | same |
| 409 **without** a code | `alreadyBack` | legacy "it came back, refresh the page" answer |
| anything else | `failed` | generic save failure |

`requestFailed(status, code)` now carries the problem code and `readJson()` unwraps route results with `extractProblemCode`, so the mapping sees the server's code rather than a status guess.

### 1.3 Unreferenced leaves — decided, recorded, proven

| Leaf(s) | Decision | Proof |
|---|---|---|
| `merchantB.post.captionBlockTitle` | **deleted** from both bundles | zero references: `rg 'captionBlockTitle' frontend/src` matches only the two locale files — the caption block is labelled by the eager `channel.*` / `merchant.fields.*` headings instead, and no `merchantB.post.caption*` key is rendered |
| `merchantB.drafts.status.{ready,collecting,completed,discarded,expired}` (5) | **deleted** from both bundles | zero references; the drafts list and chips render `merchantB.drafts.filter.*`, which is kept because it *is* referenced |
| `merchantB.drafts.filter.*` | **kept** | referenced by the drafts inbox filter row |
| `merchantB.settings.shippingSummary` | **deleted**, call site repointed | it was a lazy duplicate of the eager `merchant.settings.shippingSummary` and, because the loader merges with `overwrite`, it **shadowed** the eager string for `MerchantSettingsPage.tsx:1854` — a real defect, fixed by pointing that call at `merchant.settings.shippingSummary` |

Both language files were edited in lockstep, so the fa/en key sets stay identical — the parity test fails otherwise.

### 1.4 The failures COPY's own run left behind

| File | Assertion | Old → new | Class |
|---|---|---|---|
| `src/test/v060-copy-parity.test.tsx` | `v070-storefront` fa probe `storefront.clearCartConfirm` | `خالی کردن سبد` → `پاک کن` | stale assertion: the shipped fa copy is the shorter imperative |
| `src/test/v060-copy-parity.test.tsx` | sibling-survival probe list (`channel.drafts.title`) | → `merchant.settings.shippingSummary` (fa) | stale assertion: the cited key moved out of `v060` during the sweep; the replacement probes the same deep-merge property with a key that is still lazy |
| `src/test/v060-copy-parity.test.tsx` | `v070-merchant-b` spec total | `53` → `52` after pruning | stale assertion, updated to the measured leaf count |

Nothing was weakened and nothing was deleted: the aggregate assertion (`89` leaves / `178` key instances) plus the per-bundle totals still pin every count, and the shadow/duplicate detection is unchanged.

## 2. Parity test — one pass, four bundles

`frontend/src/test/v060-copy-parity.test.tsx` is now the single owner of all four v0.4.0 lazy bundles; FE-C's `v070-merchant-a-copy-parity.test.tsx` was folded in and deleted so that **each bundle's total is asserted in exactly one place**.

| Bundle | Leaves (per language) | fa probes | en probes |
|---|---|---|---|
| `v070-theme` | 4 | ✓ | ✓ |
| `v070-storefront` | 16 | ✓ | ✓ |
| `v070-merchant-a` | 17 | ✓ | ✓ |
| `v070-merchant-b` | 52 | ✓ (Persian digits, ZWNJ: `۲ ساعت و ۱۵ دقیقه`, `ردشده`, `ذخیرهٔ تحویل خودکار`) | ✓ |
| **v070 total** | **89** | | |

Per bundle the pass asserts: identical fa/en leaf sets, no path already present in the eager stack or `v060` (no shadowing), no Latin characters in fa, deep-merge keeps eager siblings alive at runtime, per-bundle total, one aggregate total, and rendered probe strings. Key arithmetic on disk: eager `957` + `v030c 81` + `v035a 57` + `v040 217` + `v060 240` + `v070 89` = **`1,641`**.

## 3. New regression coverage for the wiring

| File | Tests | What it pins |
|---|---|---|
| `src/test/problem-code-mapping.test.ts` (new) | 15 | all five resend codes resolve to five *distinct* leaves in **both** scopes and actually render (a missing leaf renders as its key); the legacy `resend_rate_limited` equals the new one; unknown/uncoded/transport → generic; allow-listed codes stay in `errors.*`; an English `detail`/`429`/`retryAfterSeconds` never reaches visible text; `backInStockFailure`'s four branches and all four leaves in both languages |
| `src/test/storefront-product-detail.test.tsx` | +1 (28 → 29) | page-level: a 409 `product_in_stock` and a 422 `product_not_available` each render their own sentence through the real bell button, and the toggle never claims a subscription the server refused (`aria-pressed="false"`) |

## 4. Full gate — measured, on the merged tree

```
pnpm --dir frontend typecheck      ✓ 0 errors
pnpm --dir frontend lint           ✓ 0 errors (eslint .)
pnpm --dir frontend tokens:check   ✓ pass
pnpm --dir frontend test           ✓ Test Files 135 passed (135) · Tests 2209 passed (2209) · 102.62 s
pnpm --dir frontend build          ✓ built in 4.83 s
node frontend/scripts/check-bundle-budget.mjs  ✓ entry PASS · total PASS · CSS PASS
```

(The `test-baseline.log` capture that still shows 2 failures in `v060-copy-parity.test.tsx` is the **pre-fix baseline** taken at the start of this lane; it is kept as evidence, not as status.)

## 5. Bundle budget

Three lines, before → after, with the ceiling decision:

| Instrument | Baseline (5 lanes merged) | Final (this lane) | Ceiling | Headroom |
|---|---|---|---|---|
| Entry JS | 128,495 B | **128,497 B** | **130,000 B — unchanged** | 1,503 B |
| Total JS | 447,391 B (74 files) | **448,153 B** (74 files) | **449,000 B** (was 438,000) | **847 B** |
| CSS | 10,844 B | **10,849 B** | **13,000 B — unchanged** | 2,151 B |

Reclaimed, measured, in the order the brief asked:

1. **Dead / unreferenced leaves:** 14 strings (7 per language). A/B build (leaves restored → rebuilt → pruned → rebuilt, compared per artifact): `channel-copy` **8,147 → 7,653 B raw (−494 B)**; the gzip total moved `−3 B`, i.e. **≈ 0 B in the gate metric** — short bilingual strings share a dictionary with the rest of the chunk.
2. **Four `i18n-v070-*` loaders merged into one module:** measured **447,576 B / 73 files (−577 B, entry −27 B)** and **rejected**. It does not close the gap (still 9,576 B over 438,000 B), and it makes every surface that needs one bundle load all four (~2–3 kB gz per route on six routes). The measurement is recorded in ADR-0021 §D2 so nobody re-proposes it without the number.
3. **Duplicated helper between the Jalali grid and `shared/lib/jalali.ts`:** none — `features/coupons/jalali-grid.ts` holds grid layout only and imports the conversions. **Components shipping fa+en strings they never render:** not the codebase's shape; the real class is 52 value-duplicated lazy leaves (`39` in `v060`), whose reuse would couple unrelated surfaces and save single-digit bytes each — rejected.

Net consolidation delta on the gate metric: **+762 B** = `−494 B` pruning against `+1,256 B` of ADR-0020 wiring (the two code tables, `retryAfterSeconds`, the four-member resolver). The wiring is this lane's deliverable, so it is not a saving to hunt.

**Decision:** raise **only** `TOTAL_JS_MAX`, `438,000 → 449,000 B` — the minimum that keeps the owner's `≤ 1,000 B` headroom (measured 448,153 + 847). Recorded in `docs/decisions/ADR-0021-total-js-ceiling.md`; the constant carries a one-line pointer and the full measurement in `frontend/scripts/check-bundle-budget.mjs`; the pinned assertions in `frontend/src/test/bundle-budget.test.ts` (`:72`, `:107` + comments) and `docs/ui-reference/DESIGN_SPEC.md` §7 move in the same diff. Entry and CSS ceilings were not touched.

## 6. Still red / open

- **Nothing red.** The gate above is the merged tree with every lane's changes in it.
- **For `devops`:** this lane leaves a large uncommitted working tree (5 lanes + this one). No commit/push was made by design.
- **For the next frontend wave:** re-measure against **448,153 B**, not against the 449,000 B cap, and raise only through its own ADR.
- **Visual audit is NOT claimed by this lane.** `tokens:check` and `bundle:check` ran green (below), but the multi-mode `ui:audit` matrix on real content pages (`fa`/`en` × `light`/`dark`/`high-contrast` at 375 px) belongs to **G4** in `docs/requests/2026-12-14-v0.4.0-triage.md`, and its screenshots/approval are that lane's evidence, not this one's. Nothing here was seen in a browser; every claim in this report is a command output.
- **Known, accepted, not a defect:** `AGENTS.md` still quotes the older `128,000 / 307,200 / 8,704` ceilings on purpose; `check-bundle-budget.mjs` and `DESIGN_SPEC.md` §7 are the authority (ADR-0019 §D4).
