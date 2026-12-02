# ADR — Chunk 3: cart, checkout & customer order tracking

- **Status:** accepted (Gate-1 design; implementation pending)
- **Date:** 2026-12-01
- **Deciders:** `architect` (author), `frontend`, `qasec`
- **Supersedes:** nothing. Extends ADR-0004 (design system v2) for the three money routes.
- **Intake / scope:** `docs/requests/chunk3-cart-checkout-orders.md`
- **Normative references:** `docs/ui-reference/DESIGN_SPEC.md` §3 (type/RTL), §4 (layout,
  safe area), §5 (z-scale), §6.5 (timeline), §6.7 (form section cards);
  `docs/ui-reference/EXECUTION_PLAN.md` §Chunk 3 + §7 gates;
  `docs/ui-reference/templates/cart-summary.ref.tsx` (only visual reference that exists).

---

## 1. Context and forces

Three routes carry all customer money state. They are the oldest markup in the app:
`StorefrontCartPage.tsx` is 1201 lines, `StorefrontOrderDetailPage.tsx` is 890, and both
predate the token layer. Concretely, measured on this branch:

- `tokens:check` → `0 error(s), 1 warning(s)`; the warning is
  `src/shared/ui/bottom-sheet.tsx:65` (`bg-black/55`) — a file owned by this chunk.
- 59 legacy alias-class occurrences sit in these 10 files (`type-title`,
  `type-caption`, `bg-surface`, `bg-surface-elevated`, `text-success`,
  `border-border-strong`), all defined in `index.css`, which **Chunk 5 deletes**.
- Bundle headroom is 3,456 B total / 4,244 B entry / 680 B CSS. All three routes are
  `lazy()`, so they move *total JS* only. There is no room for new primitives, new
  packages or new CSS — the page weight has to come **down**.

Forces, in priority order: (1) never break the sale path, (2) 100 % audit-marker
stability, (3) end at `tokens:check` 0/0 with both storefront folders strict,
(4) shrink these chunks so Chunk 4 inherits headroom.

The structural consequence: this is a **presentation refactor with deletions**, not an
additive redesign. Every page is re-composed from primitives that already ship, and the
legacy markup that carried its own layout, type scale and scrim is removed.

---

## 2. Decisions at a glance

Every page is composed from shipped primitives. "Variant" is the exact `cva` variant —
no new variants are added to any shared primitive in this chunk except the optional
`children` slot on `ConfirmDialog` (§7.5).

| File | Composition | Variants / slots | Token classes (replaces legacy) |
| :--- | :--- | :--- | :--- |
| `StorefrontCartPage.tsx` | `Card` (line-list container + summary), `Button`, `Input`, `Label`, `Textarea`, `Badge`, `StickyActionBar`, `EmptyState`, `ConfirmDialog`, `CustomerAddressModal` | `Button`: `default` (place order, add address), `outline` (adjust-to-available, validate, add-address secondary), `ghost`+`size="sm"` (clear cart), `ghost`+`size="icon"` (stepper, address actions); `Badge`: `success` (default address) | `bg-card`↔`bg-surface`, `bg-muted`↔`bg-surface-elevated`, `text-success-foreground`↔`text-success`, `border-border`↔`border-border-strong`, `text-page-title`/`text-section-title`↔`type-title`, `text-caption`↔`type-caption` |
| `CustomerAddressModal.tsx` | `BottomSheet` (`size="tall"`), `Input`, `Label`, `Textarea`, `Switch`, `Button` | `Button`: `default` (save, sheet footer), `outline` (cancel, share phone `size="sm"`) | `text-caption`, `rounded-control`, `border-input` |
| `StorefrontOrdersPage.tsx` | `Card`-free row list (`article.isolate` + stretched link), `OrderStatusBadge`, `PaymentStatusBadge`, `Pagination`, `EmptyState`/`ErrorState`/`LoadingState`, `Button` | `Button`: `outline`+`size="sm"` (refresh), default (empty CTA) | `text-page-title`, `rounded-card`, `bg-muted` |
| `StorefrontOrderDetailPage.tsx` | local `SectionCard`, `Card`-free sections, `OrderStatusBadge`, `PaymentStatusBadge`, `Badge`, `Button`, `Input`, `Label`, `LightboxImage`, `ConfirmDialog` | `Button`: `ghost`+`size="sm"` (back), `outline`+`size="sm"` (copy card / copy tracking / view receipt), `destructive` (cancel CTA); `Badge`: `warning`/`destructive` (countdown) | `text-page-title`, `text-section-title`, `text-caption`, `text-success-foreground`, `bg-card`, `bg-muted` |
| `bottom-sheet.tsx` | unchanged structure | `size: 'auto' \| 'tall'`, `dismissible` | `z-40`, `bg-foreground/40`, `bg-card`, `text-section-title`, `text-caption` |
| `confirm-dialog.tsx` | `ModalDialog` (`z-50`), `Button` | **new optional `children`** rendered after `description`; `variant: 'destructive' \| 'default'` unchanged | none |
| `status-badge.tsx`, `payment-badge.tsx` | `Badge` | `warning`/`default`/`secondary`/`success`/`destructive` (unchanged map) | icons `size-4` + `strokeWidth={1.75}` (§1 icon scale) |
| `switch.tsx` | bare `role="switch"` button | none | `bg-card`↔`bg-surface` |
| `textarea.tsx` | bare textarea | none | `rounded-control`, `border-input`, shared focus ring — parity with `input.tsx` |

**Why `Card` for the cart line list but `article.isolate` for order rows:** the cart list is
one surface with hairline dividers (reference rhythm: header → list → pinned footer),
whereas each order row is an independent small card with a whole-row link, which needs
`isolate` + `z-10` per DESIGN_SPEC §5/§6.8.

**Why `article.isolate` matters for the order row:** the stretched `<Link className="absolute
inset-0 z-10">` must sit above the row's own content (`pointer-events-none` on media/badges)
and below any in-row action (`z-20`). Without `isolate` the link's `z-10` escapes into the
page stacking context and swallows neighbours' clicks.

---

## 3. DOM & ARIA contract (frozen — `frontend` and `qasec` share this)

### 3.1 Checkout steps (`StorefrontCartPage`)

