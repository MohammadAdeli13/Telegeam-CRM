# Wave 8 — Storefront gallery, header controls, modal ergonomics, custom-field names

Branch: `feat/wave8-storefront-gallery-header` (base: `487c2bf`, merge of PR #33)
Scope: 10 items. Backend touches **only** item 7 (no DB migration). Everything else is frontend.

## Measured baseline (production build, gzip -9, `487c2bf`)
- entry JS 112,925 B / 128,000 (15,075 free)
- total JS 291,165 B / 307,200 (16,035 free)
- CSS **8,521 B / 8,704 (183 B free)** — hard limit. Utility classes already emitted by Tailwind
  only; **no new class tokens**, no new `@theme` entries, no comments/tests that name a new utility
  (Tailwind scans test files and comments — a class name written anywhere in `src/` is emitted).
  Extended CSS classes that already exist (`size-`, `grid-cols-`, `aspect-`, `basis-`) are free.

## Bundle / dependency constraints
- No new `package.json` dependency. `lucide-react`, existing primitives, `cn()` only.
- No new CSS file, no `@layer` block, no new design token.
- Total JS headroom is 16 kB: a new modal + gallery + tests is fine, but do not import a new library.

## Item contracts

### 1) Product image column gallery + full-image popup + download (`StorefrontProductDetailPage.tsx`)
- 1 image → current square presentation unchanged.
- >1 image: primary image beside a vertical column of small thumbnails on the **start edge**
  (RTL: right of the primary). Thumbnails 2 and 3 stacked; tapping a thumbnail swaps the primary;
  tapping the primary opens the existing `LightboxImage`.
- >3 images: below thumbnails 2 and 3, an equal-sized button with `MoreHorizontal` (three dots) icon.
- That button opens `ModalDialog` listing all images; tapping any opens the lightbox at that image.
- Download control on every image row in the popup **and** in the lightbox: use
  `window.Telegram?.WebApp?.downloadFile(url, safeName)` when it is a function; otherwise safe
  fallback (anchor download / `openLink`). URL must be absolute: `new URL(src, location.origin).href`.
- All strings via i18n keys present in **both** `fa.json` and `en.json`.

### 2) Language + theme controls in storefront header; remove search/cart icons (`StorefrontLayout.tsx`)
- Header (mobile) drops the search icon and the cart icon.
- Language toggle (EN/FA) and theme toggle (light/dark) take their place, matching `MerchantLayout.tsx`
  header styling/density. `shrink-0` on fixed-size controls; min 44×44.
- Cart must stay reachable on desktop (`lg:`) nav and in the menu sheet; search entry point lives on the
  catalog page (item 3), the sheet keeps a working link/section if one exists today.

### 3) Catalog: compact “معرفی و ارتباط با فروشگاه” next to shop name + in-page search (`StorefrontCatalogPage.tsx`)
- The about/support CTA becomes compact (short label) and sits in the top row beside the shop name;
  must not wrap/overlap at 375 px in fa **and** en.
- Full search input (with clear ×) moves to where that CTA was, below the intro sentence with clean
  vertical spacing; header-driven search state/modal is deleted (no dead code).

### 4) Menu sheet cleanup (`StorefrontLayout.tsx`)
- Remove the shop name under the «منو» title.
- Remove the whole theme/language block at the bottom of the sheet (moved to header).

### 5) Products: edit / stock / images as popups without auto keyboard (`MerchantProductsPage.tsx`, `dialog.tsx`)
- All three actions open `ModalDialog` (not inline), no page scroll jump.
- No `autoFocus` on any `<input>`/`<textarea>` in those modals. `ModalDialog` keeps initial focus on the
  container (`tabIndex={-1}`) or the × button — never the first text field. Focus trap / Escape /
  BackButton behaviour must remain (see `overlay-behaviour.ts`).

### 6) Categories tab: edit category as popup without auto keyboard (`MerchantProductsPage.tsx`)
- Same modal pattern; no autoFocus.

### 7) Persian / arbitrary custom-field names (full stack, **no migration**)
- Backend: `StorefrontAboutProjection` custom-key gate accepts any printable character (Persian, Arabic,
  upper/lower Latin, digits, spaces, punctuation), trim, max 64 chars. Reject only: empty/whitespace-only,
  >64 chars, control chars (`\0..\x1F`, `\x7F`), duplicate names, reserved `ConsumedKeys`.
  Publish the key **verbatim** in `customFields`.
- Frontend `MerchantSettingsPage.tsx`: same rule + accurate short messages in `fa.json`/`en.json`.
- Unit + integration tests (real PostgreSQL 16) for Persian/space names accepted and published,
  reserved/control rejected. Regenerate OpenAPI only if the contract actually changed (prove with sha256).

### 8) About page alignment (`StorefrontAboutPage.tsx`)
- Support rows: icon + title at start; value (e.g. `@handle`) filled from the left with
  `justify-between` + `dir="ltr"` on the username run.
- Contact channels: every value (phone(s), email(s), telegram, instagram, website; single or multiple)
  left-aligned in a full-width row (`dir="ltr" text-left`), title/icon unchanged.

### 9) Orders search alignment (`MerchantOrdersPage.tsx`)
- Persian: text + placeholder start at the **right**, next to the search icon (`text-start` logical,
  matching page direction); English: left. Ellipsis renders correctly.

### 10) Modal header vertical alignment + swipe-down dismiss (`dialog.tsx`, receipt review popup)
- Header row `flex items-start justify-between` with the title in a 44 px centred row, no vertical
  padding/margin mismatch → centerY(×) − centerY(title) < 2 px. Committed regression guard:
  `frontend/scripts/modal-header-check.mjs` (Playwright, needs a production build + preview; the title and
  the × carry `data-testid="dialog-title"` / `"dialog-close"`). Run it on the final build in both languages.
- Swipe-down on the sheet (MobileDialog/BottomSheet shape) when the scrollable content is at
  `scrollTop <= 0`: >70–80 px or sufficient velocity closes it; transform follows the finger, springs
  back below threshold. When `scrollTop > 0` the gesture scrolls content only. `overscroll-contain` to
  avoid dragging the whole mini app.

## Tests (frontend)
- no autofocus on inputs/textareas in the four modals;
- gallery with 2, 3, 6 images + ●●● modal + download click (WebApp path and fallback);
- new storefront header/menu + catalog search bar;
- orders search RTL alignment; about page LTR values;
- swipe-down closes receipt popup at scrollTop 0 and does not at scrollTop > 0;
- custom field with Persian name saved from settings form.

## Gates
- `bash scripts/verify-local.sh frontend` green with all three ceilings.
- `ui:audit` 4 modes (fa/en × light/dark, `--mock-tma --hostile-tg-theme`) on 7 routes listed in the
  request. `bash scripts/verify-local.sh backend` with `TEST_POSTGRES_CONNECTION_STRING` set.
- compose e2e on :8090, `docker compose down -v`, cleanup of `/tmp` artifacts.
- qasec verdict APPROVE (0 BLOCKING, 0 MEDIUM). Then STATUS.md + devops PR to main (no merge, no deploy).
