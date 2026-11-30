# ADR-0004 — Design System v2: TMA Theming, Component Contracts & Progressive Disclosure

> **Mission reference: ADR-03.** Filed as **ADR-0004** because ADR-0003 is taken by the v0.2.1 TMA-only decision.

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Mohammad (product owner — mission document is frozen), `architect`
- **Supersedes:** none (extends the v0.2.1 visual baseline; changes no v0.2.1 behaviour)
- **Related:** `docs/requests/v0.2.5-ui-ux-revolution.md`, ADR-0002 (currency conversion — the flow inside the UX-01 sheet is unchanged), ADR-0003 (TMA-only access & entry routing — `TmaOnlyGate`, `EntryRedirect`, short links are untouched), `docs/architecture/phase-0-contract.md`

---

## 1. Context

Verified in the repository on branch `feat/v0.2.5-ui-ux-revolution` (base `5045c29`, v0.2.1 content):

| Fact | Evidence |
|---|---|
| The palette is a hand-maintained light/dark pair of CSS variables; nothing is connected to Telegram | `frontend/src/index.css:3-40` — `:root` and `.dark` blocks, 16 colour variables + `--radius` |
| Theme mode comes from `sessionStorage['telegram-crm:theme']`, then the Telegram `colorScheme`, defaulting to dark | `frontend/src/shared/lib/ThemeProvider.tsx:5,7-20,34-39` |
| The app **mounts** `themeParams` but never binds the CSS variables | `frontend/src/shared/lib/telegram.ts:138-145` calls `themeParams.mount()` only; `@tma.js/sdk@3.3.0` exposes `themeParams.bindCssVars()` as a separate call (`dist/dts/features/ThemeParams/ThemeParams.d.ts`), and its `setCssVar` writes `document.documentElement.style.setProperty('--tg-theme-…')` |
| `headerColor` / `backgroundColor` are already synced, but from hard-coded hexes that ignore Telegram | `frontend/src/shared/lib/telegram.ts:334-346` — `#111827`/`#ffffff` header, `#0b1120`/`#f8fafc` background |
| Overlay mechanics are duplicated: a module-local `openModalCount`, a per-instance Escape listener, one BackButton push per dialog | `frontend/src/shared/ui/dialog.tsx:8,27-52` |
| `Skeleton` is a single 6-line primitive; there is no `BottomSheet`, `StickyActionBar`, `SegmentedControl`, `FilterChips`, `LightboxImage` or `ProductCardV2` | `frontend/src/shared/ui/skeleton.tsx`; `ls frontend/src/shared/ui` lists 17 files, none of the above |
| `MainButton` is unused anywhere in the app | `grep -rn "MainButton" frontend/src` → 0 matches (only `setHeaderColor` in `telegram.ts`) |
| The category form exposes `slug`, auto-derives it from the English name, and validates `^[a-z0-9-]{1,40}$` client-side | `frontend/src/features/merchant/MerchantProductsPage.tsx:707-720,824-856`, `merchant-state.ts:28-37` |
| The backend requires the slug: `NotEmpty`, `MaximumLength(40)`, `Matches("^[a-z0-9-]+$")`; uniqueness is `(TenantId, Slug)` unique index; duplicate ⇒ `slug_taken` ⇒ HTTP `409` | `backend/src/TelegramCrm.Application/Merchant/MerchantPanelValidators.cs:71-101`; `Infrastructure/Persistence/Configurations/CatalogConfigurations.cs:16,20`; `Application/Merchant/CategoryService.cs:154-165`; `Api/Infrastructure/ExceptionHandlingMiddleware.cs:134-136` |
| The currency change renders as an inline card at the bottom of the settings page | `frontend/src/features/merchant/MerchantSettingsPage.tsx` mounts `<CurrencyChangeWizard>` inline; `CurrencyChangeWizard.tsx` renders a `<Card>`, not an overlay |
| Input borders are `border-border` (`#cbd5e1`), which measures **1.42:1** against the page background | `frontend/src/shared/ui/input.tsx:12`; ratio computed in §3.1 |
| `localStorage` must stay empty; there is no theme control in E2E | `frontend/e2e/full-stack.mjs:223,231,312` |
| Build baseline (measured on this VM) | `pnpm --dir frontend build`: entry 385.79 kB / 119.96 kB gzip, largest lazy chunk 137.53 kB / 39.17 kB, CSS 36.94 kB / 7.17 kB |

Three forces drive this ADR:

1. **The Mini App looks like a website inside Telegram.** Every surface is a hand-picked slate/teal palette, so a user in a light Telegram theme with a custom accent sees a dark app that clashes with its own header chrome.
2. **Overlay behaviour is copy-pasted.** Each new dialog re-implements scroll lock, Escape and the BackButton, and the refcount lives in a module variable that any second overlay can desynchronise.
3. **The UI leaks the data model.** The category form asks the merchant for a URL fragment, the currency screen asks "1 IRT = how many IRT", and `fa.json` contains machine translations ("جادوگر") and technical nouns ("اسلاگ", "شناسه").

**Riskiest assumption:** that mapping a semantic token to a `--tg-theme-*` variable with a fallback is enough to keep contrast. It is not — a Telegram value can be paired with one of *our* static fallbacks, and the combination is unmeasured. §3.1 therefore adds rule **T-4** (never pair a Telegram-sourced foreground with a static background) and this ADR records only pairs whose ratios were computed.

---

## 2. Decision

1. **Tokens are Telegram-first.** Every semantic colour becomes `var(--tg-theme-<name>, <light|dark fallback>)`, declared in `:root` for light and in `.dark` for dark. Telegram's value always wins; browsers and jsdom keep working through the fallback. One **new** token, `--border-strong`, carries interactive control boundaries at ≥ 3:1.
2. **`themeParams.bindCssVars()` is called exactly once** after `themeParams.mount()`, guarded by `isCssVarsBound()`, and never unbound. `syncTelegramChromeColors` reads the computed tokens instead of hard-coded hexes.
3. **Typography is a four-step Vazirmatn hierarchy** (`display` / `title` / `body` / `caption`) exposed as utility classes; `tabular-nums` is applied to every price, counter, quantity and order number, and prices continue to render Persian digits through the existing `formatMoney` path.
4. **Seven shared components** get written contracts: `BottomSheet`, `Skeleton` (five shapes), `StickyActionBar`, `SegmentedControl`, `FilterChips`, `LightboxImage`, `ProductCardV2`. Each contract fixes props, accessibility, the ≥ 44 px touch rule, RTL rules and the states it must handle.
5. **One overlay arbiter.** A single hook in `frontend/src/shared/ui/overlay-behaviour.ts` owns the scroll lock (refcounted), the Escape listener and the single `Telegram.WebApp.BackButton` registration per overlay. `ModalDialog` is refactored onto it; `BottomSheet` is built on it. `MainButton` stays unused: `StickyActionBar` is the in-DOM primary action.
6. **The category slug is generated, never shown.** `cat-` + 6 base36 characters, `^cat-[a-z0-9]{6}$`, regenerated on `slug_taken` for at most 3 attempts; on edit the stored slug is always resent unchanged. No backend change.
7. **The bundle has a hard budget** anchored to the measured v0.2.1 baseline; a wave cannot exit above it.
8. **E2E controls theme and language through `sessionStorage`** (`telegram-crm:theme`, `telegram-crm:lang`) and keeps asserting `localStorage.length === 0`.

§3 specifies how. Additions beyond the mission text are marked **Design decision (D-n)** with the rejected alternative.

---

## 3. Specification

