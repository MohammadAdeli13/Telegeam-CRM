# Wave 9 — Telegram Theme Inheritance, Product Discounts, Storefront/Merchant UX Fixes

Status: **Gate 1 ratified by the orchestrator** (owner brief 2026-12-05). Branch
`feat/wave9-tg-theme-discounts-ux`, cut from `main` at `309b06b` (merge of PR #35).
No merge, no deploy.

Baseline measured on the branch tip before any edit
(`pnpm --dir frontend build && node frontend/scripts/check-bundle-budget.mjs`):

| Bundle | Measured | Ceiling | Headroom |
| :--- | ---: | ---: | ---: |
| entry JS | 113,042 B | 128,000 B | 14,958 B |
| total JS | 292,864 B | 307,200 B | 14,336 B |
| CSS | 8,540 B | 8,704 B | 164 B |

## 1. Owner decisions (binding)

### 1.1 Dynamic, guarded inheritance from the Telegram palette (replaces D-C5-10)

The previous rule — "the palette is sovereign, no WebView binding" — is **superseded**. The
Mini App now *inherits colours* from the client and guards the result:

- **Inherited:** colour only — `themeParams.{bg_color, secondary_bg_color, section_bg_color,
  text_color, hint_color, subtitle_text_color, link_color, button_color, button_text_color,
  accent_text_color, destructive_text_color, header_bg_color}` and `colorScheme`.
- **Never inherited:** font family (Vazirmatn), type scale, spacing, radius roles, the page
  background image, shadows.
- Outside Telegram (or when `themeParams` carries no usable colour) the neutral
  Graphite-Petroleum palette in `tokens.css` stays in force, untouched.

### 1.2 `frontend/src/lib/telegram-theme-engine.ts` — the single colour engine

Pure, dependency-free module (`src/lib/` may not import React, the API client or any package —
it is consumed by the provider, the tests and the audit fixtures alike). Required exports:

```ts
export type AppMode = 'light' | 'dark';
export interface TelegramThemeInput {
  colorScheme?: 'light' | 'dark' | null;
  themeParams?: Record<string, string | undefined> | null;
}
export interface ResolvedTheme {
  mode: AppMode;
  source: 'telegram' | 'manual' | 'neutral';
  /** Every token name `tokens.css` declares, without the `--`. */
  tokens: Record<string, string>;
  /** Diagnostics the audit + tests assert on. */
  report: {
    accentHue: number | null;
    hueDistance: Record<'success' | 'info' | 'warning' | 'destructive', number | null>;
    contrast: Record<string, number>;
    shiftedRoles: string[];
  };
}
export function readTelegramThemeInput(): TelegramThemeInput;
export function resolveTheme(input: TelegramThemeInput, opts?: { mode?: AppMode | null }): ResolvedTheme;
export function applyTheme(theme: ResolvedTheme, root?: HTMLElement): void; // inline custom properties
export function subscribeThemeChanged(cb: (input: TelegramThemeInput) => void): () => void;
```

Algorithm (all of it pure except `applyTheme`/`subscribeThemeChanged`):

1. **Mode.** `colorScheme` if valid, else luminance of `bg_color`, else `'dark'`.
   A forced `opts.mode` (manual toggle) wins, and `source` becomes `'manual'`.
2. **Accent.** `button_color` ?? `link_color` ?? `accent_text_color`; parse to HSL.
   `--primary` is a **fill** and `--primary-text` is **ink**, the D-2 split survives:
   - `primary` = accent, lightness lowered (dark mode) / kept (light) until
     `contrast(primaryForeground, primary) >= 4.5`;
   - `primary-foreground` = white or near-black, whichever clears 4.5 on the fill;
   - `primary-text` = accent adjusted (lightness only, hue fixed) to clear `4.5:1` on
     `background` **and** on `card`.
3. **Surfaces.** `background` = `bg_color`; `card` = `secondary_bg_color` ??
   `section_bg_color` ?? derived; `popover` = the next elevation step. **Level-separation
   guard:** if the relative luminance of card vs background (or popover vs card) is closer
   than the separation floor, derive the missing surfaces by walking lightness in the
   elevation direction (light: each surface lighter; dark: each lighter too — the AMOLED
   `#000000 / #000000` client) until `contrast >= 1.06` between adjacent levels **and** the
   three levels are strictly ordered. Hue is preserved; chroma is kept at the base surface's
   own chroma (a pure-black client therefore gets a neutral-grey elevation ramp, not a
   tinted one).
4. **Ink + muted.** `foreground` = `text_color` (contrast-guarded against `background` and
   `card`), `muted-foreground` = `hint_color`/`subtitle_text_color` ?? derived (contrast-guarded
   to `>= 4.5` on background and card), `border` = decorative separator derived from the
   surface (no floor), `input` = control boundary contrast-guarded to `>= 3:1` on background,
   card and popover, `ring` = accent ink.
5. **Semantic collision avoidance (hue guard).** `H_accent` = accent hue. For each of
   `success`, `info`, `warning`, `destructive`: take the inherited hue when the client provides
   one (`destructive_text_color` for destructive; otherwise the DESIGN_SPEC role hue), measure
   the circular hue distance to `H_accent`; if it is `< 40°`, rotate that role's hue by at least
   `45°` (in the direction with more room) **and** re-run the contrast guard on the new value.
   The shifted roles are reported in `report.shiftedRoles` and their final distances in
   `report.hueDistance`. A role's final distance to the accent is always `>= 40°`.
6. **Contrast guard (WCAG AA).** Every pair below is measured (alpha composited over its
   surface) and, on failure, only *lightness* moves — hue and chroma stay:
   `foreground/background`, `foreground/card`, `muted-foreground/background`,
   `muted-foreground/card`, `primary-text/background`, `primary-text/card`,
   `primary-foreground/primary`, `input/background`, `input/card`,
   `success-soft-foreground/success-soft`, `warning-soft-foreground/warning-soft`,
   `destructive-soft-foreground/destructive-soft`. Floors: **4.5** text, **3** control
   boundary (`input`) and solid-fill pair.
7. **Manual override.** If the user flipped light/dark against Telegram, resolve a *neutral
   surface ramp in the requested mode* (chroma ≈ 0) and keep the **Telegram accent hue** on
   `primary`/`primary-text`/`ring`, then run steps 3–6 unchanged. So a green client that the
   user switches to light keeps a green accent on clean light surfaces.
8. **Fallback.** No `WebApp`, no `themeParams`, or a `themeParams` with no parseable
   `bg_color` → `source: 'neutral'`, `tokens` empty, `applyTheme` a no-op (the stylesheet's
   Graphite-Petroleum values stay).
9. **Chrome sync.** `syncTelegramChromeColors` must push **the resolved** `--card` (header) and
   `--background` (canvas) — read from `getComputedStyle` after `applyTheme`, not from the
   static fallback map. The fallback map stays only for the pre-paint branch.

`ThemeProvider` owns the lifecycle: resolve on mount, `applyTheme`, re-resolve on
`themeChanged`, re-resolve on a manual toggle, and **never write `localStorage` in automatic
mode** (the `localStorage.length === 0` e2e invariant stays). The manual write policy is
unchanged.

### 1.3 Status pills are structurally distinct from theme-filled controls

Semantic status chips (`موجود` / `ناموجود` / order status / receipt status) must not look like
theme buttons even after a hue shift: render them as a subtle pill — `rounded-badge`,
`border` with the role's `-soft-foreground` at 40 % (or `border-<role>-soft-foreground/40`),
`bg-<role>-soft`, plus a leading dot (`size-1.5 rounded-full bg-current`) or the existing
lucide icon. Filled `bg-primary` stays for actions only. Implement once, in
`src/shared/ui/status-badge.tsx`, and route the storefront availability chip, the order status
badge and the receipt badge through it.

### 1.4 Audit harness must verify the new architecture

- `--hostile-tg-theme` is replaced by `--tg-theme <green-amoled|white-blue|hostile>`.
  It implies `--mock-tma`, injects the profile's real `themeParams`, forces
  `mode.theme = profile.scheme`, and **does not** seed the manual theme keys (so the app is in
  automatic/inherited mode). Modes become `fa-<scheme>` + `en-<scheme>`.
- `themeCheck` then asserts, from computed custom properties on `html`:
  separation `contrast(bg, card) >= 1.06`, `contrast(card, popover) >= 1.04`; every text pair
  `>= 4.5`; `input` `>= 3` on bg/card; every semantic role `>= 40°` from the accent hue; and the
  seeded `--tg-theme-*` values present (proof inheritance engaged).
- The pure maths lives in `scripts/lib/theme-invariants.mjs`, with a vitest unit case.
- `DESIGN_SPEC.md` §2 and §7 are rewritten to describe the engine, the guard floors and the
  neutral fallback. **`AGENTS.md` is not touched.**

## 2. Discount price (full stack, no data loss)

- `Product.CompareAtPrice` — `decimal?`, same precision as `Price` (`18,2`), nullable, no
  backfill. EF Core configuration + one migration (`AddProductCompareAtPrice`) that adds a
  nullable column only; no `UPDATE`.
- Validation: when present, `CompareAtPrice > Price` **strictly**, else
  `DomainException("invalid_compare_at_price", …)` (400 with the error code). Mirrored in
  `UpdateAsync` against the *effective* price after applying the request (a PATCH that changes
  only `compareAtPrice` must validate against the stored `Price`, and a PATCH that lowers
  `Price` below the stored `CompareAtPrice` must be refused).
- Exposed in: `ProductDto`, `CreateProductRequest`, `UpdateProductRequest`,
  `StorefrontProductSummaryDto`, `StorefrontProductDetailDto`; `contracts/openapi.json`
  regenerated with the API's `--generate-openapi` command, then `pnpm gen:api`.
- Tests: unit (validator rejects `==` and `<`, accepts `>`, null clears), integration
  (create → read → update round-trip, storefront projection carries it, 400 body carries
  `invalid_compare_at_price`), migration applied twice on real PostgreSQL 16.

## 3. Storefront / merchant UI items

1. **Storefront catalogue chrome** (`StorefrontCatalogPage.tsx`): remove the shop title,
   the subtitle and the «معرفی و ارتباط» button from the page body (the ≡ menu and the header
   logo/name keep the route). Replace the category chips + segmented sort + availability
   button with **one row** directly under the search field: «مرتبسازی ▾» menu (newest,
   price asc, price desc, biggest discount) + «فیلترها» button carrying an active-count badge
   that opens a `BottomSheet` with: categories, «فقط کالاهای موجود», «فقط کالاهای تخفیفدار»,
   price min/max, «پاکسازی» + «اعمال فیلتر». Item count sits beside/below the row.
2. **Merchant filter pattern** — `/merchant/products`: the status rows and category chips
   become the same single toolbar; the sheet adds status, category, «فقط تخفیفدار»,
   «کمموجودی». `/merchant/orders`: the two scrolling rows become the toolbar + sheet
   (order status, receipt/payment status).
3. **One search clear button** — in `index.css` base layer, hide the native
   `::-webkit-search-cancel-button` / `::-webkit-search-decoration` on `input[type='search']`.
   Every search field keeps its own accessible clear button.
4. **Product image download** (`image-download.ts`): gate `Telegram.WebApp.downloadFile` on
   `isInsideTelegram() && typeof downloadFile === 'function' && isVersionAtLeast?.('8.0')`,
   read the callback's `accepted === false` refusal, and on **any** unsupported/refused/thrown
   path fall back to `WebApp.openLink(absoluteUrl)` **synchronously** plus a visible toast.
   Never silent.
5. **Product gallery grid** (`StorefrontProductDetailPage.tsx`): image 1 and the side column
   (image 2, image 3, ●●●) in one grid with `gap-1.5`/`gap-2`; the three side squares must sum
   to exactly the main square's height (`|sideHeight - mainHeight| <= 2px`, proven by audit probe).
6. **About page field typography** (`StorefrontAboutPage.tsx`): the shop-info card, answering
   hours and address rows use the same hierarchy as the website/delivery cards — field title
   `text-label text-foreground`, value `text-body text-muted-foreground`.

## 4. Lane ownership (Phase 1, strictly non-overlapping)

| Lane | Owns |
| :--- | :--- |
| Phase 0 `frontend` (core) | `src/lib/telegram-theme-engine.ts` (+ test), `src/shared/lib/ThemeProvider.tsx`, `theme-context.ts`, `telegram.ts`, `src/styles/tokens.css`, `src/index.css`, `src/shared/lib/image-download.ts` (+ test), `src/shared/ui/filter-toolbar.tsx` (+ test), `src/shared/ui/status-badge.tsx`, `src/shared/ui/badge.tsx` |
| Phase 0 `backend` | `backend/**`, `contracts/openapi.json` |
| Phase 1 `frontend` storefront | `src/features/storefront/**` |
| Phase 1 `frontend` merchant | `src/features/merchant/**` |
| Orchestrator | `docs/**`, `frontend/scripts/**`, `STATUS.md`, `frontend/src/test/tokens-v2.test.ts`, `frontend/src/types/api.d.ts` (regen only) |

No lane edits `AGENTS.md`, `STATUS.md`, `TASKS.md` or another lane's files.

## 5. Budget

- Delete the two unused `--info-*` rows (PR #35 left `--info-soft`, `--info-foreground`,
  `--popover`, `--popover-foreground` with zero call sites). The popover pair is **kept** and
  becomes a real consumer in the new toolbar menus/sheets, recorded in STATUS.
- CSS must stay under 8,704 B if optimization can achieve it; otherwise raise `CSS_MAX`
  minimally, at most to **9,472 B**, documented in `frontend/scripts/check-bundle-budget.mjs`
  and `DESIGN_SPEC.md` §7 only.
- JS: keep total <= 307,200 B. Reuse existing primitives; no new dependency.

## 6. Gates

`bash scripts/verify-local.sh frontend`; `bash ~/.hermes/scripts/run-pg-test.sh bash scripts/verify-local.sh backend`;
`ui:audit` over 3 theme profiles × key routes; `qasec` review on `/tmp/review.diff` +
`/tmp/review-gates.txt`; full-stack e2e via `bash ~/.hermes/scripts/run-e2e-clean.sh`.

Prohibited throughout: shell-wrapped one-liners, recursive deletes, pattern-based `pkill`,
editing `AGENTS.md`.
