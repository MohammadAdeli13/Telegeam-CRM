# Telegram CRM & Mini App — Numerical Design Spec (v1.0)

Single source of truth for all UI/UX work across **Storefront (Customer)** and **Merchant Panel (Admin)**.
Synthesized from: Mobile E-Commerce Dashboard Kit (Light + Dark) + Saleor Storefront Token & Primitive Architecture.

---

## 1. Visual Identity & Brand Influence Policy

- **Shell carries the client palette — guarded.** Page background, cards, borders and muted panels may inherit the Telegram client's colours, but only after the engine enforces §2's level separation, WCAG AA floors and semantic-hue separation; outside Telegram the neutral graphite palette in `tokens.css` applies. A raw client colour never reaches the page unguarded.
- **Spend the accent only on Tier-1 moments.** The accent has two roles (D-2 in §2): `--primary` is a **fill**, `--primary-text` is **ink**.
  1. Primary CTAs (`New Product +`, `Save Changes`, `Add to Cart`, `Checkout`) — `bg-primary text-primary-foreground`
  2. Active segmented tab / active breadcrumb leaf / clickable record IDs (e.g. `#A-1042`) — `text-primary-text`
  3. Primary KPI figures (`text-kpi text-primary-text`) & `:focus-visible` rings (`ring`)
- **Zero purple/violet defaults** unless explicitly requested.
- **No hardcoded colors in components:** Never use hex (`#...`), `rgb()`, `hsl()`, `oklch()`, or literal `text-white` / `bg-black` / `text-black` in TSX. Always use semantic token classes (`bg-background`, `text-foreground`, `bg-primary text-primary-foreground`, etc.).
- **Zero emojis as UI icons:** Use `lucide-react` SVG icons only, uniform `strokeWidth={1.75}`, sizes `16px` (`size-4`), `20px` (`size-5`), `24px` (`size-6`).

---

## 2. Color Tokens & Native Chrome Sync

**Palette: inherited from the client, then guarded.** Colour comes from the Telegram client at runtime and is validated before it paints. `frontend/src/lib/telegram-theme-engine.ts` is the single resolver: it reads `Telegram.WebApp.themeParams` and `colorScheme`, derives any surface the client did not supply, repairs contrast, and writes the resolved tokens as inline custom properties on `html`. `frontend/src/styles/tokens.css` is the **neutral fallback layer** (also used outside Telegram) and remains the only stylesheet allowed to carry colour literals.

What is inherited and what is not:

- **Inherited (colour only):** `bg_color`, `secondary_bg_color` / `section_bg_color`, `header_bg_color`, `text_color`, `hint_color` / `subtitle_text_color`, `link_color`, `button_color` / `button_text_color`, `accent_text_color`, `destructive_text_color`.
- **Never inherited:** the font family (Vazirmatn / Inter), the §3 type scale, spacing, radius roles, shadows, and any background image. Telegram's `themeParams` can change the palette and nothing else.

