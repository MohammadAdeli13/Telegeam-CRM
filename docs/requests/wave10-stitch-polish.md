# Wave 10 — Stitch-polish + 5 device fixes (request & contract)

Branch: `feat/wave10-stitch-polish-and-fixes` (cut from `main`), one PR to `main`, **no merge, no deploy**.
Owner request: 5 confirmed fixes from the Wave 9 real-device test + incremental visual upgrade from 4
approved Google Stitch blueprints, under a hard **Zero-Feature-Loss** rule.

## 0. Non-negotiable red lines (BLOCKING for qasec)

1. **Zero-Feature-Loss.** Stitch screens are *style/layout references only*. No existing button, switch, field,
   modal, wizard, header control, nav tab or API-wired action may be removed, hidden or degraded. Every file below
   carries its pre-edit feature inventory; the lane must paste the post-edit inventory in its report and qasec must
   diff them.
2. **No hardcoded colour.** Nothing from a Stitch HTML (`bg-blue-600`, `#hex`, `rgb()`, `text-white`) enters `src/`.
   Every colour comes from a semantic token so `telegram-theme-engine.ts` keeps all Telegram themes working
   (green/AMOLED, white/blue, hostile) at WCAG AA with distinct hues.
3. **Wave 9 achievements stay:** single-row `FilterToolbar` + `FilterSheet`, `CompareAtPrice` discount rendering,
   PDP gallery geometry, no `AGENTS.md` edit, **no DB migration** in this wave.
4. **Budget:** no new npm package. Target: stay ≤ `CSS_MAX 8,960 B`. Only if genuinely required, a minimal raise up
   to **9,472 B** is allowed, documented in `check-bundle-budget.mjs` + its pinned test + `DESIGN_SPEC.md §7`
   (never `AGENTS.md`). Entry `128,000` / total JS `307,200` must not move.

## 1. Frozen file ownership (no lane may edit another lane's files)

Phase 0 (orchestrator): `frontend/src/locales/fa.json`, `frontend/src/locales/en.json`, this doc, `STATUS.md`.

Backend lane: `backend/**` only (item A-5 server side).

Storefront lane:
```
frontend/src/shared/ui/filter-toolbar.tsx
frontend/src/features/storefront/StorefrontCatalogPage.tsx
frontend/src/features/storefront/ProductCardV2.tsx
frontend/src/features/storefront/StorefrontProductDetailPage.tsx
frontend/src/features/storefront/StorefrontCartPage.tsx
frontend/src/shared/lib/image-download.ts
frontend/src/shared/lib/telegram.ts            (only `downloadFileViaBridge` + its `downloadFile` type)
frontend/src/shared/ui/lightbox-image.tsx
frontend/scripts/ui-visual-audit.mjs
frontend/scripts/audit-fixtures/storefront-*.json
frontend/src/test/{filter-toolbar,product-card-v2,storefront-catalog,storefront-product-detail,storefront-cart,v020b-checkout,cart-checkout-steps,image-download,storefront-stock-count,lightbox-image}*.{ts,tsx}
```

Merchant lane:
```
frontend/src/features/merchant/MerchantDashboardPage.tsx
frontend/src/features/merchant/ReceiptReviewPanel.tsx
frontend/src/features/merchant/MerchantSettingsPage.tsx
frontend/src/features/merchant/MerchantLayout.tsx
frontend/scripts/audit-fixtures/merchant-*.json
frontend/src/test/{merchant-dashboard,merchant-settings-sections,merchant-settings-stock-count,merchant-panel,merchant-settings-storefront-invalidation,merchant-orders-detail}*.{ts,tsx}
```
Neither lane edits `tokens.css`, `index.css`, `check-design-tokens.mjs`, `check-bundle-budget.mjs`, `AGENTS.md`,
`docs/**` or the other lane's fixtures.

## 2. Frozen i18n keys (added in Phase 0; lanes only *consume* them)