### 3.1 Token map — Telegram theme parameters → semantic tokens

#### 3.1.1 Exact CSS form

```css
:root {
  /* Telegram-first semantic tokens (ADR-0004 §3.1). Telegram always wins. */
  --background:          var(--tg-theme-bg-color,              #f8fafc);
  --foreground:          var(--tg-theme-text-color,             #0f172a);
  --surface:             var(--tg-theme-secondary-bg-color,     #ffffff);
  --surface-elevated:    var(--tg-theme-section-bg-color,       #f1f5f9);
  --primary:             var(--tg-theme-button-color,           #0f766e);
  --primary-foreground:  var(--tg-theme-button-text-color,      #ffffff);
  --destructive:         var(--tg-theme-destructive-text-color, #b91c1c);
  --muted-foreground:    var(--tg-theme-hint-color,             #475569);
  --border:              var(--tg-theme-section-separator-color,#cbd5e1);
  --ring:                var(--tg-theme-link-color,             #0d9488);

  /* Static tokens — no Telegram equivalent exists. */
  --muted:               #f1f5f9;
  --secondary:           #e2e8f0;
  --secondary-foreground:#0f172a;
  --destructive-foreground: #ffffff;
  --border-strong:       #64748b;   /* NEW — interactive control boundary, >= 3:1 */
  --success:             #166534;
  --warning:             #92400e;
  --radius:              0.75rem;
}

.dark {
  --background:          var(--tg-theme-bg-color,              #0b1120);
  --foreground:          var(--tg-theme-text-color,             #f1f5f9);
  --surface:             var(--tg-theme-secondary-bg-color,     #111827);
  --surface-elevated:    var(--tg-theme-section-bg-color,       #1e293b);
  --primary:             var(--tg-theme-button-color,           #14b8a6);
  --primary-foreground:  var(--tg-theme-button-text-color,      #042f2e);
  --destructive:         var(--tg-theme-destructive-text-color, #f87171);
  --muted-foreground:    var(--tg-theme-hint-color,             #94a3b8);
  --border:              var(--tg-theme-section-separator-color,#263244);
  --ring:                var(--tg-theme-link-color,             #2dd4bf);

  --muted:               #1e293b;
  --secondary:           #1e293b;
  --secondary-foreground:#e2e8f0;
  --destructive-foreground: #450a0a;
  --border-strong:       #7c8ba1;
  --success:             #4ade80;
  --warning:             #fbbf24;
}
```

**Diagram:** `docs/decisions/diagrams/adr-0004-token-flow.drawio` (draw.io `mxGraphModel` — the only diagram format permitted in this repository; no other diagram notation is used anywhere in these docs).

Why this form works (all three mechanisms verified, not assumed):

1. `themeParams.bindCssVars()` writes `--tg-theme-…` as an **inline style on `<html>`** (`document.documentElement.style.setProperty`). Inline style beats both `:root` and `.dark`, so Telegram wins in either mode.
2. `bindCssVars()` only writes parameters the client actually sent, so an old client without `section_separator_color` (SDK annotation: `@since v7.6`; `section_bg_color` `@since v6.10`) leaves the variable undefined and the fallback applies.
3. `:root` and `.dark` have identical specificity (0,1,0) and `.dark` is declared later, so the dark fallback wins when `.dark` is on `<html>` — which `ThemeProvider.tsx:34-38` guarantees.

*Design decision (D-1):* call `bindCssVars()` in `initTelegramEnvironment`, immediately after `themeParams.mount()`:

```ts
if (themeParams.mount.isAvailable()) themeParams.mount();
if (!themeParams.isCssVarsBound() && themeParams.bindCssVars.isAvailable()) themeParams.bindCssVars();
```

Rejected: mapping the palette in JS by reading `themeParams.bgColor()` and setting custom properties — a second source of truth, and it loses the automatic update on `theme_changed` that `bindCssVars` gives for free.

#### 3.1.2 Token map table

Ratios are WCAG 2.1 relative luminance, computed with a script (not quoted from memory) for the **fallback** pair named in the "pair measured" column. `L` = light fallback, `D` = dark fallback.

| CSS variable | Telegram source | L fallback | D fallback | Pair measured | L | D |
|---|---|---|---|---|---|---|
| `--background` | `--tg-theme-bg-color` | `#f8fafc` | `#0b1120` | `--foreground` on it (text/bg) | 17.06 | 17.19 |
| `--surface` | `--tg-theme-secondary-bg-color` | `#ffffff` | `#111827` | `--foreground` on it (text/surface) | 17.85 | 16.19 |
| `--surface-elevated` | `--tg-theme-section-bg-color` | `#f1f5f9` | `#1e293b` | `--foreground` on it (text/surface-elevated) | 16.30 | 13.35 |
| `--foreground` | `--tg-theme-text-color` | `#0f172a` | `#f1f5f9` | on `--background` | 17.06 | 17.19 |
| `--muted-foreground` | `--tg-theme-hint-color` | `#475569` | `#94a3b8` | on `--background` / `--surface` (hint/bg, hint/surface) | 7.24 / 7.58 | 7.34 / 6.92 |
| `--primary` | `--tg-theme-button-color` | `#0f766e` | `#14b8a6` | `--primary-foreground` on it (button-text/button) | 5.47 | 5.81 |
| `--primary-foreground` | `--tg-theme-button-text-color` | `#ffffff` | `#042f2e` | on `--primary` | 5.47 | 5.81 |
| `--destructive` | `--tg-theme-destructive-text-color` | `#b91c1c` | `#f87171` | on `--surface` (destructive/surface) | 6.47 | 6.41 |
| `--destructive-foreground` | *(static)* | `#ffffff` | `#450a0a` | on `--destructive` | 6.47 | 5.84 |
| `--muted` | *(static)* | `#f1f5f9` | `#1e293b` | `--foreground` on it (text/muted) | 16.30 | 13.35 |
| `--secondary` | *(static)* | `#e2e8f0` | `#1e293b` | `--secondary-foreground` on it | 14.48 | 11.87 |
| `--secondary-foreground` | *(static)* | `#0f172a` | `#e2e8f0` | on `--secondary` | 14.48 | 11.87 |
| `--border` | `--tg-theme-section-separator-color` | `#cbd5e1` | `#263244` | vs `--background` — **decorative separator, accepted exception** | 1.42 | 1.45 |
| `--border-strong` **(NEW)** | *(static)* | `#64748b` | `#7c8ba1` | vs `--surface` (interactive boundary, WCAG 1.4.11 ≥ 3:1) | 4.76 | 5.12 |
| `--ring` | `--tg-theme-link-color` | `#0d9488` | `#2dd4bf` | vs `--surface` (focus ring, non-text ≥ 3:1) | 3.74 | 9.53 |
| `--success` | *(static)* | `#166534` | `#4ade80` | on `--surface` | 7.13 | 10.18 |
| `--warning` | *(static)* | `#92400e` | `#fbbf24` | on `--surface` | 7.09 | 10.63 |
| `--radius` | *(n/a)* | `0.75rem` | `0.75rem` | not a colour | — | — |

**Minimum text ratio achieved: 5.23:1** (`--primary` used as link text on `--background`, light mode; dark 7.56). Every text pair in the table is ≥ 4.5:1 in **both** modes.

Additional computed pairs used by existing components (same script run):