```
ol[aria-label=<storefront.checkout.stepsLabel>]        <- "مراحل تکمیل سفارش" (test-pinned)
└── li[data-step="1..4"][data-step-state="done|current|upcoming"][aria-current="step" only when current]
    └── section[aria-labelledby=<h2 id>]
        ├── header row: h2#<id>.text-section-title  +  state badge span[aria-hidden]
        └── step body (address list | contact | shipping | payment)
```

- `data-step` stays a **number** (`index` prop), never a slug: the audit selector is
  `li[data-step="1"]`.
- `data-step-state` is the only state carrier for tests; `aria-current="step"` is the
  accessible equivalent for AT.
- The step list renders **only** when `isAuthenticated && items.length > 0`
  (`StorefrontCartPage.tsx:597`). This is the audit's precondition and must not be
  hoisted, wrapped in `hidden`, or rendered as an empty `<ol>`.
- Exactly one `sr-only` sentence per step, and only when it adds information:
  `done` → "<stepsLabel> <n> — <stepDone>"; otherwise no extra text (the visible badge is
  `aria-hidden`, `aria-current` covers `current`). This replaces today's three-way ternary
  that announces upcoming steps twice.
- Step 3 has a **fallback branch** when the shop defines no shipping methods: a plain
  `li[data-step="3"][data-step-state="upcoming"]` with an icon + `h2`. Keep it — it keeps
  the sequence numbered for AT and it is what the audit sees on a shop without shipping.

### 3.2 Cart lines

```
Card(p-0) > ul.divide-y > li[data-testid="cart-line"][data-product-id][data-issue?]
```

- `data-issue` = `serverLine.issue` when `!serverLine.isAvailable` (`insufficient_stock` |
  `product_unavailable`); absent otherwise.
- The issue text is **never** `role="alert"`. It is static derived state, not an event; the
  cart audit forbids `[role=alert]` and forbids a silent total change (BL-3).
- The adjust affordance is a `Button variant="outline" size="sm"` with
  `data-testid="cart-line-adjust"`, rendered only when `issue === 'insufficient_stock' &&
  availableStock > 0`. Its label is `storefront.adjustToAvailable` with the number.
- Stepper: `inline-flex h-11 items-center rounded-control border border-border`; the three
  zones are 44×44 (`Button size="icon"`). At `quantity === 1` the minus button becomes the
  remove button — its accessible name changes to `storefront.removeItem` and the glyph to
  `Trash2`. That behaviour is load-bearing for `test/storefront-cart.test.tsx:366`.

### 3.3 Order timeline (`StorefrontOrderDetailPage`) — do not restructure

```
omitted-when-empty:  Card > h2#<timelineId> + ol[aria-labelledby=<timelineId>]
                     └── li[data-stage="placed|processing|shipped|delivered"][data-stage-state="done|current|upcoming"][aria-current]
                         + optional li[data-stage="cancelled"][data-stage-state="cancelled"]
```

`test/storefront-order-detail.test.tsx:234-254` asserts the accessible list name
(`orders.trackingTimelineTitle` = "روند سفارش"), the `data-stage` **order**, and the
`data-stage-state` sequence. All three are frozen. The stage is always rendered with its
label plus a state word (`orders.stageDone|stageCurrent|stagePending`) ⇒ A6 (no
colour-only status) holds without extra markup. The current stage additionally carries a
`Badge variant="default"` — that badge is additive, the text word is the guarantee.

`main h1` (order number) keeps `tabular-nums` **on the `h1` itself** — the audit selector is
`main h1.tabular-nums`. The order code inside it is LTR-isolated (`§4`).

### 3.4 Error & status policy (`role="alert"` vs `role="status"`)

| Surface | Role | When rendered |
| :--- | :--- | :--- |
| Cart submit / server failure (`formError`) | `alert` | only after a user action (submit, contact-share, validation) |
| Cart "valid / has issues" summary, contact hint, copy success | `status` | derived, polite |
| Per-line stale price/stock | **no role** | static derived state (see 3.2) |
| Address sheet server error | `alert` | after submit only |
| Receipt re-upload error | `alert` | after file selection/submit |
| Cancel error | **inside** `ConfirmDialog` children, `alert` | after confirm tap |
| Order "placed" banner, receipt-submitted banner | `status` | success path |

Rule: `alert` only for a *failed action*, never for a *derived condition*. This is why the
audit's `[role=alert]` count is 0 on the happy path **and** why it would spike on a real
failure — an honest signal, not a vacuous one.

### 3.5 Form contract (DESIGN_SPEC §6.7 + §3)

- Every control has a persistent `<Label htmlFor>` above it; no placeholder-only fields.
- Validation errors: `<p id={`${fieldId}-error`} className="text-caption text-destructive-soft-foreground">`
  and the control carries `aria-describedby={<id>} aria-invalid`. Today the address sheet
  and checkout phone render the `<p>` **without** an `id` and without `aria-describedby`
  (5 sites in `CustomerAddressModal.tsx:220-303`, 1 in `StorefrontCartPage.tsx:776`) — that
  is the A4 gap this chunk closes.
- Inputs/textarea are 16 px (`text-base`) — `input.tsx` already is; `textarea.tsx` is
  aligned in this chunk (§7.5).
- Labels come from existing i18n keys; **no new keys** (parity test).

---

## 4. RTL and number isolation

| Content | Contract |
| :--- | :--- |
| Any price / quantity / count / date / pagination number | `tabular-nums` (never conditional) |
| Phone numbers | `<span dir="ltr" className="inline-block [unicode-bidi:isolate]">` |
| Order codes (`#1024`), postal codes, tracking codes, card numbers, SKUs | same as phone |
| Order number `h1` | `className="tabular-nums text-page-title text-foreground"` on the `h1`, with the formatted code inside `<span dir="ltr" className="inline-block [unicode-bidi:isolate]">` |
| Directional glyphs | `ChevronLeft`/`ChevronDown`/`ArrowRight` authored per LTR and mirrored with `rtl:rotate-180`; never a physically-positioned icon |
| All layout | logical utilities only: `ms-*/me-*/ps-*/pe-*/start-*/end-*/text-start/text-end/rounded-s-*/rounded-e-*` |

`test/rtl-audit.test.ts` scans **all** of `src` for physical classes, so one stray `ml-1`
fails the whole suite. The load-bearing fix in this chunk: the timeline connector's magic
`start-[0.6875rem]` becomes `start-3` (12 px), which matches the `size-6` dot centre and
removes the only arbitrary-value logical offset in the chunk.