Engine rules (all measured, all pinned by `frontend/src/test/telegram-theme-engine.test.ts` and by the audit's `--tg-theme` profiles):

1. **Mode** — `colorScheme`, else the luminance of `bg_color`, else dark. A manual toggle forces the requested mode and keeps the client's accent **hue** on a neutral surface ramp of that mode.
2. **Three elevation levels.** `background` is the client canvas, `card` the secondary/section surface, `popover` one step above it. When the client supplies the same colour twice (AMOLED black, flat white) the engine walks lightness — hue preserved — until `contrast(background, card) >= 1.06`; in dark mode `contrast(card, popover) >= 1.04`. In light mode a menu is separated from a card by its `1px` border and shadow instead.
3. **D-2 split survives.** `--primary` is a fill that must clear `4.5:1` against `--primary-foreground`; `--primary-text` is the accent as ink and must clear `4.5:1` on both `background` and `card`.
4. **WCAG AA guard.** Every text pair below `4.5:1`, and `--input` below `3:1` on any surface, is corrected by moving **lightness only** — the client's hue is never replaced.
5. **Hue separation from the accent (semantic collision avoidance).** The accent hue is compared with `success`, `info`, `warning` and `destructive`; any role closer than `40°` is rotated at least `45°` away (direction with more room) and re-checked for contrast. A green client therefore gets a mint/teal `success`, a blue client an indigo `info`, and a red client a shifted `destructive` — a status chip can never be mistaken for a theme-filled button.
6. **Status pills are structural, not just tinted.** Availability, order-status and receipt chips render as `rounded-badge` + `bg-<role>-soft` + `border border-<role>-soft-foreground/40` + a leading dot or icon. `bg-primary` remains reserved for actions.
7. **Native chrome follows the resolved tokens.** `syncTelegramChromeColors()` pushes the resolved `--card` (header) and `--background` (canvas) through `setHeaderColor` / `setBackgroundColor`, so the app bar can never disagree with the page it sits on.

The fallback palette below is what ships outside Telegram (and what paints before the engine resolves). Its literals are DESIGN_SPEC values, and it clears the same invariants the engine enforces.

| Semantic Token | Light Mode (Default) | Dark Mode (`.dark`) | Usage |
| :--- | :--- | :--- | :--- |
| `--background` | `#F4F7F5` | `#0D1014` | Main page canvas |
| `--foreground` | `#01161E` | `#F3F5F8` | Primary headings & body text |
| `--card` | `#FFFFFF` | `#151A21` | Elevated cards, form sections, top app bar |
| `--card-foreground` | `#01161E` | `#F3F5F8` | Text inside cards |
| `--popover` | `#FFFFFF` | `#1D242D` | Menus, dropdowns, toast/overlay surfaces |
| `--popover-foreground` | `#01161E` | `#F3F5F8` | Text/icons inside popovers |
| `--muted` | `#E7EFEA` | `#212A35` | Table headers, secondary chips, disabled inputs, thumbnail boxes |
| `--muted-foreground` | `#41626E` | `#96A1AF` | Subtitles, breadcrumbs, field captions, metadata labels |
| `--border` | `#D4E0DC` | `#2A3441` | Card borders (`1px`), dividers, outline buttons — decorative separator, WCAG 1.4.11-exempt (D-1) |
| `--input` | `#66818D` | `#62717E` | Control boundary for inputs/selects (`1px`), **≥ 3:1 on every surface** (D-1) |
| `--ring` | `#124559` | `#4AC3DA` | `:focus-visible` ring (`2px`, offset `2px`) |
| `--primary` | `#124559` | `#19768A` | **Fill role only** — primary buttons, active pills, solid badges, `border-primary`, ring offsets; always paired with `--primary-foreground` (D-2) |
| `--primary-foreground` | `#FFFFFF` | `#FFFFFF` | Text/icons on a `--primary` fill |
| `--primary-text` | `#124559` | `#4AC3DA` | **Ink role only** — links, order codes, active tab labels, KPI figures, price accents (`text-primary-text`); never used as a fill (D-2) |
| `--primary-soft` | `rgba(18, 69, 89, 0.11)` | `rgba(74, 195, 218, 0.14)` | Active segmented tab pill bg, image dropzone tint (translucent in both modes) |
| `--primary-soft-foreground` | `#124559` | `#4AC3DA` | Text/icons on `--primary-soft` |
| `--success-foreground` | `#15803D` | `#22C55E` | Status pill text & positive trend (`+10.6%`) — dark value sits `48.5°` from the petroleum accent (D-5) |
| `--success-soft` | `#DCFCE7` | `rgba(34, 197, 94, 0.14)` | Status pill bg (Available / Paid / Confirmed) |
| `--warning-foreground` | `#B45309` | `#FBBF24` | Status pill text (Pending / Low stock) |
| `--warning-soft` | `#FEF3C7` | `rgba(251, 191, 36, 0.15)` | Status pill bg |
| `--info-foreground` | `#5B4BD6` | `#A99CF7` | Informational text/icons on `--info-soft` — indigo, `50°`/`58°` from the accent so a status chip never matches a theme button (D-4) |
| `--info-soft` | `#EDEBFB` | `rgba(169, 156, 247, 0.16)` | Informational banner / info chip tint |
| `--destructive` | `#B91C1C` | `#F87171` | Solid destructive fills (delete buttons), plus icon and border strokes (non-text, `>= 3:1`). NOT for error/negative text — see `--destructive-soft-foreground` |
| `--destructive-foreground` | `#FFFFFF` | `#0D1014` | Text/icons on a solid `--destructive` fill — **inverted in dark** (D-3) |
| `--destructive-soft` | `#FEE2E2` | `rgba(248, 113, 113, 0.15)` | Destructive badge / error banner tint |
| `--destructive-soft-foreground` | `#B91C1C` | `#F87171` | Text/icons ON a `--destructive-soft` tint (error text, negative trend `-1.5%`, destructive badge label) |

**Printed-sheet tokens (v0.3.0-c).** The invoice and the 80 mm shipping label leave the app shell, so they can never inherit the client palette: a print job started in dark mode would otherwise put `--foreground` (`#F3F5F8`) on white paper. Four rows are therefore declared once on `html` — outside `:root`, which `tokens-v2.test.ts` pins to exactly the 26 rows above — and resolved into the standalone document by `features/merchant/print/print-client.ts`; the in-app preview renders that same document, so what you see is what prints.

| Print Token | Value | Mirrors | Usage |
| :--- | :--- | :--- | :--- |
| `--print-paper` | `#FFFFFF` | light `--card` | Sheet background for invoice and label in both app themes |
| `--print-ink` | `#01161E` | light `--foreground` | Body text and table rules on the sheet |
| `--print-muted` | `#41626E` | light `--muted-foreground` | Secondary lines: captions, method, totals labels |
| `--print-border` | `#D4E0DC` | light `--border` | Item-table and label-box borders |

No new hue enters the palette: every row is the light half of an existing semantic token, and the pairs are fixed to light-mode values so a dark-mode print is legible. Adding a colour that is *not* one of these four is still a Gate-2 design decision, not a wave-local one.

**Five deliberate derivations** (contract: `docs/requests/wave9-tg-theme-discounts-ux.md` §1; the raw-brief values that could not satisfy both the palette and WCAG AA — or the semantic-hue rule — were resolved without changing a component):

- **D-1 — `--input` is a control boundary, `--border` is decorative.** `#D4E0DC` on white is `1.36:1` and `#2A3441` on `#151A21` is `1.39:1`, so neither can serve as a field outline. `--border` keeps the brief's values (WCAG 1.4.11 exempts decorative separators); `--input` is derived inside the same petroleum family and clears `3:1` everywhere a control is drawn — light `#66818D`: card `4.13`, background `3.83`, muted `3.52`; dark `#62717E`: card `3.48`, background `3.80`, popover `3.12`.
- **D-2 — `--primary` is a fill; text moves to `--primary-text`.** Dark `--primary` `#19768A` is `5.25:1` against `--primary-foreground` (the fill role) but only `3.33:1` as text on `#151A21`, so it can never be a text colour in dark. `--primary` keeps the brief's fill values; `--primary-text` carries the accent as ink — light `#124559` (`9.63` on background), dark `#4AC3DA` (`9.18` on background, `8.41` on card). Every `text-primary` utility is `text-primary-text`; `text-primary-foreground` and `text-primary-soft-foreground` are untouched.
- **D-3 — dark solid-destructive foreground inverts.** `#F87171` under white is `2.77:1`, so a solid destructive button cannot keep a white label in dark. `--destructive-foreground` is `#0D1014` in dark (`6.89:1` on the fill, `5.80:1` at `hover:bg-destructive/90`) and `#FFFFFF` in light (`6.47:1` on `#B91C1C`). Text/tint uses of `--destructive` keep the bright `#F87171` and pass on their tints (`5.09:1` on `bg-destructive/15`).

**Note — why `--destructive-soft-foreground` is a separate token:** one shared value cannot clear both roles. White on `#B91C1C` is `6.47:1` and `#B91C1C` on `#FEE2E2` is `5.30:1`, while the dark tint pair is `#F87171` on `rgba(248, 113, 113, 0.15)` over `#151A21` = `5.09:1`. `--destructive` is a fill/icon role; text on a destructive tint always comes from a `-foreground` pair.

- **D-4 — `info` ink moves off the accent.** The petroleum accent is `196.9°` (light) / `190.6°` (dark); the old info colour *was* the accent (`0°` apart), so an informational chip was indistinguishable from a primary pill — exactly the collision the owner reported. `--info-foreground` is now indigo: `#5B4BD6` light (`246.9°`, `50°` from the accent; `6.14:1` on the card, `5.22:1` on `#EDEBFB`) and `#A99CF7` dark (`58°`; `7.31:1` on the card, `5.49:1` on its tint).
- **D-5 — dark `success` moves off the teal accent.** `#34D399` is `158.3°`, only `32.6°` from the dark accent — a «موجود» chip read as a theme button. `#22C55E` is `142°` (`48.5°` away, `7.67:1` on the card, `6.04:1` on its tint). Light `#15803D` (`142°`, `55°` away) is unchanged.

**Contrast invariant (WCAG AA, measured on declared values; alpha rows composited over their surface):** normal text >= `4.5:1`, large text & UI borders/icons >= `3:1`, in BOTH light and dark. Never convey status by colour alone (always pair with a text label and/or dot). Contract rows live in `frontend/src/test/tokens-v2.test.ts`; the palette ships with the tightest margins at warning text on `--warning-soft` `4.51:1` (light), `--input` on popover `3.12:1` (dark), `primary-foreground` on `--primary` `5.25:1` (dark) and info ink on its tint `5.22:1` (light) / `5.49:1` (dark).


---

## 3. Typography & RTL Rules (Persian `fa` + English `en`)

- **Font stack:** `Vazirmatn` (Persian primary) + `Inter` / system sans (Latin fallback), `font-display: swap`.
- **Line-height:** `1.65` for Persian RTL body text (`1.5` for LTR), `1.25–1.35` for headings.
- **Tabular numbers:** ALWAYS add `tabular-nums` on prices, stock quantities, order counts, KPI metrics, dates, and pagination numbers.
- **Logical CSS only (Mandatory for RTL):** Use `ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`, `text-start`, `text-end`, `rounded-s-*`, `rounded-e-*`. NEVER use `ml-*`, `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*` for directional layout.
- **LTR Isolation:** Phone numbers, SKUs, order codes, URLs, and raw IDs MUST use `dir="ltr" className="inline-block [unicode-bidi:isolate]"`.
- **Directional Icons:** Chevrons and arrows (`ChevronRight`, `ArrowRight`) must mirror in RTL (`rtl:rotate-180`).

| Role Class | Size | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `text-page-title` | `22px` (`1.375rem`) | `700` | `1.3` | Main screen heading (`Dashboard`, `Orders`, Shop Name) |
| `text-section-title` | `18px` (`1.125rem`) | `600` | `1.35` | Card group titles (`Product Information`, `Popular Products`) |
| `text-card-title` | `15px` (`0.9375rem`) | `600` | `1.4` | Product card name, accordion row title |
| `text-body` | `14px` (`0.875rem`) | `400` | `1.65` | Standard UI copy, descriptions, table values |
| `text-input` | `16px` (`1rem`) | `400` | `1.5` | **Inputs/Selects MUST be 16px** to prevent iOS/WebView auto-zoom |
| `text-label` | `13px` (`0.8125rem`) | `600` | `1.4` | Persistent form field labels above inputs |
| `text-caption` | `12px` (`0.75rem`) | `500` | `1.4` | Breadcrumbs, helper notes, badges, timestamps |
| `text-kpi` | `24px` (`1.5rem`) | `700` | `1.2` | Dashboard metric numbers (`tabular-nums`, `text-primary-text`) |

---

## 4. Layout, Spacing, Radius & Safe-Area

- **Target Viewport:** Mobile-first `360px–430px` (canonical audit width: `375×812`), max desktop wrapper `max-w-md mx-auto` for Storefront/MiniApp or `max-w-3xl` for Merchant wide screens. Zero horizontal overflow (`scrollWidth <= clientWidth`).
- **4px/8px Spacing Rhythm:**
  - Page horizontal gutter: `px-4` (`16px`)
  - Outer gap between major cards/sections: `space-y-4` (`16px`)
  - Inner card padding: `p-4` (`16px`)
  - Form field vertical stack: `space-y-3.5` (`14px`) or `space-y-4` (`16px`)
  - Label-to-input gap: `mb-1.5` (`6px`)
  - Adjacent touch controls gap: `>= gap-2` (`8px`)
- **Radius Tokens:**
  - `--radius-card`: `16px` (`rounded-card`) — Outer cards, KPI tiles, modal sheets
  - `--radius-control`: `12px` (`rounded-control`) — Buttons, inputs, selects, segmented container, dropzones
  - `--radius-badge`: `8px` (`rounded-badge`) — Status pills, active segmented tab, thumbnails
  - `--radius-full`: `9999px` (`rounded-full`) — Online status dots, notification counters
- **Touch Targets (CRITICAL):** Every clickable button, tab, icon button, and row toggle MUST have minimum `44×44px` hit area (`min-h-11 min-w-11` or padded hit box).
- **Fixed Bars & Safe Area:**
  - Single source of truth: the `--app-safe-top|bottom|left|right` custom properties on `:root` (`tokens.css`), each `calc(var(--tg-safe-<edge>, env(safe-area-inset-<edge>, 0px)) + var(--tg-content-safe-<edge>, 0px))`. `telegram.ts` mirrors `WebApp.safeAreaInset` + `WebApp.contentSafeAreaInset` into the `--tg-*` properties on `documentElement` only while `isFullscreen === true` and removes them otherwise, so compact/desktop clients fall back to the browser `env()` value (0px) — no `0px` is ever written, so the fallback chain keeps working.
  - Helpers: `.safe-top` (`padding-top: var(--app-safe-top)`), `.safe-bottom` (`padding-bottom: max(0.5rem, var(--app-safe-bottom))`), `.safe-x` (`padding-inline-start/end: var(--app-safe-left/right)`). The `max(…)` floors are part of the contract: never replace them with the bare token.
  - Top App Bar: `h-14` (`56px`) in compact/desktop; under Full Screen the bar grows to `calc(3.5rem + var(--app-safe-top))` so the bar background still reaches the top edge while every control clears Telegram's floating close/menu buttons. `sticky top-0`, `bg-card border-b border-border`.
  - Bottom Navigation / Sticky Action Bar: `pb-[max(0.75rem,var(--app-safe-bottom))]` (`max(0.5rem, …)` for the action bar), max 4–5 items with icon + label. Main scroll area MUST reserve matching bottom padding (`pb-24`) so the last card is never obscured.
  - Overlays (`ModalDialog`, `BottomSheet`, `Sheet`, `LightboxImage`) pad from the same tokens: top `var(--app-safe-top)` (a `max()` floor is used only where the element already had that padding — `ModalDialog` `max(1rem, …)`, lightbox header `max(0.25rem, …)` — so zero inset reproduces today's spacing byte-for-byte), bottom `max(1.5rem, var(--app-safe-bottom))` for dialogs and `max(0.5rem|0.75rem, var(--app-safe-bottom))` for sheets, and every close button sits at `top-[calc(0.75rem + var(--app-safe-top))]`.
  - Use `min-h-dvh`, never `100vh`.
  - Regression gates: `scripts/fullscreen-safe-area-probe.mjs` (Playwright, `--mode fullscreen` asserts no control or text starts above `y=90px`; `--mode zero` asserts no phantom padding) and `src/test/telegram-safe-area.test.ts`.

---

## 5. Locked Z-Index Scale & Stacking Context Rules

Never invent arbitrary `z-[999]` values. Use ONLY this scale:

| Layer | Class | Usage |
| :--- | :--- | :--- |
| Card Isolation | `isolate` | Root `<article>` of every interactive card |
| Card Stretched Link | `z-10` | Full-card `<Link className="absolute inset-0 z-10">` (media & badges get `pointer-events-none`) |
| Card Action Slot | `z-20` | Interactive buttons/steppers inside a card (contained by `isolate`) |
| Sticky Chrome | `z-30` | Top app bar, sticky category bar, bottom navigation, sticky checkout CTA |
| Overlays / Sheets | `z-40` | Popovers, dropdowns, filter sheets, drawers |
| Modals / Dialogs | `z-50` | Confirmation dialogs, toasts |

---

## 6. Canonical Component Patterns (`shadcn/ui` + `cva`)

Always build from `frontend/src/components/ui/` primitives (`Button`, `Input`, `Badge`, `Card`, `Tabs`, `Sheet`, `Accordion`, `Dialog`). Extend `cva` variants instead of writing one-off styles.

1. **Merchant Top Bar:** `h-14 bg-card border-b border-border px-4 flex items-center justify-between` — Start: `36×36` avatar (`rounded-lg`) with green status dot + Name (`14px semibold`) & role (`12px muted`). End: Search icon button + Menu/Drawer trigger (`44×44` each).
2. **Page Header + Breadcrumb:** `text-page-title` + single-line breadcrumb underneath (`Dashboard ▸ Section ▸ Active` with active leaf in `text-primary-text font-medium`).
3. **Segmented Filter Tabs (with Counts):** Outer pill container (`rounded-control border border-border bg-card p-1`), horizontal scroll if >3 items on `360px` with `no-scrollbar`. Active tab: `bg-primary-soft text-primary-soft-foreground rounded-control font-semibold`.
4. **Action Toolbar:** Full-width search input (`h-11 rounded-control`) + action row (`Filter` outline btn, optional secondary btn, `Primary +` CTA btn).
5. **Mobile Accordion Data List (Merchant Orders / Products / Customers):**
   - Outer card (`rounded-card border border-border bg-card overflow-hidden`).
   - Header bar (`bg-muted px-3 py-2.5 text-xs font-semibold flex justify-between`).
   - Row summary (`px-3 py-3 border-b border-border flex items-center gap-3`): optional checkbox + `40×40` `rounded-lg` thumbnail (`bg-muted`) + accent ID (`text-xs text-primary-text tabular-nums`) stacked over title (`text-card-title truncate`) + end chevron toggle (`size-9 rounded-lg bg-muted`).
   - Expanded body: clean 2-column key-value list (`grid-cols-[88px_1fr] gap-y-2.5 text-body`), status `Badge`, and inline icon actions (View / Edit / Delete, each `min-h-11 min-w-11` or clear touch spacing).
   - Footer pagination: `1–10 of N` (`tabular-nums`) + Prev/Next outline icon buttons.
6. **KPI Grid (Merchant Dashboard):** `grid-cols-2 gap-3`. Each card: `rounded-card border border-border bg-card p-4`, top label + subtle `ArrowUpRight`, big `text-kpi text-primary-text`, bottom trend (`text-xs font-medium` green/red + muted comparison period).
7. **Form Section Cards (Add/Edit Product, Profile, Checkout):**
   - Grouped into white/dark cards (`rounded-card border border-border bg-card p-4 space-y-4`).
   - Every input MUST have a persistent `<Label>` above it (never placeholder-only). Validation errors render inline directly below the input via `aria-describedby`.
   - Image uploader grid (`grid-cols-3 gap-3`): `aspect-square rounded-control border border-dashed border-primary bg-primary-soft/60` with image icon + caption.
   - Bottom sticky or grouped action row: `Discard` (`variant="outline"`) + `Save` (`variant="default"`).
8. **Storefront Product Card (Saleor Minimalism + Unified Tokens):**
   - `<article className="relative isolate rounded-card border border-border bg-card overflow-hidden flex flex-col">`.
   - Media container: `aspect-square w-full bg-muted overflow-hidden pointer-events-none`, image `object-cover size-full`, stock badge `pointer-events-none`. *(Wave-2 amendment, owner decision 2026-12-03: the 4/3 mat with `object-contain` left visible side bars on a 375 px viewport and shrank the product; the card is now an edge-to-edge square cover tile and there is no empty bar on either side. This supersedes the wave-1 4:3 note. `docs/ui-reference/templates/product-card.ref.tsx` keeps its Saleor 4/5 sample for reference only — code follows this line.)*
   - Stretched `<Link className="absolute inset-0 z-10 rounded-card">` for full-card tap reliability.
   - Info footer (`p-3 space-y-1.5`): max 2-line title (`line-clamp-2 text-card-title`), price (`font-bold tabular-nums`), and action button/stepper wrapped in `relative z-20`.
   - Product detail (PDP) gallery: the full-width grey `h-[260px]` mat is replaced by one centred square frame — `w-full max-w-[260px] aspect-square mx-auto overflow-hidden rounded-card` with the image `size-full object-cover`; swipe, `touch-pan-y` and keyboard handlers stay, and tapping the frame opens the lightbox. The lightbox itself stays `object-contain` so zoom and pan never crop. (Same owner decision, 2026-12-03.)

9. **Icons (v0.3.0-b3, phase 3a):** Import only from `@/shared/ui/icons`. Locally vendored coolicons v5.5.0 line/regular paths replace Lucide (superseding §1's earlier icon-package guidance). Keep existing component names, 1.75 default stroke, currentColor, and call-site RTL mirroring; see `icon-migration.md` and the icons README for provenance and addition rules.

---

## 7. Motion & Performance Budget

- **Animations:** Animate ONLY `transform` and `opacity` (`150ms` press/hover, `250ms` sheet/accordion). Respect `prefers-reduced-motion: reduce`. Active press feedback: `active:scale-[0.98] transition-transform duration-150`.
- - **Bundle Budget (Hard Gate):** Total JS <= `478.12 kB` gzip (`489,596 B`), Entry JS <= `126.95 kB` gzip (`130,000 B`), CSS <= `12.70 kB` gzip (`13,000 B`). **Raise, 2026-12-21 (v0.9.0 PR-2, ADR-0027):** total JS `474,000 → 482,132 B` (+`8,132 B`), set to the final production measurement `481,302 B` on `83` files; the explicit ceiling remains `482,132 B`, leaving `830 B` headroom (within the requested maximum of `1,500 B`). The measured total exceeded the former ceiling by `7,302 B`. Entry measures `129,357 B` (`643 B` under its unchanged `130,000 B` ceiling) and CSS measures `11,160 B` (`1,840 B` under its unchanged `13,000 B` ceiling); neither ceiling moves. **Raise, v0.10.0 PR-2 (ADR-0028):** total JS `482,132 → 489,596 B` (+`7,464 B`). The observed v0.10.0 PR-2 production build measures `488,370 B` across `86` emitted JS files; the explicit ceiling remains `489,596 B`, leaving `1,226 B` headroom. Entry measures `129,922 B` (`78 B` under its unchanged `130,000 B` ceiling) and CSS `11,184 B` (`1,816 B` under its unchanged `13,000 B` ceiling); neither ceiling moves. Per-chunk gzip -9 bytes can vary by build, so this aggregate is the synchronized baseline. **Superseding PR-2 exception:** notwithstanding contract §7's checker prohibition, ADR-0028 explicitly authorizes synchronizing `frontend/scripts/check-bundle-budget.mjs` and its pinned unit test to the final measured total and 489,596 B ceiling for this wave only. **Superseding PR-2 exception:** notwithstanding contract §7's checker prohibition, this ADR-0027 explicitly authorizes synchronizing `frontend/scripts/check-bundle-budget.mjs` and its pinned unit test to the final measured ceiling. **Raise, 2026-12-19 (v0.8.2 focused fix pack, ADR-0026):** total JS `472,275 → 474,000 B` (+`1,725 B`, +0.37 %), once, after the final measurement and inside the wave's §3 allowance (≤ `+2,500 B`, measured): the v0.8.1 tree measures `471,538 B` and the final tree `473,035 B` on `80` files (`760 B` over the previous cap). Cap = `Math.min(474,000, measured + ≤1,000 B)` = `474,000 B` — the `474,000 B` wall binds (`473,035 + 1,000 = 474,035`), leaving `965 B` headroom. The growth is the mandatory behaviour of the wave spread over lazy chunks (`ProductImageFrame` `+626 B`, `QuickOrderTable` `+561 B`, `cart` `+295 B`, the rest in existing chunks and the caption decoder); no chunk was reshuffled to hide bytes and no feature was cut. Entry did **not** move its ceiling (`129,132 B` measured, `868 B` headroom) and CSS did **not** move (`11,160 B` measured). **Raise, 2026-12-17 (v0.8.0 RBAC, PR-2, ADR-0025):** total JS `459,309 → 472,275 B` (+`12,966 B`, +2.82 %), once, after the final measurement and inside the wave's §3 allowance (`Math.min(474,000, measured + ≤1,000 B)`): the branch point measures `458,326 B` and the final tree `471,275 B` on `79` files, of which `+10,727 B` are the three new lazy chunks (`StaffSectionBody` `4,695 B`, `i18n-v080-staff` `3,702 B`, `InviteAcceptPage` `2,330 B`, all `gzip -9`), `+1,053 B` the entry chunk (`128,997 B`, inside the `130,000 B` ceiling — the permission hook, the `^inv_` deep-link branch, the no-access panel) and the remaining ≈`1,169 B` the permission predicates inside merchant chunks that already existed. CSS did **not** move (`11,029 B`): the wave added no stylesheet. The ceiling was re-derived from the final build by the same rule after the owner-only `ownerLocked` review fix shifted the measurement by `+88 B` total / `−6 B` entry. Entry did not move its ceiling. **Raise, 2026-12-17 (ui-light-mode Phase 2, ADR-0024):** total JS `458,000 → 459,309 B` (+`1,309 B`, +0.29 %), once, after the final measurement and by the contract's §7 allowance (`Math.min(460,000, measured + ≤1,000 B)`): Phase 1's light-mode engine branch left the tree at `458,354 B` and the Phase 2 typography/spacing/radius sweep lands `458,309 B` on `76` files. The raise buys the runtime derivation of the three light surfaces (`--background` ≈ `#EDF5EE`/`#F3F3F3`, `--card`/`--popover` `#FFFFFF`, `--border` 1.214:1), which is eager by necessity and already branch-coded — no chunk was reshuffled to hide bytes. Entry and CSS did not move (`127,957 B` and `10,949 B` measured; CSS went **down** 13 B). Hard wall: `460,000 B`, never exceeded. **Raise, 2026-12-16 (v0.7.0 PR-2, ADR-0023):** total JS `449,000 → 458,000 B` (+`9,000 B`, +2.00 %), once, after the final measurement and by the owner's rule (`≤ 1,000 B` headroom): the frontend-only product-variant wave measures `457,309 B` on `76` files against a `447,821 B` / `73`-file baseline at `03fe13f` — the new lazy variant panel (`4,248 B`), its lazy bilingual copy bundle (`2,683 B`), the extracted `(productId, variantId)` cart-store chunk (`1,149 B`) and the route-chunk wiring (`+678 B` net after shrink). Entry and CSS did not move (`127,550 B` and `10,933 B` measured). **Raise, 2026-12-14 (v0.4.0 QA sweep, ADR-0021):** total JS `438,000 → 449,000 B` (+`11,000 B`, +2.51 %), once, after the final measurement and by the owner's rule (`≤ 1,000 B` headroom, not the `2,048 B` reserve method): the five merged frontend lanes left `447,391 B` on `74` files and consolidation measures `448,153 B`, of which ≈`5,016 B` is the four lazily-loaded bilingual copy bundles (`i18n-v070-storefront` `968 B`, `i18n-v070-merchant-a` `976 B`, the `channel-copy` merchant-b module `3,072 B`, the theme picker inlined at ≈`0 B`) — the price of keeping the new strings out of the frozen `130,000 B` entry. Pruning `14` dead or shadowed leaves (ADR-0021 §D1) reclaimed `494` raw bytes and ≈`0` gzip bytes; merging the four copy loaders into one module measured `−577 B` total but `+2–3 kB` per route, so it was rejected (§D2). Entry and CSS ceilings did not move (`128,497 B` and `10,849 B` measured). **Raise, 2026-12-14 (v0.6.0):** total JS `404,000 → 438,000 B` (+`34,000 B`, +8.42 %) and CSS `10,496 → 13,000 B` (+`2,504 B`, +23.86 %), both once, both after the final measurement and both by the ADR-0009 §2.10 method (measurement rounded up plus a `2,048 B` reserve). The five simultaneous feature families — wishlist, colorblind-safe palette, digital delivery, back-in-stock/low-stock alerts and campaigns — added **435,813 B** total JS on 70 files against the `402,612 B` branch point (+`33,201 B`, of which the lazy campaign page is `22,074 B`) and **10,373 B** CSS (the colorblind blocks, the four-tab storefront bar, the wishlist and digital/campaign panels). **Entry did not move:** it is still enforced at `130,000 B` and measures `127,956 B` (`2,044 B` headroom) — every new surface is a lazy chunk and the lanes paid their own entry bytes back by lazifying the onboarding page. `AGENTS.md` still quotes the older ceilings on purpose; this script and this section are the authority. Rollback trigger: the next wave over `438,000 B` reclaims before raising, and the entry ceiling never moves. Owner approval and the per-chunk attribution: `docs/decisions/ADR-0019-total-js-budget-v060.md`. **Raise, 2026-12-12 (v0.4.0):** total JS `378,000 → 404,000 B` (+`26,000 B`, +6.88 %: the merchant order/warehouse surfaces — filters, atomic bulk status, quick table, tracking import — and the channel ↔ shop sync surfaces — drafts inbox, connect/publish panels, caption sync — plus their bilingual copy chunk). The wave's final tree measures **401,702 B** total JS (baseline `origin/main` measured `375,867 B` on the same toolchain), so the cap keeps a **2,298 B** reserve by the ADR-0009 §2.10 method; **entry and CSS did not move** — entry is enforced at `130,000 B` and measures `129,976 B` (24 B headroom, no eager page code was added), CSS measures `9,949 B` (547 B headroom). Rollback trigger: the next wave over `404,000 B` reclaims before raising, and the entry ceiling never moves. Owner approval and per-chunk attribution: `docs/decisions/ADR-0018-total-js-budget-v040.md`. **Raise, 2026-12-11 (v0.3.5-a):** total JS `372,000 → 378,000 B` (+`6,000 B`, +1.61 %: the 10 kB lazy Iran province/city dataset `3,354 B`, the searchable combobox and web-mode storefront UI, and the print-document download ladder). The wave's final tree measures **375,867 B** total JS, so the cap keeps a **2,133 B** reserve; **entry and CSS did not move** — entry stays enforced at `130,000 B` and measures `129,839 B` (the eight print-document error leaves moved out of the eager bundles into the lazy `i18n-v035a` bundle), CSS measures `9,848 B`. Rollback trigger: a future wave over `378,000 B` trims a surface before raising again — the entry ceiling never moves. Rationale: `docs/decisions/ADR-0016-total-js-budget-v035a.md`. **Raise, 2026-12-10 (v0.3.0-c):** total JS `352,000 → 372,000 B` and CSS `9,728 → 10,496 B` (entry untouched at `130,000 B` — it still carries no page code and keeps its `703 B` headroom). The wave adds five surfaces with per-surface ceilings, not entitlements: order filter sheet `3,600 B`, bulk selection bar + status dialog `2,600 B`, invoice/label print document + stylesheet `4,200 B`, coupon UI (tag select, discounted switch, card badges) `1,300 B`, shared plumbing `3,400 B` — `15,100 B` allocated against a `6,741 B` reserve at the branch point's `350,159 B` total. Stop line: if the merged tree exceeds `372,000 B` / `10,496 B` / `130,000 B`, cut a surface — never raise a ceiling inside the wave. Rationale and alternatives: `docs/decisions/ADR-0014-v030c-bundle-budget.md`. **Raise, 2026-12-10 (v0.3.0-b7):** total JS `349,000 → 352,000 B` (entry and CSS untouched). The wave's final tree measures **350,159 B** total JS, **129,297 B** entry and **9,510 B** CSS under `gzip -9`; b6 left only a **2,044 B** reserve and the runtime bot-identity module, the merchant share card and the stock-history surface cost **beyond** it, so the cap is that measurement plus a **1,841 B reserve** by the ADR-0009 §2.10 method. Rationale and alternatives: `docs/decisions/ADR-0013-b7-budget-and-share-stock-history.md`. **Raise, 2026-12-10 (v0.3.0-b6):** total JS `346,000 → 349,000 B` (entry and CSS untouched). The wave's final tree measures **346,956 B** total JS, **128,508 B** entry and **9,305 B** CSS under `gzip -9`; b4 left only a **638 B** reserve and the Full Screen safe-area layer plus the audit wave-2 fixes and five quick wins cost **1,594 B**, so the cap is that measurement plus a **2,044 B reserve** by the ADR-0009 §2.10 method. Rationale and alternatives: `docs/decisions/ADR-0012-b6-fullscreen-safe-area-and-budget.md`. **Raise, 2026-12-09 (v0.3.0-b4):** total JS `329,000 → 346,000 B` and entry `128,000 → 130,000 B`, owner-approved for the coupon system (merchant «کدهای تخفیف» tab + form sheet, cart coupon box, coupon row in both order-detail pages); the final tree measures **342,920 B** total JS (**+15.8 kB** over the b3 tree), **127,623 B** entry and **9,085 B** CSS under `gzip -9`, so total keeps a **3,080 B reserve** and entry a **2,377 B reserve** — the ADR-0009 §2.10 method (measurement rounded up plus reserve, never a round number); CSS still has 643 B headroom and does not move. **Raise, 2026-12-08 (v0.3.0-b2):** total JS `320,000 → 329,000 B` (entry and CSS untouched). The wave's final tree measured **325,883 B** total JS, **125,363 B** entry and **9,052 B** CSS under `gzip -9`, so 320,000 B was exceeded by 5,883 B purely by shipped features (typed spec table with multi-select, pointer reorder, prepared-post dialog, channel publishing, discount badges); the cap is that measurement plus a **3,117 B reserve**, exactly the ADR-0009 §2.10 method, and entry/CSS keep their previous ceilings because both still pass with headroom (2,637 B / 676 B). History and per-surface caps stay in `docs/decisions/ADR-0007-v0.3.x-bundle-budget-and-lazy-loading.md`. **Raise, 2026-12-07 (v0.3.0-a1):** total JS `307,200 → 320,000 B` and CSS `8,960 → 9,728 B` (entry untouched), approved by the repository owner for the four catalog surfaces — nested categories, the product spec sheet, the primary-image affordance and the shop low-stock threshold. Measured headroom on the raise's branch point was 2,631 B (total) and 104 B (CSS) against a 304,569 B / 8,856 B tree, so the four surfaces could not pay for themselves; per-surface caps, the unallocated reserve and the stop line are in `docs/decisions/ADR-0007-v0.3.x-bundle-budget-and-lazy-loading.md`. **CSS raise, 2026-12-05 (Wave 9):** `8,704 → 8,960 B` (+256 B, owner-approved cap 9,472 B) — the shared filter toolbar, `--popover` sort menu and discount markup measured 48 B over the old ceiling; entry and total JS ceilings did not move. Tree-shake `lucide-react` and Radix primitives; never import entire icon packs. The temporary migration ceiling is retired: the legacy v0.2.5 stylesheet is deleted and `tokens.css` is the only stylesheet that declares design tokens (Chunk 5).
  - **375 px Visual-Audit Gate (v0.4.0, `pnpm --dir frontend audit:v040`):** the eight `v040-*` scenarios in `frontend/scripts/audit-fixtures/` are no longer orphaned — this one command builds the matrix **36 runs = 8 fixtures × 4 modes (`fa-light`, `fa-dark`, `en-light`, `en-dark`) + the `fa-contrast`/`en-contrast` pass on the two routes that own a theme surface** (shop settings, PDP), at the canonical `375×812` viewport and `DSF 2`. Prerequisites on a clean clone: `pnpm install`, `pnpm build` (it audits the built `dist`, never the dev server), and a Playwright Chromium reachable through `scripts/lib/audit-playwright.mjs` (probed in this order: `$PLAYWRIGHT_MODULE`, a bare `playwright` install, the `npx` cache, a global `node_modules`); it starts its own `vite preview` on `127.0.0.1:4179` (`--no-serve` to forbid that, `--base-url` to point at a running origin). It **fails (exit 1) on any FAIL row in any mode** and prints a per-fixture summary table (`fixture | route | modes | fail-modes | fail-rows | status`); exit 2 means setup failed (no `dist`, no server, no Playwright). Artifacts land in `docs/evidence/v040-audit/`: one montage per page group, one top-level `contact-sheet.png`, and `summary.json`. The fixture → route mapping and the exception list live in `scripts/ui-audit-v040.mjs` — a geometric violation is only ever accepted as an entry of `EXCEPTIONS` (fixture + check + selector substring, with stale-entry detection), never by skipping a control silently. Why it exists: the QA review found the fixtures wired to no command and no `package.json` script, so §4.1's 44 px rule had no executable evidence (`docs/requests/2026-12-14-qasec-review.md` §B2).
  - **Total JS raise, 2026-12-05 (Wave 7):** `285 kB → 300 kB` (`291,840 → 307,200 B`), approved by the repository owner. Why: the sum over every lazy chunk was exhausted (768 B of headroom on a 291,072 B build) while the entry chunk still had ~15 kB free and CSS ~174 B, and Wave 8 was already queued; the alternative was to keep shrinking lazy pages that are already consolidated. **Entry and CSS ceilings did not move** — they stay at `125 kB` / `8.5 kB` and are still enforced per artifact, so a regression in the eagerly-loaded path cannot hide behind the wider total. Rationale, alternatives and the measurement are in `docs/decisions/ADR-0006-total-js-ceiling-300kib.md`; the constant and its pinned test move together.

---

## 8. v0.9.0 UX Heuristics — Enforced in PR-2

1. **Tesler's Law & Smart Defaults:** Variant creation defaults to inheriting the product price (`price: null`). Keep custom price collapsed/hidden until the merchant explicitly overrides inheritance.
2. **Cognitive Load & Common Region:** Open variant-scoped digital delivery and code pools in a dedicated lazy sheet/panel for each variant. Never place them in deeply nested inline forms in the product editor.
3. **Von Restorff & Selective Attention:** Each sheet/view has one primary CTA. Show expired staff (`isAccessExpired`) with a distinct semantic badge and a non-color icon, plus an inline **Extend access** action.
4. **Chunking & Postel's Law:** Render card numbers as four groups of four (`dir="ltr"`). Numeric, card-number, and duration inputs accept Persian/Arabic digits, spaces, and dashes; normalize them before submission.
5. **Peak-End Rule:** Give explicit confirmation feedback for bulk variant creation (count), code-pool upload (count), and staff access renewal.

**PR-2 superseding exception (ADR-0027):** For PR-2 only, ADR-0027 supersedes the owner-locked request's older `measured + ≤1,000 B` line at `docs/requests/v0.9.0-variants-digital-rbac-expiry.md:172`; it authorizes synchronizing `frontend/scripts/check-bundle-budget.mjs` and its pinned unit test to the final measured total of `481,302 B` and ceiling of `482,132 B` (`830 B` headroom). The request and protected contract files remain unchanged.

### Post-v0.9.0 backlog — Not implemented in PR-2

- **Dashboard onboarding checklist for empty shops** (Paradox of the Active User / Zeigarnik / Goal-Gradient).
- **Optimistic UI for low-risk cart/wishlist mutations**, targeting the Doherty Threshold (< 400 ms).