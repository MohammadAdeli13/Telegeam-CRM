# LANE AUDIT-FRESH — 375 px visual audit of the v0.4.0 merchant/storefront surfaces

- **Lane:** AUDIT-FRESH (qasec). **Date:** 2026-12-14 20:56 UTC.
- **Repo/branch:** `~/workspace/telegram-crm`, `fix/v0.4.0-qa-sweep` @ `c06ce41`.
- **Artifact audited:** the built bundle in `frontend/dist` (rebuilt 20:38:10 UTC by a concurrent lane; gzip -9 as measured by the working-tree `check-bundle-budget.mjs`: entry 183,580 B, total JS 541,224 B, CSS 10,849 B). Every screenshot below postdates that rebuild.
- **App code:** not modified (audit lane is observation-only). Only `frontend/scripts/audit-fixtures/*.json` were touched, plus one `expiresAt` normalisation described under *Fixture hygiene*.

## Method (what was actually executed)

1. Served the shipped artifact, not the dev server:
   `pnpm --dir frontend preview --port 4173 --strictPort --host 127.0.0.1` → `curl` HTTP 200. Port 8080 was left alone (Hermes owns it).
2. Drove real Chromium (Playwright) at **375 × 812, deviceScaleFactor 2, `isMobile: true`, `hasTouch: true`**, `fa` → `dir=rtl`, `en` → `dir=ltr`.
3. Telegram was stubbed honestly: `telegram-web-app.js` served as an empty 200 and `window.Telegram.WebApp` seeded with mock `initData` (`user.id=1`, `hash=mock`). The theme is applied through the app's own storage hook (`theme_mode`), so `ThemeProvider` runs unmodified.
4. API is **fixture-backed**: `frontend/scripts/audit-fixtures/*.json` are matched on method + exact path + query-subset. **Any unmatched `/api/**` request returns HTTP 501**, which fails the run — there is no silent fallback, and no `page.route()` faking inside an acceptance path other than this stub layer.
5. Runner: `~/.hermes/profiles/qasec/cache/scratch/audit.mjs` (self-written, ~1.4 kLOC, zero `src/` imports). Each run records DOM-measured values alongside the screenshot; results land in `audit-results.json`.
6. Execution budget respected: **run 1** baseline → 12 FAIL; **run 2** after harness fixes → 12 FAIL; **run 3** final → **52/52 PASS**. Extra runs were single-scenario confirmations, not full sweeps.

## Matrix — 20 surfaces × combinations

All 52 combinations PASS. Screenshot path pattern: `docs/evidence/v040-audit/<page>/<comb>-375.png`.