| Pair | L | D | Verdict |
|---|---|---|---|
| `--muted-foreground` on `--surface-elevated` (hint in a nested card) | 6.92 | 5.71 | pass |
| `--primary` as link text on `--background` / `--surface` | 5.23 / 5.47 | 7.56 / 7.13 | pass |
| `--destructive` text on `--background` | 6.18 | 6.81 | pass |
| `--destructive` text on `--destructive/10` over `--surface` (alert box) | 5.45 | 5.64 | pass |
| `--success` text on `--success/10` over `--surface` | 6.14 | 8.37 | pass |
| `--warning` text on `--warning/10` over `--surface` | 6.08 | 8.76 | pass |
| `--border-strong` vs `--background` | 3.31 | 5.44 | pass (≥ 3:1) |
| `--ring` vs `--background` | 3.58 | 10.12 | pass (≥ 3:1) |
| `--border` vs `--background` | **1.42** | **1.45** | **accepted exception** |

**Accepted exception — `--border`.** A separator line is decorative: WCAG 1.4.11 applies to boundaries *required to identify* a control, and `--border` maps to Telegram's own `section_separator_color`, whose value we do not control inside the client. The exception is bounded by two rules:

- **Every interactive control boundary uses `--border-strong`** (`Input`, `Select`, `Textarea`, `Switch` track, `SegmentedControl` outline, card-level tappable containers), measured 4.76:1 / 5.12:1. The baseline `Input` used `--border` at 1.42:1 — a genuine WCAG 1.4.11 failure that this ADR fixes.
- Divider lines (`divide-border`, table rules, section separators) keep `--border`; they are never the only affordance of a control.