Number formatting stays on `formatMoney` / `formatNumber` / `formatOrderCode` /
`formatDate(Time)` from `shared/lib/format`. `typography.test.ts` asserts that every file
importing those and formatting money/order codes contains `tabular-nums` — all three pages
must keep that token string even after the refactor.

---

## 5. Motion

- Sheet: `transition-[transform,opacity] duration-200 ease-out` on `translate-y` (existing).
  `ConfirmDialog` inherits `ModalDialog` (no animation).
- Press feedback: `active:scale-[0.98] transition-transform duration-150` on primary CTAs.
- Every animated element carries `motion-reduce:transition-none`. No new keyframes, no
  layout-animating properties, no new CSS.

---

## 6. z-layer and overlay nesting

| Layer | Class | This chunk |
| :--- | :--- | :--- |
| Card isolation | `isolate` | order row `article` |
| Card stretched link | `z-10` | order row `<Link className="absolute inset-0 z-10">` |
| Card action slot | `z-20` | (none in this chunk; chevron is decorative) |
| Sticky chrome | `z-30` | `StickyActionBar` (unchanged) |
| Overlays / sheets | `z-40` | **`BottomSheet` scrim+panel (changed from `z-50`)** |
| Modals / dialogs | `z-50` | `ModalDialog` ⇒ `ConfirmDialog` (unchanged) |

Decision: `bottom-sheet.tsx` moves to `z-40` because DESIGN_SPEC §5 is explicit and the
sheet is not a modal dialog. **Nesting check:** the only dialog that can appear while a
sheet exists is the delete-address confirm, and the address sheet is closed before that
path can run (the confirm is triggered from the address list, and saving/closing the sheet
unmounts it — `StorefrontCartPage.tsx:1170-1198`). So `z-40 < z-50` never has to be
resolved at runtime; if a future flow does nest them, the dialog wins, which is the correct
order.

`StickyActionBar` keeps `hidden={overlayCount > 0}` (`useOverlayCount`): two bottom bars
never stack (ADR-0004 O-9).

---

## 7. Per-page design and bundle-reduction plan

### 7.1 Legacy class debt being paid (measured, per file)

| File | `type-title` | `type-caption` | `bg-surface` | `bg-surface-elevated` | `text-success` | `border-border-strong` | total |
| :--- | --: | --: | --: | --: | --: | --: | --: |
| `StorefrontCartPage.tsx` | 4 | 9 | 3 | 6 | 4 | 1 | **27** |
| `StorefrontOrderDetailPage.tsx` | 7 | 5 | 2 | 1 | 5 | 0 | **20** |
| `CustomerAddressModal.tsx` | 0 | 8 | 0 | 0 | 0 | 0 | **8** |
| `bottom-sheet.tsx` | 1 | 1 | 1 | 0 | 0 | 0 | **3** |
| `switch.tsx` | 0 | 0 | 1 | 0 | 0 | 0 | **1** |
| others (orders, confirm, badges, textarea) | 0 | 0 | 0 | 0 | 0 | 0 | **0** |
| **total** | 12 | 23 | 7 | 7 | 9 | 1 | **59** |

Mapping (no judgement calls left): `bg-surface`→`bg-card`, `bg-surface-elevated`→`bg-muted`,
`text-success`→`text-success-foreground`, `border-border-strong`→`border-border`,
`type-title`→`text-page-title` on a page `h1` / `text-section-title` on a card `h2`,
`type-caption`→`text-caption`. Zero occurrences may remain; `index.css` is deleted in
Chunk 5 and these names die with it.

### 7.2 `/s/:shopSlug/cart` — 31.29 kB raw / 7.33 kB gzip → target ≤ 28.5 kB / ≤ 6.6 kB

**Structure (top → bottom, mirroring `cart-summary.ref.tsx`):**

1. `header` — `h1.text-page-title` + `Button variant="ghost" size="sm"` clear-cart
   (`text-destructive-soft-foreground`).
2. Line list — one `Card className="divide-y divide-border p-0"` around a `ul`.
3. `form` — `ol` of 4 `CheckoutStep`s (address → contact → shipping → payment).
4. Note disclosure — `details`-free `role="region"` toggle (keep: it holds local state and
   `aria-expanded`; already compliant).
5. Summary — one `<dl>` with subtotal / shipping / total, then the validation status line.
6. `StickyActionBar` — **switch to the `summary` slot**: totals summary + one submit button
   (today it passes the summary as bare children, which trips the legacy call shape).

**Deletions (this is where the bytes come from):**

| Delete | Lines today | Est. gzip |
| :--- | :--- | --: |
| Outer `div.mx-auto.max-w-3xl` wrapper — `StorefrontLayout` `<main>` is already `mx-auto w-full max-w-md px-4 … lg:max-w-3xl` (`StorefrontLayout.tsx:303-305`); the page re-applies the same box | `:456` | ~40 B |
| Three near-identical selection-row blocks (address `:626-634`, shipping `:807-821`, payment `:889-901`/`916-928`) → two local components (`OptionRow` with radio dot + trailing actions, `ChoiceRow` with `aria-pressed`) | ~90 lines | ~450 B |
| Per-line `Card` wrapper (`:485-592`) → `ul > li` inside one card; the `cn()` ternary for `hasIssue` moves to `data-issue` + one class | ~10 lines | ~120 B |
| Step-3 fallback `<li>` + `<section>` + `<h2>` (`:869-876`) → reuse the collapsed step shell with `data-step={3}` | 8 lines | ~90 B |
| `CheckoutStep`'s duplicated state announcement (visible badge **and** 3-way `sr-only` ternary, `:107-126`) → one badge + one conditional sentence | ~8 lines | ~120 B |
| Card-to-card panel (`:942-990`) flattened to `dl` + copy `Button` (the 3-field label/`strong` grid becomes one line) | ~15 lines | ~150 B |
| Icons no longer rendered after the refactor: `UserRound`, `Banknote`, `CheckCircle2`, `ShoppingBag`, `Truck` (share-phone/step-3/payment/summary icons collapse to text or to an already-imported glyph) | imports `:13-21` | ~300 B |
| Legacy class rewrites (§7.1) + `Card`/`CardHeader` import trimming | throughout | ~60 B |
| **Total** | | **≈ −1,330 B** |

Growth allowed: `OptionRow`/`ChoiceRow` local components (~250 B), tokens on new nodes (~50 B).
Net ≈ **−1,0 kB** for this chunk, i.e. 7.33 → ≈6.3 kB.