| Page | Combinations | Result | Key programmatic assertion |
|---|---|---|---|
| orders quick-table | fa/en × light/dark | PASS | status select 138 px (fa) / 125 px (en) vs widest option 88 / 81 px → renders «در انتظار تأیید» / «Confirmed», not «د»; sticky cell `rgb(255,255,255)` α = 1, `z-index: 10`; thead `position: sticky`, header `z-index: 30` |
| orders list | fa-light, fa-dark | PASS | 3 cards, first card 343 px at x = 16…359; root scroll 375/375 |
| seller order detail | fa-light, fa-dark | PASS | detail region 317 px at x = 29…346, money summary present («۹۰۰,۰۰۰ ریال») |
| print invoice | fa/en × light/dark | PASS | 1 print iframe; sheet 308.8 px at x = 15.1…323.9 inside frame `innerWidth 339`; frame `scrollWidth == clientWidth == 339` |
| print label | fa-light, fa-dark | PASS | same sheet containment (308.8 px inside 339 px frame) |
| channel drafts list | fa-light, fa-dark, en-light, en-dark | PASS | 3 timers, «باقی‌مانده: ۶۱ ساعت و ۱۲ دقیقه» / «Time left: 61 h 12 min»; no bare-clock «نگه‌داری تا ۴۷:۵۸:۴۳»; `body.innerText` has no `undefined` |
| draft review modal | fa-light, fa-dark | PASS | 3 timer leaves, modal in viewport, no `undefined`, categories select populated |
| prepared-post modal | fa-light, fa-dark | PASS | caption 99 chars, no `undefined`, «مشاهده و خرید محصول» present 12 px below the caption, dialog 0…375 with `scrollWidth == clientWidth` |
| broadcast composer | fa-light, fa-dark | PASS | counter «۰ از ۲,۰۰۰» → «۱۵ از ۲,۰۰۰» after clicking «نام مشتری»; textarea value and preview both `{customer_name}` |
| broadcast history | fa-light, fa-dark | PASS | 2 rows, 2 «از N» delivery figures, Persian percent/time, no empty state |
| cart (confirm open) | fa-light, fa-dark | PASS | dialog 0…375, title «سبد خرید پاک شود؟», buttons `[انصراف][پاک کن]` |
| PDP out-of-stock | fa-light, fa-dark, en-light, en-dark, fa-contrast | PASS | exactly **1** «ناموجود», gallery «۱ از ۴», «+۱», CTA «خبرم کن موجود شد», heart `aria-pressed=true` with colour == danger token |
| wishlist | fa-light, fa-dark | PASS | 3 tiles, 3 pressed hearts, storefront badge «۳» at top 753.2 vs link top 747.2 |
| customers (hashtag chips) | fa-light, fa-dark | PASS | 3 rows, chips «#VIP #عمده» with no stray `#` and no `undefined` |
| settings + channel block | fa-light, fa-dark, fa-contrast | PASS | badge «۳» (Persian digit, `ascii=false`), channel section present, legacy «این صفحه فقط وضعیتی را نشان می‌دهد» phrase gone |
| coupon form (calendar closed) | fa/en × light/dark | PASS | inputs 343 px, 48 px end padding reserved, icon 329…345 inside the field; sheet 0…375 |
| coupon form (calendar open) | fa-light, fa-dark | PASS | trigger `aria-expanded=true`, panel id `coupon-starts-at-calendar`, panel 343 × 331 at x = 16…359, title «آذر ۱۴۰۵», 33 day cells |
| bottom nav (merchant) | fa-light, fa-dark | PASS | badge «۱۲» top 756.5 vs nav inner top 747 → ≥ +2 px, no overlap with the active underline |
| bottom nav (storefront) | fa-light, fa-dark | PASS | badge «۳» fully inside its tab (`bg-primary` pill, `absolute -end-2 top-0`) |
| dashboard card | fa-light, fa-dark | PASS | 4 cards; receipt chip «فیش در انتظار بررسی» bg `rgb(254,243,199)` light / `rgba(251,191,36,0.15)` dark, inside 375 |

Theme assertion: `document.documentElement.dataset.theme` equalled the requested mode in **all 52 runs** (`light`, `dark`, and `contrast` for theme-picker ×2, settings, PDP).

## FAIL list

**None — 52/52 PASS, 0 defects to dispatch.** No CSS/TSX owner is named here because nothing failed.

Every failure seen in the first two sweeps was **either a harness bug or an emulation flake, not an app defect** — each was fixed in the runner, never in the app. Recorded here so the next reader does not re-litigate them:

- **nav badge «۳»** — the detector required ASCII digits or U+06F0 only, so U+06F3 «۳» never matched; the app's pill was correct all along (`.../nav` markup unchanged).
- **prepared-post** — «مشاهده و خرید محصول» was searched *inside* `[data-testid="channel-caption"]`; the app renders it as a separate inline-button line 12 px below the caption, which is the contract.
- **broadcast composer counter** — the check compared the raw preview string, which carries Unicode isolate marks (`⁨{customer_name}⁩`); the counter itself went «۰ از ۲,۰۰۰» → «۱۵ از ۲,۰۰۰» exactly as specified.
- **dashboard receipt chip** — the label «فیش در انتظار بررسی» sits in a wrapper that also holds an icon, so a `children.length === 1` host lookup returned `null`; the chip renders fine (`rgb(254,243,199)` light / `rgba(251,191,36,0.15)` dark).
- **EN duration label** — EN drafts render «Time left: 61 h 12 min» while the assertion only knew the Persian shape.
- **print / orders / PDP selectors** — the first sweep used a comma selector for the draft anchor and a `data-testid` that does not exist in this build; the release DOM exposes `[data-testid="channel-caption"]` and the «شماره» sticky cell instead.

