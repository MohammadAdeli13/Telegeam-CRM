# Wave: UI light-mode root fix + Z.ai geometric harmony (frontend-only, conservative)

Status: frozen by orchestrator (Gate 1). Branch: `feat/ui-light-mode-and-z-harmony` off `origin/main` @ `65f8339`.
Owner request: verbatim intake is the Telegram message of 2026-12-16 (light-mode visual quality + typography/spacing
discipline). This file is the executable contract; where it and the chat message differ, this file wins for numbers.

## 1. Scope

Frontend-only. Allowed to edit:

- `frontend/src/lib/telegram-theme-engine.ts` (light-mode resolution; dark path must keep byte-identical output)
- `frontend/src/styles/tokens.css` (static light palette, radius/type roles only if needed)
- `frontend/src/shared/ui/*` and `frontend/src/components/ui/card.tsx` (surface only — do NOT merge the flush card
  into `shared/ui/card`)
- the pages named in §4 (surfaces, spacing, type, radius only — no feature, field, button or copy removal)
- `frontend/src/test/*` (theme engine, theme invariants, tokens-v2, bundle-budget expectations)
- `frontend/scripts/lib/theme-invariants.mjs` ONLY to ADD checks; never lower `TEXT_FLOOR`, `CONTROL_FLOOR`,
  `SURFACE_FLOOR`, `BORDER_FLOOR` or `HUE_FLOOR`
- `frontend/scripts/ui-visual-audit.mjs` (add the manual-mode flag of §5; no removal of existing checks)
- `docs/ui-reference/DESIGN_SPEC.md` (§2/§3/§4/§7 rows that this wave actually changes)
- `docs/decisions/ADR-0024-*.md` (only if the bundle allowance is consumed)
- `frontend/scripts/check-bundle-budget.mjs` (only the `TOTAL_JS_MAX` constant, only per §7)
- `STATUS.md` (orchestrator only)

Forbidden: `backend/**`, migrations, `contracts/**`, `frontend/src/types/api.d.ts`, `AGENTS.md`, any new npm
dependency, any change to `TmaOnlyGate` / `EntryRedirect` / `== null` rules / localStorage write policy,
`ui/card.tsx` surface semantics for `/auth` + `/onboarding`, deletion of any control.

## 2. Phase 1 — light mode (both paths), numeric acceptance

Both paths must be produced by the SAME code path (no per-profile hardcoding):