**Not deleted (behaviour):** auto-select effects for address/shipping/payment
(`:222-265`), the `validate` query keyed on `cartSignature`, the manual re-validate button
(kept as `variant="outline" size="sm"` in the summary block — it is the shopper's only
manual "check prices again" affordance), the anon "log in to checkout" `Card`, the
`ConfirmDialog` for deleting an address, and the `?placed=1` redirect target.

### 7.3 `/s/:shopSlug/orders/:orderId` — 19.83 kB raw / 5.09 kB gzip → target ≤ 17.5 kB / ≤ 4.5 kB

**Structure:** back link → placed banner → summary card (`h1` + badges + `<dl>` totals + note)
→ timeline card → card-to-card card (countdown badge, rejection alert, receipt form, receipt
preview) → tracking card → delivery card → items card → cancel action → history `<details>`.

**One new local component:** `SectionCard({ title, icon: Icon, tone?, badge?, children })`
replaces six hand-rolled `<Card><div className="flex items-center gap-2"><Icon/><h2
className="type-title">` headers (`:390-393, 473-492, 643-647, 693-699, 735-736, 832-838`).
`tone` maps to the existing border tints (`border-primary/30`, `border-success/30`,
`border-destructive/30`) so the `cn()` ternary lives in one place.

**Deletions:**

| Delete | Lines | Est. gzip |
| :--- | :--- | --: |
| Inline cancel card (`showCancelBox` branch: warning block + Label/Input + alert + 2 buttons) — replaced by `ConfirmDialog` with a `children` slot | `:757-827` (~55 lines) | ~450 B |
| Six hand-rolled section headers → `SectionCard` | ~40 lines | ~300 B |
| Duplicate receipt-open link (`Button asChild` + external `<a>`): keep the thumbnail button (Lightbox) and one external-link `Button` | `:630-635` | ~120 B |
| `MapPin`/`CreditCard`/`Truck`/`ShoppingBag` glyphs that remain only to decorate a section title → `SectionCard` accepts an icon, so an unused import per dropped section goes | imports `:2-17` | ~200 B |
| Legacy class rewrites (§7.1) | throughout | ~60 B |
| **Total** | | **≈ −1,130 B** |

Growth: `SectionCard` (~200 B), `ConfirmDialog` import (~40 B, shared with the cart chunk),
`aria-describedby` ids (~30 B). Net ≈ **−0,85 kB**, i.e. 5.09 → ≈4.2 kB.

**Cancel flow (A7):** `Button variant="destructive"` → `ConfirmDialog` (`z-50`,
`variant="destructive"`, `busy={cancelMutation.isPending}`) whose children hold
`Label htmlFor="cancel-reason"` + `Input` + the `alert` error. Confirm ⇒
`cancelMutation.mutate()`; success ⇒ invalidate `storefront-order-detail`, `storefront-orders`,
`storefront-products` (already the case). The dialog is the *only* mutation gate: no
`onClick` may call the mutation directly.

### 7.4 `/s/:shopSlug/orders` — 3.41 kB raw / 1.38 kB gzip → target ≤ 3.6 kB / ≤ 1.5 kB (grows, deliberately)

The row grammar is the merchant manifest's (id over title, meta line, status pill,
chevron), but it is structural only — no merchant typography, no table header, no KPI.

```
div.space-y-4
├── header: h1.text-page-title + Button(outline, sm) refresh
└── [groups]  section[data-testid="orders-group"][data-status]
    ├── header: h2.text-section-title + span.tabular-nums.text-caption count
    └── ul[data-testid="orders-list"] > li[data-testid="order-row"][data-order-id][data-status]
        └── article.relative.isolate.rounded-card.border.bg-card
            ├── content (pointer-events-none where visual only): order code (primary, tabular,
            │   LTR-isolated) + OrderStatusBadge + PaymentStatusBadge over date · city / tracking
            ├── chevron slot aligned to `end-3` (rtl:rotate-180), decorative
            └── a.absolute.inset-0.z-10[href="/s/<slug>/orders/<id>"] + sr-only label
```

Grouping rationale (Q-C3-2): 20 server-paginated rows cannot be scanned without structure,
a fixed status order makes the page deterministic for the audit's 3 fixture orders
(pending / confirmed / cancelled — each `OrderStatusBadge` variant on screen), and it turns
the row into (pill + code) instead of (pill + code + "view details" button), which is what
deletes the per-row `Eye` icon and two `Button` wrappers.

Deletions: per-row `Card` + `Button asChild variant="outline" size="sm"` + `Eye` icon
(`:118-128`) ≈ −200 B; keep `Pagination` (server page state) and the three state views.
Growth: grouping + `data-*` + stretched link ≈ +350 B. Net **+0.15 kB** — accepted because
this chunk's total is still negative and the list page is the cheapest of the three.

### 7.5 Primitives