One earlier failure was a **Playwright/mobile-emulation flake, and it is NOT a channel-drafts defect**: `channel-drafts en-dark` once loaded with `window.innerWidth = 1074`, `draftCards 0` and a 1074 px `scrollWidth`. It then passed **2/2 in isolation** on the same fixture and passed in the final sweep; the runner now reloads once when the viewport contract is violated instead of recording a phantom overflow. There is no CSS/TSX line to name for it — the card list simply never mounted because the document was laid out at desktop width.

## Observations (non-blocking, recorded for the owner, nothing dispatched)

1. **Coupon calendar opens below the fold.** `frontend/src/features/merchant/jalali-calendar.tsx:91` renders the grid **in flow** (`mt-1.5 rounded-control …`), so on the coupon sheet it occupies y = 519…850 while the viewport ends at 812 and the scroll container spans 240…743. The last week is reachable only after one extra scroll inside the sheet. Deliberate layout, not a break — worth a UX decision, not a fix.
2. **Contrast mode weakens the heart-token assertion.** In `fa-contrast` the icon colour and the `--destructive` probe both resolve to `rgb(255,122,69)`, so the check proves "the icon uses the danger token", not "it is red". Light (rgb(185,28,28)) and dark (rgb(248,113,113)) are strong.
3. **Bundle verdict is not mine and is currently red.** The working-tree `frontend/scripts/check-bundle-budget.mjs` (modified, uncommitted, another lane's WIP) reports the current dist as entry 183,580 B gzip vs a 130,000 B ceiling and total JS 541,224 B vs 449,000 B → FAIL. `frontend/dist` was rebuilt at 20:38:10 UTC while this audit ran. The green matrix above is a **visual/behavioural** verdict only; it is not a bundle-budget verdict.
4. **Orders table scrolls inside its card by design.** Table 768 px inside a 341 px scroller while the page root stays 375/375 — intended horizontal scroll for the quick table, verified not to leak to the document.
5. **Fixture hygiene.** Two draft fixtures originally carried `expiresAt: 2099-01-01`, which made the (correct, contract-conformant) hours+minutes timer read «۶۳۱,۵۶۳ ساعت و ۳۷ دقیقه». They now carry a 3-day horizon so the evidence shows the realistic «۶۱ ساعت و ۱۲ دقیقه». The application was not changed.

## Explicit gaps — what this audit does NOT prove

- The API is **fixture-stubbed**: no live PostgreSQL, no real Telegram client, no persistence, no server-side pagination or totals.
- Assertions are **geometric/DOM-level**; there is no pixel-diff against a golden baseline, so subtle colour/typography regressions can slip through.
- `contrast` was exercised on 3 surfaces only (theme picker, settings, PDP); `en` on the pages the lane required (orders, print, coupon, drafts, PDP, theme picker) — not on settings, customers, dashboard, cart or campaigns.
- Print previews were measured inside the on-screen iframe (339 px); real `print` media emulation and paper sizes were not exercised.
- Chromium only — no WebKit/iOS Safari pass.
- Timer text is a snapshot; nothing asserts that it ticks or that it stops at expiry.
- Screenshots were spot-checked with vision on `orders-quick-table/fa-light`; the other 51 were verified programmatically, not visually.

## Repro

```
cd ~/workspace/telegram-crm
pnpm --dir frontend preview --port 4173 --strictPort --host 127.0.0.1 &
node ~/.hermes/profiles/qasec/cache/scratch/audit.mjs            # 52 runs, exit 0
node ~/.hermes/profiles/qasec/cache/scratch/audit.mjs --only <page> --modes fa-light
```

Final run output: `52 runs recorded`, all PASS, exit code 0. Preview server stopped after the run; PNGs left in place as the deliverable.