- Path A: client `colorScheme: 'light'` (`light-green` = owner's "green-day", `white-blue`).
- Path B: client `colorScheme: 'dark'` (`green-amoled`) with a manual Light preference. Dark `themeParams`
  (near-white `text_color`, grey `hint_color`, black surfaces) must NOT leak into light surfaces or ink; the
  client's HUE family is preserved, its darkness/lightness is recomputed for day.

Required invariants in light mode (assert in `theme-invariants.test.ts` for A and B, and in the audit):

1. Canvas `--background`: near-white, luminance `0.86 <= L <= 0.9406` (upper bound keeps `--card`/`--background`
   contrast >= 1.06), hue within 12 deg of the client's `bg_color` hue, saturation <= 0.30 (tinted, not dirty).
2. `--card` and `--popover`: `#FFFFFF` (or >= 0.9959 luminance) — pure white, equal is allowed in light mode.
3. `--border`: contrast against `--card` in `[1.15, 1.40]` — a hairline, not a wireframe. The current engine walks
   the light border to 3:1; that is the bug. `--input` keeps `>= 3:1` against background, card and popover.
4. `--foreground`: contrast vs `--card` `>= 10:1` (sharp ink). `--muted-foreground`: `>= 4.5:1` vs card and
   background AND `<= 7:1` vs card, and foreground/muted ratio `>= 2.0` (three readable tiers, not two greys).
5. Accent: `--primary-text` keeps the client hue (within 2 deg), clears 4.5:1 on card+background; `--primary` fill
   keeps white label >= 4.5:1; in light mode the accent saturation is `>= 0.42` after resolution (no olive/muddy
   accent). `--primary-soft` stays a light tint (opaque in light mode), its foreground clears 4.5:1.
6. Status chips (`--*-soft`, `--*-foreground`) stay `>= 4.5:1` on their own tint, hue >= 40 deg from the accent.
7. Dark mode regression gate: for `green-amoled` in automatic dark mode every resolved token string equals the
   values measured on `main` (capture them once from the baseline build and pin them in the test as a fixture).
8. `tokens.css` `:root` light rows must agree with the resolved light targets (border lighter than `#D4E0DC`).
   Keep the 26-row shape and both parity tests green.

## 3. Phase 2 — typography, spacing, radius (surgical, no layout break)

1. Type scale: page title `text-lg`/`text-xl font-semibold` (or `text-page-title`), card/section title
   `text-[15px]`/`text-sm font-semibold`, body/menu/button/input `text-sm` with `leading-relaxed` for Persian,
   meta/label `text-xs text-muted-foreground`. No user-readable text below 12px (kill every `text-[10px]` /
   `text-[11px]`), with ONE recorded exception: the two numeric count badges inside the storefront icon buttons
   (`StorefrontLayout.tsx:431,561`) stay at 10px — they are single-digit counters sized to a 20px disc, and growing
   them breaks the badge geometry. `tabular-nums` on every amount, KPI, count and price.
2. Spacing: 4/8 grid; `gap-2` inside groups, `gap-3`/`space-y-4` between sections. Card padding unified to one
   value per surface class. No change to grid/column structure of healthy layouts.
3. `MerchantSettingsPage`: 8 accordion rows become clean white rows with equal header height, consistent padding,
   locally-sized coolicons (no new icon library), light summary chips instead of heavy outlined boxes.
4. Header/toolbar/inline action rows: equal height and vertical centring (`|dh| <= 2px`, `|dcenterY| <= 2px`).
5. Radius ladder: `rounded-full` pill/chip/badge, `rounded-control` button/input/menu row, `rounded-card`
   card/modal/sheet. Capsule switches and variant chips use that ladder, no new arbitrary radii.
6. Badges/status chips: soft fill + status dot, no dark heavy outline (variant borders at <= 40% alpha and
   `--border` hairline only).

## 4. Protected surfaces (must stay byte-equivalent in geometry)

- Storefront bottom nav (4 tabs) and merchant bottom nav (5 tabs): single line, no ellipsis, no wrap at 360/375px.
- `MerchantLayout.tsx` / `StorefrontLayout.tsx` headers and `--app-safe-top` / `--app-safe-bottom`.
- `MerchantOrdersPage.tsx` table: horizontal scroll confined to its container, row/column alignment intact.
- `StorefrontCatalogPage.tsx` out-of-stock card: `flex-1 min-w-0` CTA beside the bell, no edge overhang.
- `StorefrontProductDetailPage.tsx`: ResizeObserver-driven spacing above the buy bar + v0.7.0 variant chip rail.
- `components/ui/card.tsx` flush surface on `/auth`, `/onboarding` (not merged into shared card).
- Two-column `grid-cols-2` modal/sheet footers: no stacking.
- Zero feature loss: no button, filter, action, chip or field removed/hidden.
- ThemeProvider: no localStorage write during mount.

## 5. Audit harness addition

Add `--tg-theme-force <light|dark>`: with `--tg-theme <profile>` it ALSO seeds `theme_mode` (and the legacy pair)
so the manual override is exercised against that client palette. Profile mapping for this wave:
`green-day` -> `--tg-theme light-green` (client light), `white-blue` -> `--tg-theme white-blue`,
`green-amoled manual light` -> `--tg-theme green-amoled --tg-theme-force light`.

## 6. Gates (all must pass, real output)

1. `src/test/theme-invariants.test.ts` (and theme engine tests) covering §2.1-§2.7.
2. `bash scripts/verify-local.sh frontend`: typecheck 0, lint 0/0, tokens:check 0/0, vitest all PASS, build OK,
   bundle:check OK.
3. Geometry probe (Playwright, 360px and 375px, fa/en x light/dark) on `/s/noor-gallery`, product detail with a
   variant chip, `/s/noor-gallery/cart`, `/merchant`, `/merchant/orders`, `/merchant/products` (variant panel
   open), `/merchant/customers`, `/merchant/settings`, `/auth`:
   `scrollWidth <= innerWidth`; zero control escaping its card/container; zero overlap between same-row controls;
   same-row header/toolbar controls `|dh| <= 2px` and `|dcenterY| <= 2px`; bottom-nav labels single-line and not
   clipped; numeric `--card` vs `--background` separation in all three light paths.
   Script: `frontend/scripts/ui-geometry-probe.mjs` (new, not bundled).
4. `ui:audit` (4 matrix modes + `--tg-theme` profiles green-amoled / light-green / white-blue / hostile and the
   manual-light-on-amoled variant) at 375px with Before/After sheets.
5. Read-only `qasec` review: zero BLOCKING/MEDIUM, theme inheritance intact, zero feature loss.

## 7. Bundle budget

Baseline `main@65f8339`: entry 127,590 / 130,000; total JS 457,904 / 458,000 (96 B); CSS 10,962 / 13,000.
Preference: stay `<= 458,000`. Conditional allowance: if the light-mode engine fix cannot fit, raise ONLY
`TOTAL_JS_MAX` to `min(460,000, measured + <=1,000 headroom)` with ADR-0024 plus synchronised updates in
`check-bundle-budget.mjs`, the bundle-budget test expectation and `DESIGN_SPEC.md` §7. `ENTRY_MAX` (130,000) and
`CSS_MAX` (13,000) never rise. No dependency, no lazy-chunk shuffling.

## 8. Stop rule

No commit, push, PR, merge, tag or deploy in this wave's turn. Deliver Before/After sheets + probe numbers for the
owner's visual approval.