`storefront.limitedStock`, `storefront.onlyNLeft`, `storefront.checkout.payableAmount`,
`storefront.checkout.copyAmount`, `storefront.checkout.amountCopied`, `storefront.checkout.receiptDropTitle`,
`storefront.checkout.receiptDropHint`, `storefront.checkout.receiptReplace`, `orders.copyAmount`,
`orders.amountCopied`, `orders.receiptSummaryTitle`, `merchant.settings.shippingSummary`,
`merchant.dashboard.urgentCount`. Adding a *new* key is allowed only via the orchestrator: report the need, do not
edit `locales/*.json` yourself.

## 3. Part A — the five fixes

### A-1 Dashboard row alignment (`MerchantDashboardPage`)
Both the «نیازمند اقدام فوری» rows and the «آخرین سفارش‌ها» rows use **one identical grid**:
`start` column (physical right in RTL): line 1 = `#orderNumber` + status/payment badge, line 2 = customer name ·
date (`<bdi>`); `end` column (physical left): amount on top and — only in the urgent block — the compact
`بررسی فیش` button directly under the amount, same alignment. No `flex-wrap` reflow differences between the two.
Feature inventory: 4 KPI cards (products/orders/pending/customers, each a link), urgent receipt group + urgent new
order group, in-place receipt-review modal open action, recent-orders list, shop-link card (copy + Telegram share +
preview storefront), load-error state, empty states.

### A-2 Compact full-width «معرفی و ارتباط با فروشگاه» above the storefront search field
`StorefrontCatalogPage`: directly above the search field (`نام محصول را بنویسید...`) and below the owner-only
`بازگشت به پنل فروشگاه` bar, a slim (`h-9`-class) button exactly as wide as the search field, subtle icon, label
`storefront.aboutTitle`, direction-aware chevron (`rtl:rotate-180`), navigates to `/s/:slug/about`. No big
name/bio card.
Feature inventory: owner return bar (owner only), sr-only h1, search form + clear, FilterToolbar (sort + filter
button + result count), FilterSheet (category/availability/discount/price), product grid + quick add, pagination,
empty/error states.

### A-3 Sort popover must not leave the viewport (RTL)
`SortMenu` (`filter-toolbar.tsx`): anchor the popover with logical `start-0` (RTL: flush to the button's right edge,
opening inward) plus `max-w-[calc(100vw-2rem)]`; never off-viewport in RTL or LTR.
`ui-visual-audit.mjs`: add a real geometric check (`checkSortMenuContainment`) that measures the open
`[role="menu"]` rect and fails the mode unless `left >= 0 && right <= viewport.width` (and `top >= 0`,
`bottom <= viewport.height`). It must be a recorded failing gate, not a log line, and must pass when the route has
no open menu.

### A-4 Lock PDP gallery geometry
`StorefrontProductDetailPage`: primary frame
`relative aspect-square w-full max-w-[260px] max-h-[260px] overflow-hidden` on a clean surface, inner `<img>`
`absolute inset-0 h-full w-full object-contain`; each of the 3 side squares
`relative aspect-square overflow-hidden` with `absolute inset-0 h-full w-full object-cover` inner img. A 9:20 tall
image must not grow the gallery past ~255–260 px; full view stays in the lightbox.
`ui-visual-audit.mjs`: PDP fixture must include at least one deliberately tall image (`400x1200`) and the
`gallery-geometry` check must hold (square main frame, side column height == main height, main ≥ 2× side).
Feature inventory: back-to-catalog link, share product, download image (primary + per-image), lightbox open from
primary and from all-images popup, all-images popup, stock badge, in-cart stepper, add-to-cart, description,
price + discount, not-found state.

### A-5 Real image download (full stack, no migration)
Backend: on the product/branding image serving path support `?download=1` **without** breaking normal inline
caching. When `download=1`: `Content-Disposition: attachment; filename="<safe-ascii-name>"` (no header injection —
strip CR/LF/quotes/non-ASCII), `X-Content-Type-Options: nosniff`, real image `Content-Type`. Full path-traversal
guard (resolved path must stay under the storage root; only known image extensions). Inline requests keep today's
behaviour. Tests: integration for the attachment header and for the inline case, plus a traversal/`..` rejection case.
Frontend (`image-download.ts`): build the absolute `https://…?download=1` URL (merge, don't clobber an existing
query), call `Telegram.WebApp.downloadFile({ url, file_name })` (Bot API ≥ 8.0) with that URL, keep the
`<a download>` / `openLink` fallbacks http(s)-only, and update the unit tests for the query parameter + payload shape.
Never drop the scheme allow-list.