| File | Change | Bytes |
| :--- | :--- | --: |
| `bottom-sheet.tsx` | `z-50`→`z-40`; scrim `bg-black/55`→`bg-foreground/40`; `bg-surface`→`bg-card`; `type-title`→`text-section-title`; `type-caption`→`text-caption`. Structure, props, motion, `useOverlayBehaviour` wiring untouched. | ≈ −20 B |
| `confirm-dialog.tsx` | add optional `children?: ReactNode` rendered after the description inside the existing `space-y-4` column. No default change for existing callers (cart's delete-address). | +90 B |
| `status-badge.tsx`, `payment-badge.tsx` | icon `size-3.5`→`size-4`, add `strokeWidth={1.75}` (§1 icon scale + uniform stroke). Map and i18n keys unchanged. | ≈ +10 B each |
| `switch.tsx` | `bg-surface`→`bg-card`. | 0 |
| `textarea.tsx` | `rounded-lg`→`rounded-control`; `border-border`→`border-input`; focus ring parity with `input.tsx` (`focus-visible:ring-2 ring-ring ring-offset-2 ring-offset-background`, drop `focus-visible:outline-2`). API unchanged. | +30 B |

The `bottom-sheet` scrim change is the whole of gate 3: it removes the project's last
`tokens:check` warning **without** an allow comment, because `bg-foreground/40` is a token
alpha and the exact pattern `cart-summary.ref.tsx:55` already uses.

### 7.6 Net budget projection — measured result, with the projection kept on the record

The `projected` columns are what this section budgeted at Gate 1. The `measured` columns
are the outcome, re-measured independently by `qasec` and `default` against a clean
`git archive HEAD` baseline build (not the working tree).

| Chunk | gzip at baseline (HEAD) | projected after | **measured after** | Δ raw (measured) | Δ gzip projected | **Δ gzip measured** |
| :--- | --: | --: | --: | --: | --: | --: |
| `StorefrontCartPage` | 7,294 B | ≈6.3 kB | **7,474 B** | −1,327 B | ≈ −1,000 B | **+180 B** |
| `StorefrontOrderDetailPage` | 5,130 B | ≈4.2 kB | **5,286 B** | −127 B | ≈ −850 B | **+156 B** |
| `StorefrontOrdersPage` | 1,415 B | ≈1.5 kB | **1,842 B** | +1,150 B | ≈ +150 B | **+427 B** |
| three routes combined | 13,839 B | — | **14,602 B** | — | ≈ −1,700 B | **+763 B** |
| shared primitives (inside the per-route figures above) | — | ≈0 | — | — | ≈0 | −377 B (`switch`) + 599 B (`confirm-dialog` chunk) |
| **total JS** | **288,384 B** | **≈286,600 B** | **289,475 B** | — | **≈ −1,800 B** | **+1,091 B** |

Hard ceiling 291,840 B ⇒ **2,365 B headroom** at the end of Chunk 3. The ceiling holds and
no gate failed (`bundle:check` PASS on all three routes), but the intake rule this section
was written against — "net negative ≥ 1,000 B" for the three routes — was **not met**
(actual: +763 B).

**Why the projection missed.** The deletions were real but they were sized in the wrong
unit. Deleting the duplicated option/field markup cut **raw** bytes (−1,327 B on the cart,
−127 B on order detail) while barely moving **compressed** bytes, because gzip/LZ77 had
already encoded those repeated blocks as back-references — a byte that costs ~900 raw
bytes to restore can cost a few hundred gzip bytes to lose. That is the whole of the
cart's +180 B: −1,327 raw bought +180 gzip. The second miss is a shared chunk that this
section never costed properly: the extracted `confirm-dialog` module costs **599 B gzip**
where §7.5 budgeted ~40 B, and the code split that produced it also *moved* `switch` by
−377 B. Net of the two, the "free" primitives item was neither free nor additive-by-file.
The rule this establishes: **a bundle delta must always name its baseline.** "+180 B" and
"−1,327 B" describe the same edit; only the compression unit and the baseline build
(a clean `git archive HEAD`, not a dirty working tree) make the number falsifiable.

**Chunk 4 headroom (operative) — superseded 2026-12-02.** The 2,365 B figure below was
correct at the end of Chunk 3, but the post-merge CI e2e fix (`c26e97a`, the order-detail
`h1` accessible-name restoration + regression pin) consumed a further **64 B**. The
measured value at `main` @ `8ab79b92` (PR #21 merge) is:

| Asset | Measured (gzip -9) | Hard max | Headroom |
| :--- | --: | --: | --: |
| entry `index-*.js` | 123,779 B | 128,000 B | 4,221 B |
| **total JS** | **289,539 B** | **291,840 B** | **2,301 B** |
| CSS | 9,009 B | 9,728 B | 719 B |

**Chunk 4 planning budgets against 2,301 B, not 2,365 B.** The authoritative per-file
allocation, the shrink levers (L1–L6) and the measurement protocol live in
`docs/decisions/adr-chunk4-merchant-panel.md` §4, whose allocation sums to +2,150 B and
leaves **151 B unallocated** as CI contingency. Any route estimate above 2,301 B is a
hard-ceiling failure, not a warning. The rest of this section is the historical ledger
only.

`frontend` must run `bundle:check` **after each page**, not at the end (a single page can
be reverted cheaply; the aggregate cannot). CSS stays at 9,048 B (no CSS added).

---

## 8. What NOT to do (binding for `frontend` and `qasec`)

1. **No new dependency.** No `@radix-ui/react-dialog|accordion|sheet|popover`, no
   `headlessui`, no `vaul`, no `framer-motion`, no icon package beyond `lucide-react`.
   The overlay layer already exists (`useOverlayBehaviour`); re-implementing focus trap,
   scroll lock or BackButton is a regression, not a feature.
2. **No new `design-tokens-allow` comment.** Anywhere. The gate passes on token classes.
3. **No raw colour**, no `text-white`/`bg-white`/`text-black`/`bg-black`, no hex, no
   `rgb()/hsl()/oklch()` — 0 errors **and** 0 warnings is the gate.
4. **No physical directional class**: no `ml-*`, `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*`,
   `text-left`, `text-right`, `border-l-*`, `border-r-*`, `rounded-l-*`, `rounded-r-*`.
   `test/rtl-audit.test.ts` scans the whole `src`.
5. **No `100vh`** — `dvh` only (`85dvh`, `90dvh`), and never `h-screen`.
6. **No arbitrary z-index** (`z-[999]`), no `z-60+`; the scale is 10/20/30/40/50 only.
7. **No new i18n keys** and no edited `locales/*.json` (parity test fails otherwise).
8. **No edits outside the 10 files** — in particular not `cart-store.ts`,
   `StorefrontCartProvider.tsx`, `cart-context.ts`, `layout`, `dialog.tsx`, `index.css`,
   `tokens.css`, `router.tsx`, `ui-visual-audit.mjs`, or any existing test.
   **Reconciliation with EXECUTION_PLAN §7 gate 15** (which asks the PR body to list "any
   test edited with reason"): editing an existing test that pins a now-superseded contract
   **is** allowed when (a) the edit strengthens the assertion, (b) the edit is named in the
   PR body with its reason, and (c) the old assertion is not relaxed — the worked example is
   `frontend/scripts/check-design-tokens.test.mjs`, where the Chunk-2 `STRICT_DIRS` keep-list
   is replaced by the Chunk-3 folder-strict contract and `bottom-sheet.tsx` moves from
   `warning` to `error`. Everything else in this item stays untouchable.
9. **No business-logic rewrite**: the `Idempotency-Key` stays a header; the validate body
   stays `{items[{productId,quantity}], shippingMethodId}`; the order body keeps its exact
   shape; no client-side re-clamping of quantity because the server returned a smaller
   stock (BL-3).
10. **No "helpful" auto-fix** of a stale line (e.g. silently applying `availableStock`).
11. **No `role="alert"` for derived conditions** (§3.4) and no `aria-live` regions other
    than the `role="status"` lines already present.
12. **No re-implementing** `sticky` positioning, `showModal`, `dialog` element, or a scroll
    lock — `StickyActionBar` and `useOverlayBehaviour` own those.
13. **No `@apply`, no new CSS file, no Tailwind config change, no new `cva` variant** on a
    shared primitive (the only API addition allowed is `ConfirmDialog.children`).
14. **No deletion of the step-3 fallback branch, the anon cart card, or the manual
    re-validate button** — each is a state a real shopper hits (no shipping methods
    configured, logged out, price drift).
15. **No touching the order timeline's `ol`/`li` structure or its `aria-labelledby`** —
    existing tests pin the accessible name and the `data-stage` order.

---

## 9. Shared test contract — fixtures and selectors

This section is the single source of truth shared by `frontend` (implements + writes
fixtures) and `qasec` (audits + verifies). Any selector change here is a contract change
and must be reviewed by `architect`.

**Fixture schema is enforced in Node** by `src/test/audit-fixtures.test.ts` before Chromium
starts. Non-negotiable rules for the three new files:

- top-level keys ⊆ `{name, session, storage, api, expect, interact}`; `name`, `session`,
  `api`, `expect` are **required** (`session: null` for the anonymous case only);
- `expect` keys ⊆ `{selector, min, url, forbid}`; `selector` non-empty; `min` integer ≥ 1;
- every `api[].path` starts with `/api/v1/`; `method` ∈ GET/POST/PATCH/PUT/DELETE;
- **every `id` field anywhere** must be a UUID **v4** (third group `4…`, fourth `[89ab]…`);
- `storage.sessionStorage` must **not** seed `telegram-crm:lang`, `telegram-crm:theme`
  (mode keys belong to the harness) or `telegram-crm:session` (that goes in `session`);
- no `password` key or value anywhere;
- a non-null `session` must pass `isValidSession()` and carry an explicit `activeTenant`.

### 9.1 `frontend/scripts/audit-fixtures/storefront-cart.json`

Route: `/s/noor-gallery/cart` — command in EXECUTION_PLAN §Chunk 3(d), row 1.

```jsonc
{
  "name": "storefront-cart",
  "session": {                      // seeded into telegram-crm:session before bootstrap
    "accessToken": "audit-token-storefront",
    "expiresAt": "2027-01-01T00:00:00.000Z",
    "user": { "id": "<uuid-v4>", "telegramUserId": 100000001, "firstName": "Noor",
              "lastName": "Shopper", "username": "audit_bot", "languageCode": "fa" },
    "tenants": [],
    "activeTenant": null            // explicit; storefront auth needs only accessToken
  },
  "storage": {
    "sessionStorage": {
      "telegram-crm:cart:noor-gallery": {
        "items": [                    // exactly the CartItem shape (cart-store.ts:1-9)
          { "productId": "<uuid-v4>", "name": "قهوه اسپرسو نور", "nameEn": "Noor Espresso",
            "unitPrice": 1850000, "stock": 12, "imageUrl": null, "quantity": 2 },
          { "productId": "<uuid-v4>", "name": "قهوه ترک", "nameEn": "Turkish Coffee",
            "unitPrice": 980000, "stock": 8, "imageUrl": null, "quantity": 1 }
        ],
        "idempotencyKey": "audit-cart-0001"
      }
    }
  },
  "api": [
    /* 1 */ { "method": "POST", "path": "/api/v1/auth/telegram", "status": 200, "json": { …same session shape… } },
    /* 2 */ { "method": "GET",  "path": "/api/v1/storefront/noor-gallery", "status": 200, "json": { "id": "<uuid-v4>",
              "slug": "noor-gallery", "name": "گالری نور", "defaultLanguage": "fa", "currency": "IRR",
              "logoUrl": null, "defaultProductImageUrl": null, "requireOrderApproval": false,
              "enableCardToCard": true, "enablePayOnDelivery": true, "cardNumber": null,
              "cardHolderName": null, "bankName": null, "paymentExpiryMinutes": 60, "miniAppUrl": null } },
    /* 3 */ { "method": "GET",  "path": "/api/v1/storefront/noor-gallery/shipping-methods", "status": 200,
              "json": [ { "id": "<uuid-v4>", "name": "پیک", "description": null,
                          "estimatedDaysText": "۱ روز", "cost": 50000, "freeAboveAmount": 3000000,
                          "isPayAtDestination": false } ] },
    /* 4 */ { "method": "GET",  "path": "/api/v1/storefront/noor-gallery/addresses", "status": 200,
              "json": [ { "id": "<uuid-v4>", "title": "خانه", "recipientName": "نور محمدی",
                          "phone": "+989121234567", "province": "تهران", "city": "تهران",
                          "addressLine": "خیابان آزادی، پلاک ۵", "plaque": "5", "unit": null,
                          "postalCode": "1234567890", "isDefault": true } ] },
    /* 5 */ { "method": "POST", "path": "/api/v1/storefront/noor-gallery/cart/validate", "status": 200,
              "json": { "isValid": true, "subtotalAmount": 4680000, "shippingAmount": 0,
                        "totalAmount": 4680000, "isShippingPayAtDestination": false,
                        "items": [ { "productId": "<line-1-uuid>", "quantity": 2, "unitPrice": 1850000,
                                     "availableStock": 12, "isAvailable": true, "issue": null },
                                   { "productId": "<line-2-uuid>", "quantity": 1, "unitPrice": 980000,
                                     "availableStock": 8,  "isAvailable": true, "issue": null } ] } }
  ],
  "expect": {
    "selector": "li[data-step=\"1\"], main h1",
    "min": 2,                        // one of each ⇒ step list rendered AND page heading present
    "url": null,
    "forbid": ["[role=alert]", "[aria-busy=true]"]
  }
}
```

Notes for `frontend`:
- Stubs 1–5 are the complete set the route can call. Anything unstubbed returns **501** and
  lands in `unmatchedApi`, failing the run — that is the point.
- `cart/validate` must return `isValid: true` with lines matching the seeded cart, otherwise
  the submit CTA renders disabled and the picture is not the happy path (`:1157`).
- `expect.min: 2` on a two-selector list is the documented way to assert both markers with
  one command; `--expect 'li[data-step="1"]' --expect-min 1` is the equivalent single-marker
  override if `qasec` prefers it.
- The C3 delta from §7 applies here: **deleting `storage.sessionStorage` or the `items`
  array must turn the run red** (`li[data-step="1"]` disappears because
  `items.length === 0` short-circuits to the empty state at `:410-425`). `qasec` proves it
  once with a deliberate red run and quotes the failure.

### 9.2 `frontend/scripts/audit-fixtures/storefront-orders.json`

Route: `/s/noor-gallery/orders`.

```jsonc
{
  "name": "storefront-orders",
  "session": { …same shape as 9.1, activeTenant: null… },
  "api": [
    { "method": "POST", "path": "/api/v1/auth/telegram", "status": 200, "json": { …session… } },
    { "method": "GET",  "path": "/api/v1/storefront/noor-gallery", "status": 200, "json": { …shop… } },
    { "method": "GET",  "path": "/api/v1/storefront/noor-gallery/orders", "status": 200,
      "json": { "items": [
        { "id": "44444444-4444-4444-8444-444444444441", "orderNumber": 1024, "status": "Pending",
          "paymentStatus": "AwaitingReceipt", "placedAt": "2026-11-20T09:12:00.000Z",
          "shippingCity": "تهران", "trackingCode": null, "totalAmount": 4680000, "currency": "IRR" },
        { "id": "44444444-4444-4444-8444-444444444442", "orderNumber": 1023, "status": "Confirmed",
          "paymentStatus": "Verified", "placedAt": "2026-11-18T14:40:00.000Z",
          "shippingCity": "شیراز", "trackingCode": "IR-99887766", "totalAmount": 2100000, "currency": "IRR" },
        { "id": "44444444-4444-4444-8444-444444444443", "orderNumber": 1022, "status": "Cancelled",
          "paymentStatus": "NotRequired", "placedAt": "2026-11-10T08:05:00.000Z",
          "shippingCity": "تهران", "trackingCode": null, "totalAmount": 980000, "currency": "IRR" }
      ], "page": 1, "pageSize": 20, "total": 3 } }
  ],
  "expect": {
    "selector": "a[href*=\"/orders/\"], main h1",
    "min": 4,                        // 3 rows + the h1 (≥3 anchors is the §d marker)
    "url": null,
    "forbid": ["[role=alert]", "[aria-busy=true]"]
  }
}
```

Three orders across `Pending` / `Confirmed` / `Cancelled` put every `OrderStatusBadge`
variant that matters on screen in one shot (§Chunk 3(d) precondition). Note the `id`s are
valid **v4** UUIDs (`4444…8444…`); `12345678-…` would fail `audit-fixtures.test.ts`.

### 9.3 `frontend/scripts/audit-fixtures/storefront-order-detail.json`

Route: `/s/noor-gallery/orders/44444444-4444-4444-8444-444444444444`.

```jsonc
{
  "name": "storefront-order-detail",
  "session": { …same shape… },
  "api": [
    { "method": "POST", "path": "/api/v1/auth/telegram", "status": 200, "json": { …session… } },
    { "method": "GET",  "path": "/api/v1/storefront/noor-gallery", "status": 200, "json": { …shop… } },
    { "method": "GET",  "path": "/api/v1/storefront/noor-gallery/orders/44444444-4444-4444-8444-444444444444",
      "status": 200, "json": {
        "id": "44444444-4444-4444-8444-444444444444", "orderNumber": 1024, "status": "Confirmed",
        "paymentStatus": "Verified", "paymentMethod": "PayOnDelivery",
        "placedAt": "2026-11-20T09:12:00.000Z", "shippedAt": null,
        "subtotalAmount": 4680000, "shippingAmount": 0, "totalAmount": 4680000, "currency": "IRR",
        "isShippingPayAtDestination": false, "note": null,
        "recipientName": "نور محمدی", "recipientPhone": "+989121234567",
        "shippingMethodNameSnapshot": "پیک", "shippingAddressSnapshot": "خیابان آزادی، پلاک ۵",
        "shippingPostalCode": "1234567890", "carrierName": null, "trackingCode": null,
        "receiptUrl": null, "paymentExpiresAt": null, "paymentRejectionReason": null,
        "items": [ { "id": "<uuid-v4>", "productNameSnapshot": "قهوه اسپرسو نور",
                     "quantity": 2, "unitPrice": 1850000, "lineTotal": 3700000 } ],
        "statusHistory": [                                  // 2 events ⇒ "2-event timeline"
          { "id": "<uuid-v4>", "fromStatus": null, "toStatus": "Pending",
            "reason": "Order placed.", "occurredAt": "2026-11-20T09:12:00.000Z" },
          { "id": "<uuid-v4>", "fromStatus": "Pending", "toStatus": "Confirmed",
            "reason": "auto_confirmed", "occurredAt": "2026-11-20T09:13:00.000Z" }
        ] } }
  ],
  "expect": {
    "selector": "main h1.tabular-nums, main ol > li",
    "min": 5,                        // 1 h1 + ≥4 timeline stages (audit marker is ≥2)
    "url": null,
    "forbid": ["[role=alert]", "[aria-busy=true]"]
  }
}
```

The `h1` marker must include the `.tabular-nums` class **in the selector**, exactly as
§Chunk 3(d) writes it, so a regression that drops the class fails the precondition rather
than the eyeball review.

### 9.4 Selector contract for the two new tests

#### `src/test/storefront-orders-list.test.tsx`

| Target | Selector | Assertion |
| :--- | :--- | :--- |
| list container | `[data-testid="orders-list"]` | one per status group; rows render inside |
| group | `[data-testid="orders-group"][data-status="Pending"]` | groups appear in the fixed order `Pending, Confirmed, Preparing, Shipped, Delivered, Cancelled`, empty groups absent |
| group count | `[data-testid="orders-group-count"]` | `tabular-nums`, equals rows in that group |
| row | `[data-testid="order-row"][data-order-id="<id>"]` | one per item, in server order within a group |
| row link | `getByRole('link', { name: /۱۰۲۴|1024/ })` + `href === /s/<slug>/orders/<id>` | whole-row navigation, order code is the accessible name |
| status pairing | `getByRole('status')`-free: assert the pill's text content equals `orders.statuses.<Status>` | A6 — never colour only |
| pagination | `[data-testid="orders-pagination"]` | `total > pageSize` renders; clicking next calls the endpoint with `page=2` (query captured in the `apiClient.GET` mock) |
| refresh | `getByRole('button', { name: 'به‌روزرسانی' })` (i18n `common.refresh`) | triggers refetch of the current page |
| empty / error | `EmptyState` (`storefront.myOrdersEmpty`) and `ErrorState` retry | unchanged behaviour |

#### `src/test/cart-checkout-steps.test.tsx`

| Target | Selector | Assertion |
| :--- | :--- | :--- |
| step list | `getByRole('list', { name: 'مراحل تکمیل سفارش' })` | rendered only when authenticated **and** cart non-empty; absent for an anonymous session with a seeded cart |
| step node | `li[data-step="1..4"]` | `data-step` is the numeric index; `data-step-state` ∈ {`done`,`current`,`upcoming`} |
| gating | `li[data-step="2"]` inner control disabled/focusable per address presence | step 1 `current` until an address exists, then step 2 `current` |
| keyboard order | `user.tab()` from the page heading | focus reaches step-1 controls before step-2 controls (DOM order == visual order), stepper buttons are 44 px (`min-h-11` class present) |
| labelled fields | `getByLabelText('شماره تماس (اختیاری)')` (`storefront.phoneLabel`) + `aria-describedby` on invalid phone | error `<p>` id matches, `aria-invalid="true"` |
| submit gate | `getByRole('button', { name: 'ثبت نهایی سفارش' })` | disabled while `validation.isValid === false`; enabled when true |
| idempotency | `POST …/orders` request header `Idempotency-Key` | equals the seeded `idempotencyKey` (C3-A2 companion assertion; the store-level proof stays in `storefront-cart.test.tsx`) |

#### Existing selectors that must keep working (regression wall)

| Test file | Selector it pins | Consequence for this chunk |
| :--- | :--- | :--- |
| `storefront-cart.test.tsx` | `ol` name `مراحل تکمیل سفارش`; `li[data-step][data-step-state]`; button `شماره من`; heading `خلاصه پرداخت`; button `ثبت نهایی سفارش`; button `افزایش تعداد`; `افزودن آدرس جدید`; dialog on address sheet | the step contract (§3.1), the summary `h2`, and both CTA labels are frozen |
| `storefront-cart.test.tsx:116-131` | `localStorage.length === 0`, `sessionStorage['telegram-crm:cart:noor-gallery']` | no persistence change; do not "migrate" to `localStorage` |
| `storefront-order-detail.test.tsx` | `getByRole('list', { name: 'روند سفارش' })`; `li[data-stage][data-stage-state]` order; heading level 1; buttons `کپی کد رهگیری`; receipt lightbox dialog | the timeline (§3.3) and copy labels are frozen |
| `customer-address-sheet.test.tsx` | `getByRole('dialog')` name = sheet title; `getByLabelText` on 8 fields; advanced toggle `aria-expanded`/`aria-controls` | label↔input wiring and the disclosure stay; `aria-describedby` is additive |
| `bottom-sheet.test.tsx`, `overlay-behaviour.test.tsx` | overlay arbiter behaviour (Escape, BackButton, scroll lock, focus restore) | no assertion on `z-*`/scrim colour ⇒ the `z-40`/`bg-foreground/40` change is behaviour-neutral (verified: no `z-50`/`bg-black` assertion in either file) |
| `typography.test.ts` | every file importing `formatMoney`/`formatOrderCode` contains `tabular-nums` | keep the class in all three pages |
| `rtl-audit.test.ts` | no physical directional class anywhere in `src` | logical utilities only (§8.4) |
| `audit-fixtures.test.ts` | schema, UUID-v4 ids, `isValidSession()` round-trip, reserved storage keys | §9.1–9.3 rules |
| `i18n-parity.test.ts` | `fa`/`en` key parity | no new keys |

---

## 10. Consequences, debt, follow-ups

**Positive**

- `tokens:check` reaches `0 error(s), 0 warning(s)` and both storefront folders become
  folder-strict — a real gate, not a file allow-list.
- 59 legacy alias occurrences retired before Chunk 5 deletes `index.css`, so the CSS
  deletion becomes a pure deletion (EXECUTION_PLAN R3 mitigation).
- **Measured, not projected:** ≈ −1.8 kB gzip was expected; the outcome is **+1,091 B** total JS
  (288,384 → 289,475 B) and Chunk 4 inherits **2,365 B** headroom, not ~5.2 kB — **superseded
  2026-12-02 to 2,301 B at `main` @ `8ab79b92`; the operative Chunk 4 allocation is
  `adr-chunk4-merchant-panel.md` §4.1.** See §7.6 — a raw-byte win
  does not convert to gzip bytes, and the extracted `confirm-dialog` chunk costs 599 B.
- Three routes get the same overlay/typography/error contracts as Chunks 1–2, so a later
  "add a sheet" or "add a form field" is copy-paste, not spelunking.

**Debt accepted (recorded, not hidden)**

| ID | Debt | Owner / when |
| :--- | :--- | :--- |
| T-C3-1 | Two scrims coexist: `dialog.tsx` keeps `bg-black/55` + its existing `design-tokens-allow`, `bottom-sheet.tsx` uses `bg-foreground/40`. | Chunk 5 introduces a `--scrim` token and deletes the allow comment. |
| T-C3-2 | `StorefrontCartPage` still holds checkout state (phone, note, selections) in `useState` rather than a reducer. | Not worth the churn now; revisit only if a step is added. |
| T-C3-3 | `switch.tsx` and `textarea.tsx` are hand-rolled while `input.tsx`/`button.tsx` are `cva`-based. | Chunk 5 can fold them into `cva`; no API change planned. |
| T-C3-4 | Orders list grouping is client-side over one server page (20 rows); a status with >20 orders needs `?status=` on the API. | Backend change, out of scope; flagged to `default`. |

**Verification plan (what `qasec` must actually run, in order)**

1. `pnpm --dir frontend typecheck && lint && tokens:check` → `0/0`.
2. `pnpm --dir frontend test` → all green, with the 2 new files counted.
3. `pnpm --dir frontend build && bundle:check` → all three PASS, total JS ≤ 287,400 B.
4. `ui:audit` ×3 routes (§9 fixtures) in all 4 modes → `PASS`, `unmatchedApi: []`,
   `precondition.pass: true`.
5. Honest-failure run: drop `storage.sessionStorage` from `storefront-cart.json` →
   the cart run must exit 1 with a `precondition` failure naming `li[data-step="1"]`.
6. Real-stack smoke (gate 9) + contact sheet to the owner (gate 10).