*Design decision (D-2):* add `--border-strong` rather than darkening `--border`. Rejected: changing `--border` to `#64748b` — inside Telegram it would be ignored anyway (Telegram's separator wins), so the fix would silently disappear exactly where the app is actually used.

**Palette adjustments vs. the v0.2.1 fallbacks** (why the hexes moved; every number computed):

| Token | Before (L / D) | After (L / D) | Failing measurement before |
|---|---|---|---|
| `--destructive` | `#dc2626` / `#ef4444` | `#b91c1c` / `#f87171` | text on a 10 % tint = 4.13 / 4.34 (< 4.5); white text on the dark red button = 3.76 |
| `--destructive-foreground` | `#ffffff` / `#ffffff` | `#ffffff` / `#450a0a` | white on `#f87171` = 2.77 (so dark mode keeps a light red fill with near-black text) |
| `--success` | `#15803d` / `#22c55e` | `#166534` / `#4ade80` | tint alert = 4.38 (light) |
| `--warning` | `#b45309` / `#f59e0b` | `#92400e` / `#fbbf24` | tint alert = 4.39 (light) |

**Rule T-4 (sourcing rule).** A foreground may only sit on a background from the same source:

| Foreground | Allowed backgrounds |
|---|---|
| `--foreground` | any |
| Telegram-sourced (`--foreground`, `--muted-foreground`, `--primary`, `--destructive`) | Telegram-sourced only: `--background`, `--surface`, `--surface-elevated` |
| Static (`--secondary-foreground`, `--success`, `--warning`, `--border-strong`) | static: `--muted`, `--secondary`, or any Telegram surface |

Consequence in practice: hint text (`text-muted-foreground`) is never placed on `bg-muted` / `bg-secondary`; those use `text-foreground`. The `--muted-foreground` on `--muted` ratio (6.92 / 5.71) is recorded as a fallback-only figure and is not a supported combination.

#### 3.1.3 Chrome colour sync

`syncTelegramChromeColors(theme)` keeps its name and signature (`frontend/src/shared/lib/telegram.ts:334`) but stops hard-coding hexes; it reads the resolved tokens so Telegram and the WebView agree:

```ts
const read = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

const headerHex = read('--surface', theme === 'dark' ? '#111827' : '#ffffff');
const bgHex = read('--background', theme === 'dark' ? '#0b1120' : '#f8fafc');
```

- `setHeaderColor` gets `--surface` (the card/header fill), `setBackgroundColor` gets `--background`.
- Call order stays: theme class applied → `syncTelegramChromeColors(theme)` → `sessionStorage` write (`ThemeProvider.tsx:32-45`).
- We keep the raw-bridge call (`window.Telegram.WebApp.setHeaderColor` / `setBackgroundColor`), which accepts a hex colour only. The SDK wrapper (`miniApp.setHeaderColor`) additionally accepts the `'bg_color'` / `'secondary_bg_color'` keywords; switching to it is out of scope this sprint. Both calls stay `?.`-guarded and non-fatal (non-Telegram browsers, old clients).

### 3.2 Typography & numerals

**Family.** `Vazirmatn` for `html[lang='fa']`, `Inter` otherwise — already declared at `index.css:67-75`. No self-hosted font change in this sprint; `devops` verifies font caching headers (mission §3.5) without touching the font stack.

**Four-step hierarchy** (new utility classes in `@layer components`; the existing `html[lang='fa'] { line-height: 1.7 }` still wins for body copy):

| Class | Size / line-height | Weight | Used for |
|---|---|---|---|
| `.type-display` | `1.75rem` / `1.35` | 700 | storefront shop name, KPI numbers |
| `.type-title` | `1.125rem` / `1.45` | 700 | page titles, sheet titles, card titles |
| `.type-body` | `1rem` / `1.7` | 400 | form labels, list content, descriptions |
| `.type-caption` | `0.8125rem` / `1.6` | 500 | hints, badges, timestamps, helper text |

Rules: never a raw `text-[13px]` in a component (the baseline has several, e.g. `CurrencyChangeWizard.tsx:577`); hierarchy is expressed by the four classes only. Weights above 700 are not introduced (Vazirmatn's 800/900 are not loaded).

**Numerals.** `font-variant-numeric: tabular-nums` is applied to:

- every money amount (prices, totals, shipping fees, previews, per-order currency totals);
- every counter (cart quantity, stock, item counts, `roundedItems`);
- every order number and postal tracking code;
- every rate / percentage (`effectiveExchangeRate`, `roundingStep`).

Implementation: keep the existing `.tabular-nums` class (`index.css:95-97`) and add `font-variant-numeric: tabular-nums` to the base `body` **only for** `[data-numeric]` containers — no: the rule is explicit class application, because tabular figures in Persian prose look wrong. `Skeleton`-based loading placeholders for amounts carry the same class so the column does not jump on hydration.

**Digits.** Prices are rendered through `formatMoney` (`frontend/src/shared/lib/format.ts:88-124`), which uses `Intl.NumberFormat('fa-IR')` and therefore emits Persian digits in `fa` and Latin digits in `en`. No component may format money with `toLocaleString`, template strings or `Intl` directly. `toLatinDigits` stays the only inbound path (form parsing), `formatOrderCode` stays the only order-number formatter.

### 3.3 Component contracts

All seven live in `frontend/src/shared/ui/` except `ProductCardV2`, which is storefront-specific (`frontend/src/features/storefront/ProductCardV2.tsx`, **create**). Universal rules that each contract inherits and does not restate:

- **Touch target:** every interactive element ≥ `44px` in its smallest dimension (`min-h-11` is the existing idiom).
- **RTL:** logical utilities only — `ms-`/`me-`/`ps-`/`pe-`/`start-`/`end-`/`text-start`/`text-end`. `left-`/`right-`/`ml-`/`mr-` are rejected by `frontend/src/test/rtl-audit.test.ts`.
- **No `dangerouslySetInnerHTML`** anywhere in these components.
- **Focus:** `:focus-visible` uses the global `outline-ring` rule (`index.css:89-92`); components never remove it.
- **Motion:** all animation is CSS transition + `transform`/`opacity` only; `prefers-reduced-motion` is already globally neutralised (`index.css:116-125`).
- **Colour:** only semantic classes (`bg-surface`, `text-muted-foreground`, …); no `bg-slate-*`, no hex literals.

#### 3.3.1 `BottomSheet` — `frontend/src/shared/ui/bottom-sheet.tsx` (create)

```ts
export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'auto' | 'tall';       // 'tall' => max-h-[85dvh]
  dismissible?: boolean;        // default true
  className?: string;
}
```

- **Purpose:** the mobile-native overlay for the currency change flow (UX-01), the checkout address step, and any future multi-step mobile task. It replaces `ModalDialog` on small screens.
- **Accessibility:** `role="dialog"`, `aria-modal="true"`, `aria-labelledby` → the generated title id, `aria-describedby` when `description` is set. Focus moves to the dialog container on open, is trapped inside while open, and is returned to `document.activeElement` at open time on close. The drag handle is a real `<button>` with `aria-label={t('common.close')}` and 44 px height. `Escape` closes when `dismissible`.
- **Overlay:** built on `useOverlayBehaviour` (§3.4) — one BackButton entry, refcounted scroll lock, `--safe-bottom` padding.
- **Touch:** handle ≥ 44 px, close button 44×44, footer actions ≥ 44 px, sheet body scrolls (`overscroll-contain`).
- **RTL:** slides on the Y axis only (direction-agnostic); header uses `flex` with `text-start`; the close affordance sits at `end-3`.
- **States:** `loading` (footer CTA shows `در حال …` and is disabled), `empty` (children render `EmptyState` embedded), `error` (`role="alert"` block rendered by the caller inside the body), `disabled` (footer CTA disabled), `keyboard-open` (`max-h` in `dvh` so the CTA stays reachable).

#### 3.3.2 `Skeleton` — `frontend/src/shared/ui/skeleton.tsx` (extend, same file)

```ts
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>); // unchanged primitive
export function SkeletonCard({ className }: { className?: string });                // 1 thumbnail + 2 text lines
export function SkeletonRow({ className }: { className?: string });                 // avatar/thumb + title + meta + trailing
export function SkeletonDetail({ className }: { className?: string });              // hero image + title + price + body block
export function SkeletonGallery({ count = 3, className }: { count?: number; className?: string });
export function SkeletonGroup({ variant, count = 3, label }: {
  variant: 'card' | 'row' | 'detail' | 'gallery'; count?: number; label?: string;
});
```

- **Purpose:** content-shaped placeholders for the catalogue grid, product detail, cart, dashboard, product list and order lists.
- **Accessibility:** the *group* carries `role="status"`, `aria-busy="true"` and `aria-label` (default `t('app.loading')`); every shape is `aria-hidden="true"`. Individual shapes are never focusable.
- **Touch:** non-interactive; the 44 px rule does not apply but shapes match the real row/card height (± 2 px) so nothing jumps.
- **RTL:** shapes use logical margins and `self-start`.
- **States:** loading only. `SkeletonGallery` and `SkeletonDetail` must not be used for the empty or error state — `EmptyState` / `ErrorState` (`frontend/src/shared/ui/state-views.tsx`) own those.

#### 3.3.3 `StickyActionBar` — `frontend/src/shared/ui/sticky-action-bar.tsx` (create)

```ts
export interface StickyActionBarProps {
  children: ReactNode;              // 1 primary + at most 1 secondary action
  hidden?: boolean;                 // true while an overlay is open
  label?: string;                   // aria-label for the group
  className?: string;
}
```

- **Purpose:** the persistent primary action on product detail, cart, checkout, order detail and the currency sheet preview step.
- **Layout contract:** `position: sticky; bottom: 0`, `background: color-mix`-free — `bg-surface/95 backdrop-blur`, top hairline `border-t border-border`, `padding-bottom: max(0.75rem, env(safe-area-inset-bottom))`. It publishes its measured height as `--sticky-bar-height` on its scroll container (one `ResizeObserver`) so the last list item can carry `padding-bottom: var(--sticky-bar-height)` and is never hidden.
- **Accessibility:** `role="group"` + `aria-label`; the primary action is a real `<button>`/`<Link>`; it must not be the sole focusable element in a `role="toolbar"` (we deliberately do not use toolbar semantics — no roving focus).
- **Touch:** children ≥ 44 px; bar min height 56 px.
- **RTL:** children in logical order (`flex-row` + `justify-between`); the primary action is `ms-auto` on LTR-equivalent layouts.
- **States:** `hidden` (renders `null`, e.g. while a `BottomSheet` is open — §3.4 O-5), `disabled` (children handle it), `loading` (button shows pending label).

#### 3.3.4 `SegmentedControl` — `frontend/src/shared/ui/segmented-control.tsx` (create)

```ts
export interface SegmentedControlOption<T extends string> {
  value: T; label: string; disabled?: boolean;
}
export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<SegmentedControlOption<T>>;
  ariaLabel: string;               // required — no unlabelled control
  size?: 'sm' | 'md';              // 'md' => 44px min height (default on mobile)
  className?: string;
}
```

- **Purpose:** 2–4 mutually exclusive views — merchant product/category tabs, `sortBy`, payment-method choice.
- **Accessibility:** container `role="radiogroup"` + `aria-label`; each option `role="radio"` + `aria-checked` + `aria-disabled`. Arrow keys move and select, `Home`/`End` jump; `tabIndex` is roving (only the checked option is in the tab order). `onChange` fires on selection, plus `triggerHaptic('selection')`.
- **Touch:** each option ≥ 44 px tall in `md`.
- **RTL:** flex order follows the document direction; the sliding indicator uses `transform: translateX()` computed from `dir` (`rtl ? +n : -n`) — the only place a sign depends on direction.
- **States:** `disabled` per option, `loading` (render `Skeleton` of the same height), overflow at 360 px (horizontal scroll with `snap-x`, `no-scrollbar`, never wraps).

#### 3.3.5 `FilterChips` — `frontend/src/shared/ui/filter-chips.tsx` (create)

```ts
export interface FilterChipOption<T extends string> {
  value: T; label: string; count?: number; disabled?: boolean;
}
export interface FilterChipsProps<T extends string> {
  options: ReadonlyArray<FilterChipOption<T>>;
  selected: ReadonlyArray<T>;
  onToggle: (value: T) => void;
  mode?: 'multi' | 'single';       // default 'multi'
  ariaLabel: string;
  onClear?: () => void;            // renders a "همه" reset chip at the start
}
```

- **Purpose:** horizontal category chips and the `sortBy` / `inStockOnly` filters on the storefront catalogue; status filters in the merchant order list.
- **Accessibility:** `multi` → each chip is `<button type="button" aria-pressed={selected}>`; `single` → the container is `role="radiogroup"` and the chips are `role="radio"` with `aria-checked`. The scroll container is `role="group"` with `aria-label` and `tabindex="0"` so keyboard users can scroll it. Toggle fires `triggerHaptic('selection')`.
- **Touch:** chip height ≥ 44 px, horizontal padding ≥ 12 px, 8 px gap.
- **RTL:** the scroll container is a flex row in document direction, so Persian reads right-to-left naturally; `scroll-snap-align: start` resolves to the logical start.
- **States:** `disabled`, `selected`, `empty` (renders nothing when `options.length === 0`), overflow (scrolls, `no-scrollbar`, `snap-x`).

#### 3.3.6 `LightboxImage` — `frontend/src/shared/ui/lightbox-image.tsx` (create)

```ts
export interface LightboxImageSource { src: string; alt: string; }
export interface LightboxImageProps {
  open: boolean;
  onClose: () => void;
  images: ReadonlyArray<LightboxImageSource>;
  initialIndex?: number;           // default 0
  title?: string;                  // e.g. product name or "فیش واریزی"
}
```

- **Purpose:** full-screen product gallery and the payment-receipt zoom (`MerchantOrdersPage`) where the merchant must read a bank receipt.
- **Accessibility:** `role="dialog"`, `aria-modal="true"`, `aria-label` from `title` or the current image `alt`; close button 44×44 in the top safe-area corner; `Escape` closes; `ArrowLeft`/`ArrowRight` move between images, and the arrow meaning is **direction-aware** (`ArrowLeft` = next when `dir="rtl"`); a visible `n / total` counter is `aria-live="polite"`. One BackButton entry via `useOverlayBehaviour`.
- **Touch:** pinch-zoom and double-tap-to-2× inside the image container only (`touch-action: none` there, `pan-y` for swipe between images); a single tap on the backdrop closes; zoom reset on close.
- **RTL:** swipe direction follows `dir`; the counter uses `tabular-nums` so it does not shift.
- **States:** `loading` (image skeleton + spinner), `error` (fallback icon + `t('app.errorGeneric')`, never a broken image), `single-image` (arrows and swipe disabled), `empty` (`images.length === 0` ⇒ render nothing).

#### 3.3.7 `ProductCardV2` — `frontend/src/features/storefront/ProductCardV2.tsx` (create)

```ts
export interface ProductCardV2Props {
  product: {
    id: string;
    name: string;
    price: number | string;
    currency: string;
    imageUrl?: string | null;
    stock: number;
    isActive?: boolean;
  };
  language: string;                // 'fa' | 'en' — passed to formatMoney
  quantityInCart: number;
  onAdd: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
  disabled?: boolean;
}
```

- **Purpose:** the two-column mobile catalogue card: uniform 4:5 image, graceful default image, stock badge, Persian price, quick-add `+` that morphs into a `- / count / +` stepper.
- **Accessibility:** the card body is one `<Link>` to the product route (whole-card tap); the quick-add and the stepper steps are separate `<button>`s with `aria-label` containing the product name and current quantity; the stepper's count is `aria-live="polite"`. Card is never a `div onClick`.
- **Touch:** quick-add and both stepper buttons ≥ 44×44; stepper replaces the add button in place (no layout shift beyond a fixed-height slot).
- **RTL:** image `object-cover` with `aspect-[4/5]`; the price row is `flex items-center justify-between` (direction-aware); the badge sits at `start-2 top-2`.
- **States:** `loading` (SkeletonCard), `out-of-stock` (badge + disabled add, price still visible), `no-image` (tenant default image, then a neutral placeholder), `in-cart` (stepper), `disabled` (whole card dimmed, `aria-disabled`), `inactive` (hidden by the parent, never rendered).

### 3.4 Overlay arbitration (`Telegram.WebApp.BackButton` / `MainButton`)

One shared hook, one rule set, no exceptions.

```ts
// frontend/src/shared/ui/overlay-behaviour.ts  (create)
export function useOverlayBehaviour(options: {
  open: boolean;
  onClose: () => void;
  dismissible?: boolean;          // default true — Escape only when true
  initialFocusRef?: RefObject<HTMLElement>;
}): { overlayCount: number; containerRef: RefObject<HTMLDivElement> };
export function useOverlayCount(): number;   // read-only, for StickyActionBar/O-5
```

| Id | Rule |
|---|---|
| **O-1** | Exactly one hook instance per overlay instance. It owns: the refcounted scroll lock, the `Escape` listener, the BackButton registration and focus save/restore. No component may add its own `keydown`/scroll-lock/BackButton code. |
| **O-2** | **Scroll lock is refcounted in the module, not per instance:** `let locks = 0; let saved = ''`. On `0 → 1` capture `document.documentElement.style.overflow` (normally `''`) and set `overflow: hidden` on `documentElement` plus `overscroll-behavior: contain` on `body`; on `1 → 0` restore the captured value. The baseline's per-instance `prevOverflow` (`dialog.tsx:33`) is deleted — it captures `'hidden'` when a second dialog opens and can leave the page unscrollable. |
| **O-3** | **One BackButton entry per overlay.** Register inside `useEffect(…, [open])` only; read `onClose` from a ref so a re-render never re-registers (a second entry would make one Back press close two overlays). |
| **O-4** | **Ordering is the existing LIFO stack.** `pushTelegramBackButton` (`telegram.ts:312-324`) stays the only registration primitive; the topmost overlay is the last pushed entry, so Back always closes the sheet that is visually on top, then the page's own handler. |
| **O-5** | **No `MainButton` while any overlay is open.** `MainButton` is unused in the app today (`grep` = 0 hits) and stays unused: `StickyActionBar` is the in-DOM primary action. If a future page adopts `MainButton`, it **must** `mainButton.hide()` while `useOverlayCount() > 0` and restore afterwards; a `MainButton` rendered under a sheet would sit on top of the sheet's own CTA. |
| **O-6** | `Escape` closes only when `dismissible` is true. A non-dismissible overlay must still expose an explicit close control ≥ 44 px — there is no blocking overlay without a visible exit. |
| **O-7** | Focus is trapped inside the overlay (`Tab`/`Shift+Tab` cycle), the background is inert (`aria-hidden` is not enough; set `inert` on the app shell sibling when the platform supports it), and focus returns to the element that opened the overlay. |
| **O-8** | Nesting depth is capped at 2 (one sheet + one dialog opened from it). The scroll lock is released only when the **outermost** overlay closes (`O-2` refcount). Three simultaneous overlays is a design defect, not a supported case. |
| **O-9** | `safe-area-inset-bottom`: the sheet container uses `padding-bottom: max(0.5rem, env(safe-area-inset-bottom))`; `StickyActionBar` uses `max(0.75rem, env(safe-area-inset-bottom))`. When an overlay is open the page's `StickyActionBar` renders `null` (`hidden` prop) so two fixed bars never stack. |
| **O-10** | `frontend/src/shared/lib/telegram.ts` keeps its public API (`pushTelegramBackButton`, `syncTelegramBackButton`, `triggerHaptic`, `syncTelegramChromeColors`). No second back-stack module is introduced; `overlay-behaviour.ts` is a **consumer**, not a parallel implementation. |

`ModalDialog` (`frontend/src/shared/ui/dialog.tsx`) is refactored onto the hook in W1: `openModalCount`, its local `prevOverflow`, its own `keydown` listener and its own `pushTelegramBackButton` call are all replaced by one `useOverlayBehaviour({ open, onClose })` call. Its rendered markup and props stay identical, so every existing caller is unaffected.

### 3.5 Slug generator contract (UX-02)

**Owner-confirmed decision (frozen for this sprint).**

```ts
// frontend/src/features/merchant/category-slug.ts  (create)
export const CATEGORY_SLUG_PATTERN = /^cat-[a-z0-9]{6}$/;
export const CATEGORY_SLUG_PREFIX = 'cat-';
export const CATEGORY_SLUG_BODY_LENGTH = 6;
export const MAX_SLUG_ATTEMPTS = 3;                    // total attempts, not retries
export function generateCategorySlug(random?: () => number): string;
export function createCategoryWithGeneratedSlug(args: {
  name: string; nameEn: string | null; sortOrder: number; isActive: boolean;
  create: (body: { name: string; nameEn: string | null; slug: string; sortOrder: number; isActive: boolean }) => Promise<{ code?: string }>;
}): Promise<{ slug: string } | { exhausted: true }>;
```

| Id | Rule |
|---|---|
| **S-1** | Format: `cat-` + exactly 6 characters from `abcdefghijklmnopqrstuvwxyz0123456789` (lowercase base36). Total length **10** characters. Regex `^cat-[a-z0-9]{6}$` is asserted in tests, not by comments. |
| **S-2** | Source of randomness: `Math.random()` by default, injectable for tests (`random: () => number`). No `crypto.getRandomValues` requirement — the value is a display key, not a secret, and injecting a deterministic source is what makes the test possible. |
| **S-3** | Attempts: **3 in total** (initial + 2 retries). A retry happens **only** when the server answers `code === 'slug_taken'` (HTTP `409`). Any other error is surfaced as-is — retrying on a network failure could create two categories. |
| **S-4** | Each attempt uses a freshly generated slug; the generator keeps the attempted slugs in a local `Set` and never repeats one within the same create operation. |
| **S-5** | On edit the stored value is always resent unchanged: `slug: editing.slug`. The field is never rendered and never regenerated. |
| **S-6** | On exhaustion (3 × `slug_taken`): show a friendly Persian message and keep the dialog open so the merchant can rename the category. Quoted copy: «ساخت دستهبندی انجام نشد. یک بار دیگر تلاش کنید یا نام دسته را کمی تغییر دهید.» Haptic: `triggerHaptic('error')`. |
| **S-7** | The generated value is sent on **create only**; `nameEn`, `sortOrder`, `isActive` behaviour is unchanged. |
| **S-8** | The slug is never displayed, logged to `localStorage`, or echoed in the UI. It may appear in the network request body (that is the contract). |

**Backend constraints verified (read-only evidence, no backend change):**

| Constraint | Evidence | Satisfied by `cat-xxxxxx` |
|---|---|---|
| `Slug` required on create, not empty | `MerchantPanelValidators.cs:78-82` (`NotEmpty`) | yes — never empty |
| `MaximumLength(40)` | `MerchantPanelValidators.cs:80`, `CatalogConfigurations.cs:16` | yes — 10 chars |
| `^[a-z0-9-]+$` | `MerchantPanelValidators.cs:81` | yes — lowercase base36 + `-` |
| Unique per tenant | `CatalogConfigurations.cs:20` (`HasIndex(TenantId, Slug).IsUnique()`) | protected by `S-3` |
| Duplicate ⇒ `slug_taken` ⇒ `409` | `CategoryService.cs:154-165`, `ExceptionHandlingMiddleware.cs:134-136` | handled by `S-3` |
| `PATCH` accepts a null slug | `MerchantPanelValidators.cs:94-98` (`.When(x => x.Slug is not null)`) | we still always send the stored value (`S-5`) |

Collision arithmetic: `36^6 = 2 176 782 336` possible bodies. At 3 attempts the failure probability for a single create against a shop with `n` existing category slugs is `(n / 36^6)^3` — for `n = 1000` that is `1.0 × 10^-13`. The retry loop exists for correctness (the constraint is a unique index, not a check), not because collisions are expected.

*Design decision (D-3):* transliteration of the Persian name (e.g. `kafsh-majlesi`) was rejected: it needs a transliteration table, produces unstable results as the name is edited, and can still collide. A random opaque key is shorter, stable, and cannot leak the category name into a URL.

### 3.6 Bundle budget

Measured baseline (this VM, `pnpm --dir frontend build`, branch base `5045c29`):

| Metric | Baseline | Budget (hard) | Headroom |
|---|---|---|---|
| Main entry chunk (`dist/assets/index-*.js`) | 385.79 kB / 119.96 kB gzip | **≤ 400 kB / ≤ 125 kB gzip** | +3.7 % / +4.2 % |
| Largest single lazy chunk (today `query-forms`) | 137.53 kB / 39.17 kB gzip | **≤ 170 kB / ≤ 48 kB gzip** | +23.6 % / +22.6 % |
| Largest single page chunk (today `MerchantSettingsPage`) | 46.23 kB / 9.21 kB gzip | **≤ 60 kB / ≤ 13 kB gzip** | +29.8 % / +41.2 % |
| CSS bundle | 36.94 kB / 7.17 kB gzip | **≤ 44 kB / ≤ 8.5 kB gzip** | +19.1 % / +18.6 % |
| All JS, summed | 879.4 kB / 263.6 kB gzip | **≤ 950 kB / ≤ 285 kB gzip** | +8.0 % / +8.1 % |

Rules:

- **B-1** Every wave reports the five rows above, copied from real `vite build` output, into `STATUS.md`.
- **B-2** The **gzip** number is the hard fail; the raw number is reported for diagnosis only. A breach of either gzip threshold blocks the wave's exit gate.
- **B-3** No wave may raise a threshold. Only `architect` may re-baseline, and only by amending this ADR with the measured cause (a new dependency, a justified new page).
- **B-4** Traps already fixed by `vite.config.ts:14-19` (`react-vendor`, `query-forms`, `i18n-ui` manual chunks) stay. New heavy code goes into lazy route chunks; nothing new may be imported eagerly by `main.tsx` / `router.tsx` / `providers.tsx`.
- **B-5** If `MerchantSettingsPage` (the biggest page chunk) grows past budget, the currency sheet contents move to their own lazy chunk rather than raising the limit.

*Design decision (D-4):* budgets are anchored to the measured baseline, not to an absolute "150 kB" guess. Rejected: a single blanket "no chunk over 200 kB" rule — it would silently allow an 80 % regression on the entry chunk.

### 3.7 E2E theme & language control

Playwright cannot set a Telegram theme: theme parameters arrive through the Mini App bridge (`initData` + `themeParams`), and the E2E suite runs in a plain Chromium against the web build. The suite therefore drives the app's own **session** store and reloads.

| Key | Values | Read by |
|---|---|---|
| `sessionStorage['telegram-crm:theme']` | `'light'` \| `'dark'` | `ThemeProvider.tsx:5,9-12` (`readInitialTheme`) |
| `sessionStorage['telegram-crm:lang']` | `'fa'` \| `'en'` | `i18n.ts:9,47-54` (`readInitialLanguage`) |

Verbatim shape of the helper to add in `frontend/e2e/full-stack.mjs`:

```js
async function applyAppearance(page, { theme, lang }) {
  await page.addInitScript(
    ([t, l]) => {
      window.sessionStorage.setItem('telegram-crm:theme', t);
      window.sessionStorage.setItem('telegram-crm:lang', l);
    },
    [theme, lang],
  );
  await page.reload();
}
// 4 combinations: FA/light, FA/dark, EN/light, EN/dark
```

Reasons this is the correct lever:

1. It exercises the **production read path** (`readInitialTheme` prefers `sessionStorage` over the Telegram `colorScheme`), so the four combinations render exactly what a user with that preference sees.
2. `sessionStorage` is the app's sanctioned store for theme and language; the zero-`localStorage` rule stays intact and is **still asserted after the reload**: `localStorage.length === 0` on both merchant and storefront pages.
3. No query-parameter or test-only code path is added to the app (the baseline has none, and adding one would be test scaffolding in production code).
4. Caveat, documented: seeding `sessionStorage` does not set `manualOverride`, so a real `themeChanged` event would still switch the theme. In a plain browser no `themeParams` bridge exists, so no event fires — the seed is stable for the duration of a test.

Each combination asserts, at 360 px and 390 px: zero horizontal overflow (`document.documentElement.scrollWidth <= innerWidth + 1`), `dir` and `lang` on `<html>`, and that no raw English status string appears in the merchant order list when `lang = fa`.

### 3.8 Progressive disclosure & keyboard matrix

For each key form: what stays on the primary surface, what moves into the collapsed "تنظیمات پیشرفته" section, and the exact `inputMode` / `autoComplete`. The advanced section is a `<button aria-expanded aria-controls>` + a region, collapsed by default, and its state is **not** persisted (no `localStorage`).

| Form (file) | Primary (visible) | Advanced "تنظیمات پیشرفته" | Removed entirely |
|---|---|---|---|
| Onboarding (shop) — `features/auth/OnboardingPage.tsx` | shop name, shop address (slug), "ایجاد فروشگاه" | default language, currency | — (slug stays here: it *is* the public shop address, and the merchant must choose it) |
| Product new/edit — `features/merchant/MerchantProductsPage.tsx` | category, name (fa), price, stock, "نمایش در ویترین" | name (en), description | — |
| Category — `features/merchant/MerchantProductsPage.tsx` | name (fa) | name (en), sort order, visibility | **slug** (S-5) |
| Shipping method — `features/merchant/ShippingMethodModal.tsx` | title, shipping cost (`decimal`), pay-at-destination switch | description, free-above amount, estimated delivery text, sort order, active | — |
| Customer address — `features/storefront/CustomerAddressModal.tsx` | recipient name, phone, province, city, full address, plaque | address title, unit, postal code, "set as default" | — |
| Checkout — `features/storefront/StorefrontCartPage.tsx` | phone (+ `requestContact`), shipping method, payment method | order note | — |
| Settings — `features/merchant/MerchantSettingsPage.tsx` | shop name, shop address (read-only), language, currency (opens UX-01 sheet), checkout toggles, card number/holder | support Telegram, short bio, shipping note, receipt expiry minutes, custom key/value rows | — |

**`inputMode` / `autoComplete` matrix** (applied to `Input`/`Textarea`/`Select`; `dir="ltr"` where a Latin value is expected):

| Field type | Example fields | `type` | `inputMode` | `autoComplete` | Extras |
|---|---|---|---|---|---|
| Money amount | product price, shipping cost, free-above, exchange rate, rounding step | `text` | `decimal` | `off` | `dir="ltr"`, `tabular-nums` display |
| Integer count | stock, sort order, stock delta, receipt expiry minutes, card number | `text` | `numeric` | `off` | `dir="ltr"` |
| Phone | checkout phone, address phone | `tel` | `tel` | `tel` | `dir="ltr"`, `normalizePhoneToE164` on submit |
| Street address | address line | `text` (textarea) | `text` | `address-line1` | — |
| Postal code | address postal code | `text` | `numeric` | `postal-code` | `dir="ltr"`, `maxLength={10}` |
| Person name | address recipient | `text` | `text` | `name` | — |
| Machine identifier / secrets-ish slugs | shop slug, custom setting keys, custom setting values | `text` | `text` | `off` | `dir="ltr"`, `autoCapitalize="none"`, `spellCheck={false}` |
| Free text | product name/description, category name, notes, bank name/holder | `text`/textarea | `text` | `off` | — |

Rationale for `autoComplete="off"` on money and counts: browser autofill on a numeric field can insert a phone number or an address fragment; `off` is the only token that suppresses both autofill and the "save this form" prompt. `tel`/`postal-code`/`address-line1`/`name` are the four tokens that genuinely help on iOS and Android.

### 3.9 `ux-copy-audit.test.ts` contract (UX-05)

File: `frontend/src/test/ux-copy-audit.test.ts` (create, alongside `rtl-audit.test.ts` and `i18n-parity.test.ts`). It scans **values only** of `frontend/src/locales/fa.json` (keys are never user copy).

| Rule | Banned | Matching |
|---|---|---|
| C-1 Persian technical nouns | `جادوگر`, `اسلاگ`, `توکن`, `پیلود`, `آدرس کوتاه` | literal substring, case-insensitive for the Latin part |
| C-2 Latin technical noise | `E.164`, `JSON`, `Base64`, `initData`, `localStorage`, `undefined`, `null`, `NaN`, `[object Object]` | regex with escaped dots and a `[^A-Za-z0-9_]` boundary on both sides — `\b` alone is unsafe around `_` and digits |
| C-3 Raw English statuses | value **exactly equals** one of `Pending`, `Confirmed`, `Preparing`, `Shipped`, `Delivered`, `Cancelled`, `MerchantOwner`, `MerchantStaff`, `Customer`, `System`, `None`, `PayOnDelivery`, `CardToCard`, `AwaitingReceipt`, `Verified`, `Rejected` | exact equality after `trim()`, never substring (so "وضعیت پرداخت: تأییدشده" never trips it) |
| C-4 Shape | no empty value, no unbalanced `{{ }}` interpolation, no leading/trailing whitespace | structural assertions |

False-positive guards that must be in the test:

- Only leaf **string** values are inspected (numbers/booleans skipped), and only in `fa.json`.
- `C-2` boundaries are `[^A-Za-z0-9_]`, so `initData` inside `devInitDataPlaceholder`'s *key* is irrelevant, and a value like `JSON` inside `application/json` still fails (correct — it is user copy).
- `C-3` is equality, not containment, so a legitimate Persian sentence that happens to include the word "Confirmed" in a code sample would still pass only if it is not the entire value; if a real case appears the fix is to translate it, not to weaken the rule.
- The test's own message names the JSON path (`orders.statuses.Pending`) so a failure is actionable.
- The banned list lives in one exported array so waves 2–3 can import it and self-check before wave 4 lands.

---

## 4. Alternatives considered and rejected

| # | Alternative | Why rejected |
|---|---|---|
| A1 | Keep the hand-picked palette and ignore `--tg-theme-*` | The mission's first axis is native TMA harmony; a dark app inside a light client is the exact defect being fixed |
| A2 | Build the palette in JS from `themeParams` signals and inject a `<style>` block | Two sources of truth, a re-render dependency, and it discards `bindCssVars()`'s automatic `theme_changed` updates |
| A3 | Use Telegram values **without** fallbacks (`--background: var(--tg-theme-bg-color)`) | jsdom and every plain browser would render `invalid at computed-value time`; the whole test suite and the browser fallback page would lose their colours |
| A4 | Put the fallbacks in `@theme` only and let Tailwind generate the tokens | `@theme inline` (`index.css:42-60`) aliases variables; it cannot express a per-mode fallback chain with Telegram precedence |
| A5 | Darken `--border` to satisfy 3:1 | Inside Telegram the value is Telegram's own separator; the fix would vanish where the app is actually used. A separate `--border-strong` is explicit and survives |
| A6 | One universal `Overlay` component with a `variant` prop (`dialog` \| `sheet`) | The two have different layout, gesture and focus behaviour; a variant prop would be an `if` tree, not a contract |
| A7 | Keep per-component scroll lock, share only a helper function | The bug is the *shared counter*; a helper cannot own it. A hook with a module-level refcount is the smallest correct unit |
| A8 | Adopt `MainButton` for primary actions and drop `StickyActionBar` | `MainButton` lives outside the WebView, cannot hold secondary actions or a two-step preview/confirm pair, and must be hidden under an overlay. The in-DOM bar is the flexible primitive |
| A9 | Transliterate the Persian category name into a slug | Needs a transliteration table, drifts when the name is edited, still collides. `cat-` + random base36 is shorter and stable |
| A10 | Show the generated slug in a read-only field ("for transparency") | The entire point of UX-02 is that the merchant should never see a URL fragment; showing it read-only reintroduces the confusion |
| A11 | Make the slug optional on the backend (v0.3.0 scope) | Mission scope lock: no backend change in this sprint |
| A12 | Drive E2E theme/language by a URL query parameter (`?theme=dark`) | Adds a test-only branch to production code; the session store already exists and is the production path |
| A13 | Raise the bundle budget now to avoid friction | A budget raised before it is hit is not a budget. Headroom is set from measured numbers and re-baselined only with evidence |

---

## 5. Verification plan

**Unit / component (Vitest, jsdom + `frontend/src/test/setup.ts`)**

| # | Suite | Assertions |
|---|---|---|
| V-1 | `frontend/src/test/tokens.test.ts` (create) | `:root` and `.dark` declarations parse to `var(--tg-theme-…, <hex>)` for the ten mapped tokens; the documented hexes match the CSS; the contrast function reproduces every ratio in §3.1.2 within ±0.01; every text pair ≥ 4.5, `--border-strong` ≥ 3 vs `--background`/`--surface`, `--border` is the single allow-listed exception |
| V-2 | `frontend/src/test/typography.test.ts` (create) | the four `.type-*` classes exist; `formatMoney` emits Persian digits in `fa`; every money/counter element carries `tabular-nums` (source scan, same technique as `rtl-audit.test.ts`) |
| V-3 | `frontend/src/test/overlay-behaviour.test.tsx` (create) | lock refcount: open A → open B → close A keeps `overflow:hidden`; open A → close A restores the original value; exactly one `pushTelegramBackButton` call per overlay; Escape closes only when `dismissible`; focus returns to the trigger |
| V-4 | `frontend/src/test/bottom-sheet.test.tsx` (create) | `role="dialog"` + `aria-modal`, title association, close button labelled, footer CTA disabled while pending, background not scrollable |
| V-5 | `frontend/src/test/currency-sheet.test.tsx` (create) | the settings page renders no inline wizard; the trigger opens the sheet; the active currency is absent from the target list; mode/rate sections are absent until a different currency is chosen; the `1 IRT = چند IRT؟` string cannot render |
| V-6 | `frontend/src/test/category-slug.test.ts` (create) | `generateCategorySlug` matches `^cat-[a-z0-9]{6}$` over 1 000 injected samples; retry stops at 3 attempts; retries only on `slug_taken`; a network error is not retried; edit resends the stored slug verbatim; exhaustion shows the Persian message |
| V-7 | `frontend/src/test/ux-copy-audit.test.ts` (create) | §3.9 C-1…C-4 over the whole `fa.json`, with the banned list exported |
| V-8 | `frontend/src/test/progressive-disclosure.test.tsx` (create) | each advanced section is collapsed by default, `aria-expanded` toggles, and the primary submit works without opening it |
| V-9 | `frontend/src/test/i18n-parity.test.ts` (existing) | key parity holds after the UX-03 rewrite — must stay green, not be edited |
| V-10 | `frontend/src/test/rtl-audit.test.ts` (existing) | no physical `ml-`/`mr-`/`left-`/`right-` utilities appear in the new components — must stay green |

**E2E (authored locally, executed only in GitHub Actions CI)**

| # | Scenario | Assertion |
|---|---|---|
| E-1 | Seed theme/lang, reload, ×4 combinations | `dir`/`lang` correct; both palettes render; `localStorage.length === 0` after reload |
| E-2 | 360 px and 390 px, ×4 combinations | `scrollWidth <= innerWidth + 1` on catalogue, product, cart, orders, products, settings |
| E-3 | Currency sheet | trigger opens `role="dialog"`; target list excludes the active currency; Escape/close dismisses; page scroll position unchanged; no `1 IRT = چند IRT؟` text |
| E-4 | Category create | only the name is typed; the network body contains `slug` matching `^cat-[a-z0-9]{6}$`; the new category appears |
| E-5 | Category edit | the request body carries the unchanged original slug |
| E-6 | Receipt zoom | `LightboxImage` opens, close returns focus, no overflow |
| E-7 | Zero `localStorage` | merchant and storefront, all four combinations |

**Gates (real output required, pasted into the wave report)**

```
pnpm --dir frontend typecheck
pnpm --dir frontend lint
NODE_OPTIONS=--max-old-space-size=2048 pnpm --dir frontend test -- --pool=forks --poolOptions.forks.singleFork=true
pnpm --dir frontend build      # prints the five bundle rows for §3.6
node --check frontend/e2e/full-stack.mjs
```

CI (`e2e` job in GitHub Actions) is the only execution of the Playwright suite — Playwright is absent on this VM and its Chromium lacks `libnspr4`.

---

## 6. Consequences

**Positive**

- One theming mechanism: Telegram's own palette wins, the fallbacks are measured, and the light/dark split stays a two-block diff.
- Overlay behaviour stops being re-implemented per component; a future sheet cannot forget the scroll lock or the BackButton.
- The merchant never sees `slug`, `اسلاگ`, `جادوگر` or `1 IRT = چند IRT؟` again, and CI refuses to let those strings back in.
- Every shared component has a props signature, an accessibility contract and a states list, so `frontend` and `qasec` review against the same text.

**Negative / accepted costs**

- `--destructive` in dark mode becomes a light red (`#f87171`) with near-black text (`#450a0a`); that is a *softer* destructive treatment than the v0.2.1 solid red and it is the only way to satisfy 4.5:1 in both roles (text on surface **and** text on fill).
- Four fallback hexes changed (`--destructive`, `--destructive-foreground`, `--success`, `--warning`), so the light theme's error/success/warning tones are slightly deeper than v0.2.1.
- `--border-strong` adds a 16th colour token and must be applied to every interactive boundary; a missed input silently keeps the 1.42:1 border.
- Inside Telegram the contrast guarantee transfers to the client's palette; we control the *pairing* (rule T-4), not the values.
- The slug retry adds a request round-trip in the (astronomically unlikely) collision case.

**Technical debt (recorded, not silently skipped)**

| Id | Debt | Revisit |
|---|---|---|
| TD-9 | `MainButton` remains unused; `StickyActionBar` duplicates what the native button does on some screens | v0.3 — only if a screen genuinely needs an out-of-WebView CTA |
| TD-10 | `tokens.test.ts` proves the *fallback* pairs only; a client-supplied palette is not asserted | not testable outside a real client; the pairing rule (T-4) is the mitigation |
| TD-11 | `--tg-theme-section-separator-color` needs client v7.6+; older clients silently get `--border`'s fallback | acceptable; decorative only |
| TD-12 | `LightboxImage` implements pinch-zoom with CSS transforms, not a gesture library; no inertia or boundary clamping | only if merchants report unreadable receipts |
| TD-13 | Rule T-4 ("no `text-muted-foreground` on `bg-muted`") is documented, not yet enforced by a source scan | wave 4, optional `qasec` addition to `rtl-audit.test.ts`'s scan |

## 7. Open questions

| Id | Question | Owner | Default if unanswered |
|---|---|---|---|
| Q-D1 | Is a light-red destructive fill with dark text acceptable in dark mode, or should destructive actions become outline-only there? | owner | Keep the filled form (§3.1) — it satisfies contrast in both roles |
| Q-D2 | Should the pre-hydration default theme stay `dark` (`ThemeProvider.tsx:19`) now that Telegram supplies the palette? | owner | Keep `dark`; when Telegram sends params the fallback is not used |
| Q-D3 | Should the lightbox also be reachable from the storefront order detail (customer view of their own receipt)? | owner | No — merchant review only in this sprint |
