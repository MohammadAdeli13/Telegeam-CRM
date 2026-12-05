# Telegram CRM & Mini App — Numerical Design Spec (v1.0)

Single source of truth for all UI/UX work across **Storefront (Customer)** and **Merchant Panel (Admin)**.
Synthesized from: Mobile E-Commerce Dashboard Kit (Light + Dark) + Saleor Storefront Token & Primitive Architecture.

---

## 1. Visual Identity & Brand Influence Policy

- **Shell stays neutral.** Page background, cards, borders, muted panels, and body text MUST remain neutral graphite.
- **Spend the petroleum-teal accent only on Tier-1 moments.** The accent has two roles (D-2 in §2): `--primary` is a **fill**, `--primary-text` is **ink**.
  1. Primary CTAs (`New Product +`, `Save Changes`, `Add to Cart`, `Checkout`) — `bg-primary text-primary-foreground`
  2. Active segmented tab / active breadcrumb leaf / clickable record IDs (e.g. `#A-1042`) — `text-primary-text`
  3. Primary KPI figures (`text-kpi text-primary-text`) & `:focus-visible` rings (`ring`)
- **Zero purple/violet defaults** unless explicitly requested.
- **No hardcoded colors in components:** Never use hex (`#...`), `rgb()`, `hsl()`, `oklch()`, or literal `text-white` / `bg-black` / `text-black` in TSX. Always use semantic token classes (`bg-background`, `text-foreground`, `bg-primary text-primary-foreground`, etc.).
- **Zero emojis as UI icons:** Use `lucide-react` SVG icons only, uniform `strokeWidth={1.75}`, sizes `16px` (`size-4`), `20px` (`size-5`), `24px` (`size-6`).

---

## 2. Color Tokens & Native Chrome Sync

**Palette: Graphite-Petroleum.** Cool graphite surfaces with a petroleum-teal accent. Tokens live in `frontend/src/styles/tokens.css` and map to Tailwind semantic utilities; that stylesheet is the only file allowed to carry colour literals.

The palette is **sovereign** (D-C5-10): no `--tg-theme-*` binding exists, and `ThemeProvider` calls `themeParams.bindCssVars()` nowhere. Telegram's `colorScheme` is only the *initial* default; a manual light/dark toggle must produce exactly these values on any client. `syncTelegramChromeColors()` pushes `--card` (header) and `--background` (canvas) to `setHeaderColor`/`setBackgroundColor`.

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
| `--success-foreground` | `#15803D` | `#34D399` | Status pill text & positive trend (`+10.6%`) |
| `--success-soft` | `#DCFCE7` | `rgba(52, 211, 153, 0.14)` | Status pill bg (Available / Paid / Confirmed) |
| `--warning-foreground` | `#B45309` | `#FBBF24` | Status pill text (Pending / Low stock) |
| `--warning-soft` | `#FEF3C7` | `rgba(251, 191, 36, 0.15)` | Status pill bg |
| `--info-foreground` | `#124559` | `#60BBE0` | Informational text/icons on `--info-soft` |
| `--info-soft` | `#E0EDF2` | `rgba(96, 187, 224, 0.16)` | Informational banner / info chip tint |
| `--destructive` | `#B91C1C` | `#F87171` | Solid destructive fills (delete buttons), plus icon and border strokes (non-text, `>= 3:1`). NOT for error/negative text — see `--destructive-soft-foreground` |
| `--destructive-foreground` | `#FFFFFF` | `#0D1014` | Text/icons on a solid `--destructive` fill — **inverted in dark** (D-3) |
| `--destructive-soft` | `#FEE2E2` | `rgba(248, 113, 113, 0.15)` | Destructive badge / error banner tint |
| `--destructive-soft-foreground` | `#B91C1C` | `#F87171` | Text/icons ON a `--destructive-soft` tint (error text, negative trend `-1.5%`, destructive badge label) |

**Three deliberate derivations** (contract: `docs/requests/theme-graphite-petroleum.md` §2; the three raw-brief values that could not satisfy both the palette and WCAG AA were resolved without changing a surface, a text colour, or a component):