## 4. Part B — incremental Stitch styling (no feature loss)

Reference files: `/tmp/stitch-wave10/{screen1-storefront,screen2-checkout,screen3-dashboard,screen4-settings}.html`
and `.png`; Stitch project `TelegramCRM — Wave 10` (`5502412228206897243`).

- **B-1 storefront (Screen 1):** drop the green «موجود» badge on normal products; show a subtle image-corner badge
  only for out-of-stock / low stock (`<= 5`: `storefront.onlyNLeft` when `showStockCount`, else
  `storefront.limitedStock`). Card action becomes a full-width add-to-cart button that morphs into a full-width
  stepper: qty 1 = `+ 1 🗑`-shaped control where the `−` is a trash (remove) control, qty ≥ 2 = `+ 2 −` with **no**
  trash. Sold-out card shows a same-height disabled `ناموجود` button so rows stay aligned. Keep our real header and
  3-tab nav; do **not** port Stitch's fictional «پروفایل» tab.
- **B-2 checkout card-to-card (Screen 2):** card number becomes a graphical bank card (`--primary`/
  `--primary-foreground`, AA in every theme), number in 4×4 groups `dir="ltr"` + `tabular-nums`, bank/holder, and a
  full-width one-tap `copyCardNumber`; add a transparent «مبلغ قابل واریز» row with `copyAmount`, a warm
  deadline banner (`warning-soft` + `tabular-nums`), and a dashed Dropzone for picking/previewing the receipt.
  Keep: cart items, instant-delivery (no-address) flow with dynamic step numbering, `requestContact` («شماره من»),
  payment-method selector, order note, free-shipping threshold, validation/errors.
- **B-3 dashboard + receipt modal (Screen 3):** the same 4 KPI cards get the icon inside a soft `squircle` frame and
  a direction-aware arrow; status pills unified as `• وضعیت`; shop-link card shows `کپی لینک` + Telegram share
  side-by-side above the full-width «مشاهده ویترین»; a count badge on the bottom-nav «سفارش‌ها» tab while a receipt
  or order awaits action. Receipt modal gets an inner summary card (order number `dir="ltr"`, exact amount + one-tap
  copy, 4×4 LTR destination card) **plus** the full anti-fraud warning, receipt preview/zoom, two balanced equal-width
  approve / `رد فیش` buttons and the rejection-reason flow.
- **B-4 settings (Screen 4):** a rounded icon frame at the start of every accordion header and a live status pill at
  the end (correct fa order with `<bdi>`, e.g. «۳ روش فعال و ۲ پشتیبان», never clipped at 390 px). Shipping-method
  inner cards: enable switch, delivery-time subtitle, clean cost field, one `+ افزودن روش ارسال` button (no
  duplicate). Keep every section, the currency wizard, `showStockCount`/`instantDelivery`/auto-approve switches and
  the existing save buttons.

## 5. Gates
1. `bash scripts/verify-local.sh frontend` (typecheck → lint → tokens:check → test → build → bundle:check).
2. Backend: `bash ~/.hermes/scripts/run-pg-test.sh bash scripts/verify-local.sh backend` when integration tests are touched.
3. `ui:audit` matrix via `bash ~/.hermes/scripts/run-audit-batch.sh <manifest>`: ≥2 Telegram palettes
   (`green-amoled`, `white-blue`) × fa/en × light/dark for storefront (sort menu **open**), PDP (tall image),
   cart/checkout card-to-card, dashboard (with and without receipt modal), settings (closed + shipping section open).
4. Independent `qasec` review of `/tmp/review.diff` + `/tmp/review-gates.txt` focused on Zero-Feature-Loss and the
   `?download=1` security, verdict must be APPROVE with 0 BLOCKING / 0 MEDIUM.
5. `STATUS.md` entry, single `devops` delivery (commit + push + PR, no merge, no deploy).
