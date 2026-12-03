# Request — Wave 1: UI/UX polish (frontend only)

**Source:** owner message (Telegram), 2026-12-03.
**Base:** `main` @ `1df1b0a` (PR #25 merged). **Branch:** `fix/ui-ux-polish-wave-1`.
**Scope lock:** `frontend/` only. No DB schema/migration change, no OpenAPI contract change,
no backend edit, no deployment, no merge.

## Hard rules

- Design System v2 tokens only (`text-*`, `bg-*`, `border-*`, `rounded-card|rounded-control`,
  spacing scale). No new hex/`rgb()` values, no new dependency.
- Both themes (light/dark) and both languages (fa RTL / en LTR). Logical utilities only
  (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`, `text-start`); `src/test/rtl-audit.test.ts`
  must stay green (it forbids `ml-/mr-/pl-/pr-/left-/right-/text-left/text-right/border-l/-r/rounded-l/-r`).
- `dangerouslySetInnerHTML` / `innerHTML =` stays at 0 occurrences.
- Every user-visible string goes through i18n (`fa.json` + `en.json`, 100 % key parity —
  `src/test/i18n-parity.test.ts`), and must pass `src/test/ux-copy-audit.test.ts`.
- **No new `localStorage` key except `telegram-crm:lang`** (see item 1) and **nothing may be
  written to `localStorage` on mount without user interaction** — `frontend/e2e/full-stack.mjs`
  asserts `window.localStorage.length === 0` at three points.

## Items

### 1. Language choice persists (mirror of theme L-4)
`frontend/src/shared/lib/i18n.ts` already has `LANGUAGE_KEY = 'telegram-crm:lang'` and an
`explicit` option. Today an explicit choice is written to **`sessionStorage`**, so it dies with
the WebView.
- An explicit user choice (`setAppLanguage(lang)` — the `ToolbarControls` toggle) must be written
  to **`localStorage`** and read back on the next launch (mount).
- **Nothing** may be written on mount, and nothing at all when `explicit: false`
  (`AuthProvider` / `StorefrontLayout` set the shop's `defaultLanguage` — those stay memory-only).
- Every storage access stays `try/catch`-guarded (restricted WebView).
- Single key `telegram-crm:lang`, values exactly `'fa'` / `'en'`.
- Migration note: read legacy `sessionStorage['telegram-crm:lang']` as a fallback on mount
  (do not migrate/write it there).

### 2. Dashboard (`features/merchant/MerchantDashboardPage.tsx`)
- Remove the duplicated shop name under the `merchant.dashboard.title` heading (the gate e2e
  locator `getByText('نمای کلی فروشگاه')` must keep working).
- KPI cards (4): compact height/padding, label and figure left(=start)-aligned in one column,
  icon pinned top-end; figure sits directly under the label (not vertically floating);
  visible affordance that the tile is clickable: direction-aware chevron
  (`ChevronLeft` in RTL / `ChevronRight` in LTR, the page already computes `ChevronIcon`),
  `cursor-pointer`, distinct `hover:` and `active:` states. Keep `min-h-24`-equivalent 44 px+
  target (the unit test pins `.min-h-24`; update the test only if the compacted literal changes,
  keep a ≥96 px / ≥44 px floor assertion).
- `مشاهده همه سفارشها` / `مشاهده ویترین`: real button affordance (outline/ghost + accent,
  direction-aware chevron, `active:` feedback) — never look like static text.
- Shop-link card: the two buttons (`کپی لینک فروشگاه`, `اشتراک در تلگرام`) in a symmetric
  two-column grid (`grid grid-cols-2 gap-2`, full-width children), inside the card padding;
  `مشاهده ویترین` aligned below them, full width or consistently start-aligned (no ragged row).

### 3. Recent-orders rows — BiDi and currency
- Buyer name (may be Latin) and the Persian date are separate elements; each wrapped in
  `<bdi>` (or `dir="ltr"` + `[unicode-bidi:isolate]`) so the day number never jumps and the
  line does not reorder. Apply to both the urgent rows and the recent-orders rows.
- **Currency unit (`ریال` vs `تومان`)** — investigate, do not patch the DB:
  if it is a frontend formatting bug, fix it; otherwise leave the code and record the exact
  cause in the PR body. Findings so far (verify, then quote in the report):
  `formatMoney(amount, currency, lang)` renders `order.currency`; `Orders.Currency` is a
  **snapshot taken at order creation** (`backend/src/TelegramCrm.Domain/Entities/Order.cs`,
  ADR-0002 §3.1) and the currency-change flow deliberately preserves historical snapshots
  (`V021CurrencyTests.CurrencyChange_PreservesHistoricalOrderCurrency`). So historical orders
  placed while the shop was on IRR keep rendering ریال — expected, backend data, no DB touch.

### 4. `config:product images` panel (`MerchantProductsPage.tsx`)
- The native `<input type="file">` becomes `sr-only` (keep `id`, `accept`, `onChange`; keep it
  focusable and label-linked) and is replaced by a prominent dashed-border upload zone
  (upload icon + «انتخاب تصویر از دستگاه» / "Choose image" via i18n) that shows the picked
  file name (`picked.name`) and clears the chosen-file readout with the state.
- Disabled `آپلود تصویر` button in dark theme: text/icon contrast must be readable
  (use the token layer's disabled treatment, e.g. `disabled:opacity-*` off `text-foreground`-
  derived tokens with an explicit readable disabled colour — no new hex).

### 5. Storefront image sizing + lightbox
- `ProductCardV2` media tile: `aspect-[4/3]` (smaller than today's `aspect-[4/5]`),
  `object-contain` on a neutral `bg-muted` background so logos are not cropped.
  Update `src/test/product-card-v2.test.tsx` where it pins the tile ratio.
- `StorefrontProductDetailPage` gallery: cap the image height on mobile (~240–280 px, e.g.
  `h-[260px]`/`max-h-[70vw]` + `aspect-*`), `object-contain`; title, price and the start of
  the description must be visible on a 390×844 viewport.
- Scroll: vertical page scroll must never be blocked while the finger is on the image —
  `touch-action: pan-y` on the image/track (Tailwind `touch-pan-y`), no `preventDefault()` on
  vertical gestures, no overlay eating the pan. If horizontal slide switching is kept, drive it
  from pointer/touch deltas in JS (threshold ≥ 40 px, horizontal dominance) instead of
  `touch-action: pan-x`/`touch-none`.
- Lightbox: tapping a product image opens the full-screen viewer (`LightboxImage`, already
  built: close button, counter, keyboard arrows, optional thumbnails) and it must allow moving
  between the product's images (arrows + optional thumbnails/swipe). Extend, don't fork.
- Do **not** touch SKU/stock visibility rules (wave 2).

### 6. Storefront → merchant panel return (owner/admin only)
- When a signed-in merchant (`useAuth().session.tenants` contains this `shopSlug` with role
  `MerchantOwner` or `MerchantStaff`) browses that shop's storefront, show a compact, clearly
  clickable «بازگشت به پنل فروشگاه» / "Back to shop panel" bar/button linking to `/merchant`.
- A regular customer (no session / no matching tenant) must never see it. Role gate is the
  security-relevant part: a test must assert the customer case renders nothing.

### 7. Shop picker (`features/auth/AuthPage.tsx`) + new-shop form (`features/auth/OnboardingPage.tsx`)
- Shop picker: the parent card body must not let the shop rows or the `ساخت فروشگاه جدید`
  button touch the card's start/end edges (fix horizontal padding on the list/container).
- Slug line: keep the slug text `dir="ltr"` for its own characters but align it under the shop
  name **at the card's start** (`text-start` on the outer block + `<bdi dir="ltr">` inside),
  not centred.
- `بازگشت به داشبورد` (`auth.backToDashboard`): give it a button affordance (return icon,
  direction-aware, visible border/surface), not a bare text link.
- New-shop form: delete the raw link preview (`shopLinkPreview` block) **and** the explanatory
  sentence above it (`onboarding.slugPreviewHint`); remove the now-unused keys from both
  locales and the dead `buildOpenInTelegramUrl` import/`slugPreview` binding if unused.

## Verification (Gate 4)
`pnpm --dir frontend typecheck`, `lint`, `tokens:check`, `test`, `build`, `bundle:check`, plus
new/updated unit tests for: language persistence (explicit write / silent mount), lightbox
opening from the PDP, and the owner-only return bar. `e2e` runs in CI (`docker compose`).
