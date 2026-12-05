# Telegram CRM & Mini App — Numerical Design Spec (v1.0)

Single source of truth for all UI/UX work across **Storefront (Customer)** and **Merchant Panel (Admin)**.
Synthesized from: Mobile E-Commerce Dashboard Kit (Light + Dark) + Saleor Storefront Token & Primitive Architecture.

---

## 1. Visual Identity & Brand Influence Policy

- **Shell stays neutral.** Page background, cards, borders, muted panels, and body text MUST remain neutral.
- **Spend brand blue (`--primary`) only on Tier-1 moments:**
  1. Primary CTAs (`New Product +`, `Save Changes`, `Add to Cart`, `Checkout`)
  2. Active segmented tab / active breadcrumb leaf / clickable record IDs (`#021231`)
  3. Primary KPI figures & focus-visible rings
- **Zero purple/violet defaults** unless explicitly requested.
- **No hardcoded colors in components:** Never use hex (`#...`), `rgb()`, `hsl()`, `oklch()`, or literal `text-white` / `bg-black` / `text-black` in TSX. Always use semantic token classes (`bg-background`, `text-foreground`, `bg-primary text-primary-foreground`, etc.).
- **Zero emojis as UI icons:** Use `lucide-react` SVG icons only, uniform `strokeWidth={1.75}`, sizes `16px` (`size-4`), `20px` (`size-5`), `24px` (`size-6`).

---

## 2. Color Tokens & Telegram WebApp Bridge

Tokens live in `frontend/src/styles/tokens.css` and map to Tailwind semantic utilities.
When running inside Telegram WebView, `--tg-theme-*` values MAY override surface/button tokens via fallback (`var(--tg-theme-bg-color, ...)`), while preserving guaranteed contrast pairs.

| Semantic Token | Light Mode (Default) | Dark Mode (`.dark`) | Usage |
| :--- | :--- | :--- | :--- |
| `--background` | `#F6F6F7` | `#111113` | Main page canvas |
| `--foreground` | `#141416` | `#F4F4F5` | Primary headings & body text |
| `--card` | `#FFFFFF` | `#1A1A1E` | Elevated cards, form sections, top app bar |
| `--card-foreground` | `#141416` | `#F4F4F5` | Text inside cards |
| `--muted` | `#F1F2F4` | `#242429` | Table headers, secondary chips, disabled inputs, thumbnail boxes |
| `--muted-foreground` | `#59606E` | `#A1A1AA` | Subtitles, breadcrumbs, field captions, metadata labels |
| `--primary` | `#1A73E8` | `#257AFD` | Primary buttons, active tab text, record IDs, KPI numbers |
| `--primary-foreground` | `#FFFFFF` | `#FFFFFF` | Text/icons on `--primary` |
| `--primary-soft` | `#E3F0FF` | `#1C2E4A` | Active segmented tab pill bg, image dropzone tint |
| `--primary-soft-foreground` | `#1558B0` | `#93C5FD` | Text/icons on `--primary-soft` |
| `--border` | `#E4E5E9` | `#2D2D33` | Card borders (`1px`), dividers, outline buttons |
| `--input` | `#7E8694` | `#6B6D78` | Input/select borders (`1px`) |
| `--ring` | `#1A73E8` | `#3B82F6` | `:focus-visible` ring (`2px`, offset `2px`) |
| `--success-soft` | `#DCFCE7` | `#14532D` | Status pill bg (Available / Paid / Confirmed) |
| `--success-foreground` | `#15803D` | `#86EFAC` | Status pill text & positive trend (`+10.6%`) |
| `--warning-soft` | `#FEF3C7` | `#451A03` | Status pill bg (Pending / Low stock) |
| `--warning-foreground` | `#B45309` | `#FCD34D` | Status pill text |
| `--destructive` | `#DC2626` | `#DC2626` | Solid destructive fills (delete buttons), plus icon and border strokes (non-text, `>= 3:1`). NOT for error/negative text — see `--destructive-soft-foreground` |
| `--destructive-foreground` | `#FFFFFF` | `#FFFFFF` | Text/icons on a solid `--destructive` fill |
| `--destructive-soft` | `#FEE2E2` | `#450A0A` | Destructive badge / error banner tint |
| `--destructive-soft-foreground` | `#B91C1C` | `#FCA5A5` | Text/icons ON a `--destructive-soft` tint (error text, negative trend `-1.5%`, destructive badge label). Static token — no `--tg-theme-*` fallback |

**Note — why `--destructive-soft-foreground` is a separate token:** it fully resolves the dark-mode vs legacy-layer collision, since one shared value cannot clear both roles (white `#FFFFFF` on `#DC2626` = `4.83:1`; `#B91C1C` on `#FEE2E2` = `5.30:1`; `#FCA5A5` on `#450A0A` = `8.51:1`). `#DC2626` is now identical in BOTH themes, so the destructive foreground must come from a dedicated token, never from `--destructive`.

**Contrast Invariant (WCAG AA):** Normal text >= `4.5:1`, large text & UI borders/icons >= `3:1` in BOTH Light and Dark modes. Never convey status by color alone (always pair with text label or icon).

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
| `text-kpi` | `24px` (`1.5rem`) | `700` | `1.2` | Dashboard metric numbers (`tabular-nums`, `text-primary`) |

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
2. **Page Header + Breadcrumb:** `text-page-title` + single-line breadcrumb underneath (`Dashboard ▸ Section ▸ Active` with active leaf in `text-primary font-medium`).
3. **Segmented Filter Tabs (with Counts):** Outer pill container (`rounded-control border border-border bg-card p-1`), horizontal scroll if >3 items on `360px` with `no-scrollbar`. Active tab: `bg-primary-soft text-primary-soft-foreground rounded-lg font-semibold`.
4. **Action Toolbar:** Full-width search input (`h-11 rounded-control`) + action row (`Filter` outline btn, optional secondary btn, `Primary +` CTA btn).
5. **Mobile Accordion Data List (Merchant Orders / Products / Customers):**
   - Outer card (`rounded-card border border-border bg-card overflow-hidden`).
   - Header bar (`bg-muted px-3 py-2.5 text-xs font-semibold flex justify-between`).
   - Row summary (`px-3 py-3 border-b border-border flex items-center gap-3`): optional checkbox + `40×40` `rounded-lg` thumbnail (`bg-muted`) + primary blue ID (`text-xs text-primary tabular-nums`) stacked over title (`text-card-title truncate`) + end chevron toggle (`size-9 rounded-lg bg-muted`).
   - Expanded body: clean 2-column key-value list (`grid-cols-[88px_1fr] gap-y-2.5 text-body`), status `Badge`, and inline icon actions (View / Edit / Delete, each `min-h-11 min-w-11` or clear touch spacing).
   - Footer pagination: `1–10 of N` (`tabular-nums`) + Prev/Next outline icon buttons.
6. **KPI Grid (Merchant Dashboard):** `grid-cols-2 gap-3`. Each card: `rounded-card border border-border bg-card p-4`, top label + subtle `ArrowUpRight`, big `text-kpi text-primary`, bottom trend (`text-xs font-medium` green/red + muted comparison period).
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