- **D-1 — `--input` is a control boundary, `--border` is decorative.** `#D4E0DC` on white is `1.36:1` and `#2A3441` on `#151A21` is `1.39:1`, so neither can serve as a field outline. `--border` keeps the brief's values (WCAG 1.4.11 exempts decorative separators); `--input` is derived inside the same petroleum family and clears `3:1` everywhere a control is drawn — light `#66818D`: card `4.13`, background `3.83`, muted `3.52`; dark `#62717E`: card `3.48`, background `3.80`, popover `3.12`.
- **D-2 — `--primary` is a fill; text moves to `--primary-text`.** Dark `--primary` `#19768A` is `5.25:1` against `--primary-foreground` (the fill role) but only `3.33:1` as text on `#151A21`, so it can never be a text colour in dark. `--primary` keeps the brief's fill values; `--primary-text` carries the accent as ink — light `#124559` (`9.63` on background), dark `#4AC3DA` (`9.18` on background, `8.41` on card). Every `text-primary` utility is `text-primary-text`; `text-primary-foreground` and `text-primary-soft-foreground` are untouched.
- **D-3 — dark solid-destructive foreground inverts.** `#F87171` under white is `2.77:1`, so a solid destructive button cannot keep a white label in dark. `--destructive-foreground` is `#0D1014` in dark (`6.89:1` on the fill, `5.80:1` at `hover:bg-destructive/90`) and `#FFFFFF` in light (`6.47:1` on `#B91C1C`). Text/tint uses of `--destructive` keep the bright `#F87171` and pass on their tints (`5.09:1` on `bg-destructive/15`).

**Note — why `--destructive-soft-foreground` is a separate token:** one shared value cannot clear both roles. White on `#B91C1C` is `6.47:1` and `#B91C1C` on `#FEE2E2` is `5.30:1`, while the dark tint pair is `#F87171` on `rgba(248, 113, 113, 0.15)` over `#151A21` = `5.09:1`. `--destructive` is a fill/icon role; text on a destructive tint always comes from a `-foreground` pair.

**Contrast Invariant (WCAG AA, measured on declared values; alpha rows composited over their surface):** normal text >= `4.5:1`, large text & UI borders/icons >= `3:1`, in BOTH light and dark. Never convey status by color alone (always pair with text label or icon). Contract rows live in `frontend/src/test/tokens-v2.test.ts`; the palette ships with the tightest margins at warning text on `--warning-soft` `4.51:1` (light) and success text on `--success-soft` `4.57:1` (light), `--input` on popover `3.12:1` (dark), and `primary-foreground` on `--primary` `5.25:1` (dark).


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
  - Top App Bar: `h-14` (`56px`), `sticky top-0`, `bg-card border-b border-border`.
  - Bottom Navigation / Sticky Action Bar: `pb-[max(0.75rem,env(safe-area-inset-bottom))]`, max 4–5 items with icon + label. Main scroll area MUST reserve matching bottom padding (`pb-24`) so the last card is never obscured.
  - Use `min-h-dvh`, never `100vh`.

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

---

## 7. Motion & Performance Budget

- **Animations:** Animate ONLY `transform` and `opacity` (`150ms` press/hover, `250ms` sheet/accordion). Respect `prefers-reduced-motion: reduce`. Active press feedback: `active:scale-[0.98] transition-transform duration-150`.
- **Bundle Budget (Hard Gate):** Total JS <= `300 kB` gzip (`307,200 B`), Entry JS <= `125 kB` gzip (`128,000 B`), CSS <= `8.5 kB` gzip (`8,704 B`). Tree-shake `lucide-react` and Radix primitives; never import entire icon packs. The temporary migration ceiling is retired: the legacy v0.2.5 stylesheet is deleted and `tokens.css` is the only stylesheet that declares design tokens (Chunk 5).
  - **Total JS raise, 2026-12-05 (Wave 7):** `285 kB → 300 kB` (`291,840 → 307,200 B`), approved by the repository owner. Why: the sum over every lazy chunk was exhausted (768 B of headroom on a 291,072 B build) while the entry chunk still had ~15 kB free and CSS ~174 B, and Wave 8 was already queued; the alternative was to keep shrinking lazy pages that are already consolidated. **Entry and CSS ceilings did not move** — they stay at `125 kB` / `8.5 kB` and are still enforced per artifact, so a regression in the eagerly-loaded path cannot hide behind the wider total. Rationale, alternatives and the measurement are in `docs/decisions/ADR-0006-total-js-ceiling-300kib.md`; the constant and its pinned test move together.
