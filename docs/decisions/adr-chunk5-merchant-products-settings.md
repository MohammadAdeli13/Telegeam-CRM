# ADR — Chunk 5: merchant products + settings, legacy CSS deletion

- Status: **ratified (Gate 1 approved 2026-12-02 by `default`)**
- Supersedes nothing; closes `ADR-0004` migration and `adr-chunk3-cart-checkout-orders.md` §7.6's headroom ledger.
- Contract: `docs/requests/chunk5-merchant-products-settings.md`
- Plan: `docs/ui-reference/EXECUTION_PLAN.md` §Chunk 5, §7 (gate 6), §11.2/§11.3

## 1. Context

Chunks 1–4 migrated the shell, auth/onboarding, storefront and three merchant screens. Chunk 5 is the last UI
chunk and the **destructive** one: it rebuilds the two remaining merchant screens (`/merchant/products`,
`/merchant/settings`), deletes the v0.2.5 stylesheet from `frontend/src/index.css`, ports the surviving legacy
names into `src/styles/tokens.css` as aliases, drops the CSS ceiling 9,728 → 8,704 B, and collapses
`STRICT_DIRS` to four folder entries.

Measured state at `main` @ `50c0ed0` (`pnpm build` + `bundle:check`, gzip -9):

| Budget | Now | Ceiling | Headroom |
| :--- | --: | --: | --: |
| Entry JS | 123,782 B | 128,000 B | 4,218 B |
| **Total JS** | **290,812 B** | **291,840 B** | **1,028 B** |
| CSS | 9,009 B | 9,728 B → **8,704 B (C5)** | 719 B → must end ≤ 8,704 |

Chunk-5 chunk sizes today: `MerchantSettingsPage` **9,321 B**, `MerchantProductsPage` **7,265 B**,
`merchant-state` 387 B, `uploads` 469 B. Both routes are already route-level lazy chunks (entry is unaffected by
their size), but **total JS is the sum of every emitted `.js` asset**, so moving code between chunks buys nothing
at the ceiling — only deletion, a cheaper markup tree, or a smaller tree-shake does.

## 2. Decision summary

1. **Bundle strategy is a first-class Gate-1 output, not a later discovery.** The chunk gets a hard **+600 B**
   spend cap inside the 1,028 B headroom; **428 B stays unallocated** as reserve for cross-chunk gzip wobble and
   the CI follow-up (§4).
2. **Delete-first, dedupe-second.** The four modal shells in `MerchantProductsPage` (category / product / stock /
   images, ≈820 lines total) are rebuilt on **one** form sheet + **one** local `Field`, not four portfolios of
   labels, errors and footers. Markup duplicated inside one chunk compresses badly but still costs bytes.
3. **No new dependency, no new Radix primitive, no new library export.** `query-forms` is pinned at 39,027 B; a
   newly-imported export (`useQueries`, a Radix package, a `date-fns` module) taxes a manual chunk that no
   page-level delta shows. Radix costs measured in Chunks 2/3 ranged +7.7…+12.4 kB — two orders of magnitude
   above this chunk's entire budget.
4. **CSS is the only budget with room, and it must be spent down.** Legacy deletion targets −1.3…−2.2 kB; the
   ceiling flip to 8,704 B happens in the same commit as the proof, together with the one-line
   `DESIGN_SPEC.md` §7 revert.
5. **Ownership is exclusive.** No Chunk 1–4 file is edited. The two owner polish notes and `qasec`'s tab
   `aria-controls` note are deferred (§9) — they live in Chunk 4 files and this chunk has no polish phase.

## 3. Reuse map (no new primitives)

| Need | Reuse |
| :--- | :--- |
| Product/category/stock/image forms | `components/ui` (Button, Input, Label, Badge, Card, Tabs) + one `MerchantFormSheet` shell on `shared/ui/bottom-sheet` (`useOverlayBehaviour`: focus trap, scroll lock, BackButton) |
| Destructive confirms (delete product/category/shipping, discard) | `shared/ui/confirm-dialog` (`z-50`) |
| Shipping-method editor | `shared/ui/bottom-sheet` (`z-40`) — the current `ShippingMethodModal` is rebuilt on it |
| List/empty/loading/error | `shared/ui/state-views`, `skeleton`, `filter-chips`, `pagination` |
| Currency change | existing `CurrencyChangeWizard` on `bottom-sheet`, rules untouched (`currency-wizard-rules.ts` is a pure module and stays API/behaviour-stable) |
| Image tiles / dropzone | existing `uploadProductImage` / `uploadShopLogo` / `uploadDefaultProductImage` in `shared/api/uploads` (no new upload code path) |
| Toggle rows | `shared/ui/switch` |

No `ModalDialog`-based shell survives on these two screens.

## 4. Bundle strategy (binding)

### 4.1 Allocation (gzip -9 bytes, measured at `main` @ `50c0ed0`)

| Surface (own chunk) | Current | Cap | Δ cap | Primary lever |
| :--- | --: | --: | --: | :--- |
| `MerchantSettingsPage` (incl. wizard + shipping modal) | 9,321 | **9,321** | **+0** | L1 delete duplicated form scaffolding, L4 CSS only |
| `MerchantProductsPage` | 7,265 | **7,865** | **+600** | L2 one form sheet + `Field`, L1 delete dead helpers |
| **sum (two chunks)** | **16,586** | **17,186** | **+600** | |
| total JS (34 files) | 290,812 | 291,840 | +1,028 | spend ≤ +600 ⇒ **≥ 428 B reserve** |
| CSS | 9,009 | **8,704** | **−305** | L4 legacy deletion |

Rules that make this binding:

- The **total** ceiling is the only authority. Per-surface caps exist so a regression is caught at the surface
  that caused it, not at the aggregate.
- **Ratified variance (wave C5-A, `default`):** `MerchantSettingsPage` landed at **9,63x B** vs its 9,321 B
  allocation (+318 B). The two chunk-5 surfaces then total 16,86x B against the 17,186 B aggregate cap, so the
  variance is *covered by aggregate slack* and the products surface keeps its full 7,865 B allocation. No cap
  was raised; the aggregate still binds. Settings' own cap is recorded as 9,650 B for future comparisons.
- A surface may exceed its cap **only** by re-allocating bytes from the other surface in *this table*, recorded
  in the same commit and in the PR body. It may never grow the aggregate.
- `ENTRY_MAX`, `TOTAL_JS_MAX` stay untouched. `CSS_MAX` moves 9,728 → 8,704 **once**, in the commit that proves
  CSS ≤ 8,704 B.
- Wave stop lines (measured, not assumed): after wave 1 `total ≤ 290,900 B`; after wave 2 `total ≤ 291,412 B`
  and always `≤ 291,840 B`. If a mid-chunk measurement lands above `291,000 B`, **stop and escalate to
  `default`** before continuing — do not keep going and hope.

### 4.2 Levers

- **L1 — delete-first inside the rebuilt file.** Each rebuilt file is measured against its own baseline chunk
  before/after. Superseded helpers, unused icon imports, dead `type-*` class strings and the legacy
  `formatting`/`toNumber` shims that the rebuild no longer calls are deleted in the same edit. (Prior chunks
  proved a "rewrite" can land +1 kB; the cap is what forces the deletion.)
- **L2 — one form shell, one `Field`.** `CategoryFormModal` (≈230 lines), `ProductFormModal` (≈225),
  `StockAdjustModal` (≈140) and `ProductImagesModal` (≈230) each hand-roll label + error + footer. Rebuild them
  on a single `MerchantFormSheet` (title, body, `Discard`/`Save` footer, `aria-describedby` error slot) plus a
  local `Field` — the pattern `CustomerAddressModal` already ships. Expected −150…−400 B **if** the shared shell
  is genuinely smaller: measure, and if the shared module costs more than it saves, keep the smaller local
  implementation and record it (same rule as Chunk 4's L3/C4-10).
- **L3 — no new dependency / export.** Zero `package.json` diff. Do not import `useQueries` (the orders page
  already pays for it; this chunk does not need it), no Radix package, no new `lucide-react` icon that is not
  already reachable (each new icon is ~80–150 B plus a shared-chunk reshuffle). Reuse existing icons.
- **L4 — CSS close-out (revised at Gate 1 after measurement; see §4.4).** Three sequential steps, each measured:
  1. **Bridge (wave A).** Delete the legacy `:root`/`.dark`/`@theme inline` blocks and the `.type-*` block from
     `index.css`; re-declare the eight surviving names in `tokens.css` as `var(<DESIGN_SPEC token>)` aliases and
     re-declare `.type-*` there with their **legacy metrics verbatim** (`1.75rem/1.35/700`,
     `1.125rem/1.45/700`, `1rem/1.7/400`, `0.8125rem/1.6/500`). The §3 roles are **not** substituted for
     `.type-*`: `text-caption` is `0.75rem/1.4` and `text-body` is `0.875rem/1.65`, so mapping the legacy
     classes onto the roles would silently shrink 34 `type-caption` and 4 `type-body` call sites in files this
     chunk may not restyle.
  2. **Sweep (wave B).** After both screens are rebuilt, replace the residual legacy class tokens in the
     already-migrated files with their v1 equivalents (class string only — no markup, no logic, no copy):
     `type-display→text-page-title`, `type-title→text-section-title`, `type-body→text-body`,
     `type-caption→text-caption`, `bg-surface-elevated→bg-muted`, `bg-surface→bg-card`,
     `text-success→text-success-foreground`, `bg-success→bg-success-soft`,
     `text-warning→text-warning-foreground`, `bg-warning→bg-warning-soft`, `bg-secondary→bg-muted`,
     `text-secondary-foreground→text-foreground`, `border-strong→border-input`. **Measured reality (Gate-4
     audit):** 11 files actually changed — the pre-sweep grep's 14-file list also matched `components/ui/badge`,
     `shared/ui/badge` and `StorefrontProductDetailPage`, which already used `bg-success-soft` /
     `text-success-foreground` at `50c0ed0` and needed no edit. Five substitutions went beyond the 13-name map
     because deleting `--color-warning`/`--color-success` stops those utilities being generated at all:
     `bg-warning/10|/15 → bg-warning-soft`, `border-warning/40 → border-warning-foreground/40`,
     `bg-success/15 → bg-success-soft`, `border-success/30|/40 → border-success-foreground/…` (CurrencyChangeWizard,
     Dashboard, Orders, StorefrontCartPage, StorefrontOrderDetailPage). They are class-string-only but they do
     change computed tint/border hue: amber-500 at 10% → amber-100 soft, amber-500 at 40% → amber-700 at 40%.
     Contrast improves (`text-warning` #F59E0B on white ≈ 2.2:1 → #B45309 on #FEF3C7 ≈ 5.9:1), so this is drift
     toward the token layer, not a regression — recorded here and in the PR body, and the two storefront routes
     were added to the 4-mode matrix so the change is evidenced, not assumed. This remains a **named scope
     exception** for the close-out chunk: without it the CSS ceiling is mathematically unreachable (§4.4), the
     edit is class-token-only, and the 11 touched files are listed in the PR body.
  3. **Final delete (wave B).** Once `grep` proves no legacy token survives, delete the alias block, the
     `@theme inline` legacy mappings and the `.type-*` rules — they are dead weight. Expected landing: ≈ 8,718 B.
  4. The last ~14–60 B must then come from the rebuilt pages' own utility set (duplicate arbitrary values,
     one-off utilities superseded by primitives). If the final measurement still exceeds 8,704 B, **escalate with
     the measured floor** — do not raise `CSS_MAX` silently.
- **L5 — zero i18n growth.** Every label on the rebuilt screens resolves to an existing key
  (`merchant.catalog.*`, `merchant.settings.*`, `merchant.checkoutSettings.*`, `merchant.shipping.*`,
  `merchant.currencyWizard.*`, `common.*`, `orders.*`). A provably missing label is the only exception: both
  locales, equal key sets, parity test green, named in the PR body.
- **L6 — not built.** No `account-security` password UI, no new merchant features the frozen contract cannot
  feed (no product bulk actions, no per-product analytics, no CSV import), no fish-eye "polish" of Chunk 4
  screens. This is the difference between a 600 B resize and a 4 kB overrun.

### 4.3 Measurement protocol

1. Baseline = §4.1 "Current" column, from a clean branch HEAD (`git archive` build, never a dirty tree).
2. `build` + `bundle:check` after **each** of the two waves, and after any file that crosses ~150 B of movement.
3. Record the per-surface table (two chunks) *and* the three ceilings in `STATUS.md`; quote bytes, never kB.
4. **Red `bundle:check` is a stop, not a warning.** Reclaim in-chunk, then re-allocate in §4.1, then escalate.
   Raising a ceiling is an owner decision and an ADR amendment, never a code edit by `frontend`.
5. Attribution: a total delta that no page explains is cross-chunk gzip wobble — report it as such (Chunks 3/4
   saw ±1…+7 B per untouched chunk) instead of inventing a cause.

### 4.4 CSS forensics (measured on this branch, three spike builds, tree restored after each)

The plan's assumption ("expect a drop of roughly 1.5–2.5 kB gzip from 9,060 B") does **not** hold once the
legacy names are still referenced by files outside Chunk 5. Measured on `50c0ed0`, `pnpm build` +
`gzip -9` on the emitted CSS asset:

| Variant | Change | CSS gzip | vs 8,704 B |
| :--- | :--- | --: | :--- |
| baseline | `main` @ `50c0ed0` | 9,009 | +305 |
| V1 | delete legacy blocks from `index.css`, port aliases + `.type-*` (legacy metrics) into `tokens.css` — **no page edits** (the plan's C5-A3 end state) | **8,951** | **+247 — misses** |
| V2 | V1 + class-token sweep of the 14 files / 135 occurrences | **8,892** | +188 — still misses |
| V3 | V2 + delete the now-dead alias block, `@theme inline` mappings and `.type-*` | **8,718** | **+14 — the floor** |

Consequences (binding):

- The alias layer is a **bridge**, not the destination. An alias-only close-out cannot pass C5-A5; the sweep is
  mandatory and the aliases end up deleted.
- The measured floor with today's utility set is **8,718 B**, i.e. `8.51 kB` — 14 B above the `8.5 kB` invariant.
  The last bytes must come from the rebuilt pages (fewer one-off utilities) or a micro-trim of a now-unused
  plain utility. **If wave B still measures > 8,704 B, the chunk stops and the owner decides**: accept the
  measured floor (and the `CSS_MAX` that matches it) or cut a visual feature. No silent ceiling change.
- `.type-*` must keep **legacy metrics** wherever it survives; substituting the §3 roles would re-typeset
  un-rebuilt screens (a silent regression across 38 call sites).
- Spike runs were reverted byte-exact (`git checkout -- frontend/src`), and `git status --short` on the branch
  shows only the three Gate-1 doc paths.
- **Wave-B outcome (measured on the final tree):** the sweep + bridge deletion + the rebuilt pages' own trims
  landed **8,645 B** — 59 B *under* the 8,704 B ceiling, so the floor estimate was beaten by the rebuilt markup
  and `CSS_MAX` flipped legitimately. Re-adding the D-C5-7 radius mapping afterwards left the byte count
  unchanged (`@theme inline` emits nothing), which is why the flip still holds.

## 5. Screen decisions

### 5.1 Products (`/merchant/products`)

- Header (`text-page-title` + subtitle) → tabs (`Products` | `Categories`) with counts → search input
  (`input[type="search"]`, existing `merchant.catalog.searchProducts`) → list card.
- Products list: `Card > ul.divide-y > li` rows: 40×40 thumbnail (`primaryImageUrl`, `bg-muted` fallback),
  name (`text-card-title truncate`), price (`tabular-nums`), stock badge (soft/foreground pair), and an inline
  action set — Edit, Images, Stock, Copy link / Share (inside Telegram), Delete. Every icon control
  `min-h-11 min-w-11` and `shrink-0` inside the flex row.
- Product form: `#product-name` **is a contract id** (create/edit audit marker), persistent labels, 16 px
  inputs, `aria-describedby` inline errors, category `select`, price/stock with `dir="ltr"` isolates,
  advanced disclosure (nameEn, sortOrder, description) collapsed by default, `Discard`/`Save`.
- Category manager: list with rename/delete (in-use delete blocked with the existing
  `merchant.catalog.deleteCategoryInUse`), create form generating `cat-[a-z0-9]{6}` via `category-slug.ts`
  (unchanged retry cap, unchanged non-`slug_taken` propagation), edit resends the stored slug.
- Stock adjust: modal/sheet with delta + reason, `POST /stock-adjust` body unchanged, insufficient-stock
  message unchanged.
- Image manager: 3-up tiles, set-primary, delete, upload via `uploadProductImage`, alt text field; every
  mutation invalidates `['merchant', tenantKey, 'products']` and `'product-images'` exactly as today.

### 5.2 Settings (`/merchant/settings`)

Order preserved: shop profile (name editable, `#settings-shop-name`; slug read-only) → storefront-link card
(`buildOpenInTelegramUrl` + copy) → branding (logo upload/remove, default product image upload/remove) →
currency (read-only value + `changeCurrencyCta` opening the sheet; wizard preview → confirm → irreversible
ack) → checkout settings (`enableCardToCard` + card fields, `enablePayOnDelivery`, `requireOrderApproval`,
`paymentExpiryMinutes`) → shipping methods (list rows, add/edit sheet, destructive delete through
`ConfirmDialog`) → shop info key-value editor (`GET/PUT /merchant/settings`, keys/values as `ShopSettingDto[]`).
`merchant-state.ts` helpers (`parseSettingDisplayValue`/`serializeSettingValue`) stay the only setting codec —
no `shared/api` change.

### 5.3 CSS migration detail

- `index.css` after wave A: `@import "tailwindcss"`, the two `@source not` lines, a header comment saying the
  file carries no token declarations, `@import './styles/tokens.css'`, `@layer base`,
  `.tabular-nums`/`.safe-top`/`.safe-bottom`/`.no-scrollbar`, reduced-motion block. No `:root`, no `.dark`, no
  `@theme inline`, no `.type-*`. After wave B the header comment also records that the legacy layer is closed.
- `tokens.css` (wave A) gains a bridge block: the eight legacy names as `var(<DESIGN_SPEC token>)` aliases, their
  `@theme inline` colour mappings (without them `bg-surface`/`text-success`… stop being generated at all), and
  the four `.type-*` classes with their **legacy metrics** (never the §3 role values — see §4.4).
- Wave B deletes that bridge entirely once the sweep proves nothing references it; the file then holds only the
  DESIGN_SPEC token layer and the §3 type roles.

## 6. Tenancy, errors, accessibility

- Every query key keeps `['merchant', tenantKey, …]`. No new fetch outside it. `shared/api/client.ts` zero diff.
- Errors: the **target** rule is `{ code, detail }` → localized copy with `detail` only in `data-error-detail`;
  never a raw server sentence in the `fa` UI. The two rebuilt pages still inherit their predecessor's
  `extractProblemMessage()`-into-visible-copy pattern (pre-existing, not introduced here, React-escaped) — see
  §9 **D-C5-8**; the fix is the error-copy pass, not this chunk. No new `role="alert"` (audit `forbid`); inline
  `role="status"` for mutation feedback.
- Accessibility: 44×44 minimum on every control, `shrink-0` on fixed-size controls inside flex rows, persistent
  `<Label htmlFor>` on every field, `aria-describedby` + `aria-invalid` on errors, `aria-pressed`/`role="tab"`
  where a control selects state, `rtl:rotate-180` only on directional icons (vertical disclosure chevrons stay
  direction-neutral), `dir="ltr"` + `[unicode-bidi:isolate]` for prices/slugs/ids, `tabular-nums` on every
  number, `min-h-dvh` (never `100vh`).

## 7. STRICT_DIRS after this chunk

```js
export const STRICT_DIRS = [
  'src/components/ui',
  'src/app',
  'src/features',   // auth + storefront + merchant, all migrated
  'src/shared',     // api + lib + ui
];
```

The six per-file merchant entries and the step-3 per-file `shared/ui` entries are **removed** in the commit that
adds the folders; `check-design-tokens.test.mjs` is updated in the same commit (named companion edit: it pins the
array and the classification). Final coverage = every `.ts`/`.tsx` under `src/` except `src/test/**`,
`src/types/api.d.ts` (generated, skipped) and `src/locales/**` (JSON).

## 8. Gate sequence (Execution & Gate Efficiency)

| Gate | Owner | Content |
| --: | :--- | :--- |
| 1 | `default` | this ADR + request contract, ratified against the measured repo state; branch cut from `main` |
| 2 | `devops` | `feat/ui-chunk5-merchant-products-settings` from clean `main`, no push until Gate 5 |
| 3 | `frontend` | 1–2 waves, targeted tests in-loop, one combined gate at the end (one command) |
| 4 | `qasec` | diff review, C5-A1…A12, a11y/security, retired assertions, contact sheets via `web-design-guidelines` + vision — **no** typecheck/lint/test/build re-run — **verdict: APPROVE** (23:41Z, after the create/edit audits were re-run on the final build) |
| 4b | owner | gate report + four contact sheets; explicit approval required |
| 5 | `devops` | scoped commit, push, PR to `main` (no merge); PR body carries the measured budget table, the CSS flip, coverage collapse, retired assertions, deferred items |

`default` independently re-runs the combined gate and the 4-mode audit matrix on a fresh `vite build` +
`vite preview` (never `vite dev`) before handing to `qasec`.

## 9. Deferred / not built (recorded, not hidden)

| Ref | Item | Why deferred | Owner |
| :--- | :--- | :--- | :--- |
| D-C5-1 | Orders status chip row duplicated over the count-bearing tab strip | Chunk 4 file, no polish phase in Chunk 5, 1,028 B headroom | post-migration polish |
| D-C5-2 | EN bottom-nav "Customers" truncates at 375 px | `MerchantLayout.tsx` is a Chunk 4 file; label/size change is a copy+layout edit | post-migration polish |
| D-C5-3 | Status tabs lack `aria-controls`/`id` pairing (qasec C4 note 3) | `MerchantOrdersPage.tsx` is a Chunk 4 file; APG-recommended, not required by the gate | post-migration polish |
| D-C5-4 | `account-security` screen | The app has no password credential; inventing one would be a fake feature | not planned |
| D-C5-5 | `src/shared/ui` legacy wrapper deletion | EXECUTION_PLAN §11.3 O3: separate change, owned outside this plan | separate change |
| D-C5-6 | draw.io data-flow diagram for the migration close-out | doc work, not a code gate; follow-up | `default` |
| D-C5-7 | **One bridge remnant kept on purpose:** `--radius-lg: var(--radius-control)` still lives in the `@theme inline` radius block, so the 51 remaining `rounded-lg` call sites (12 files) keep their pre-Chunk-5 12 px geometry (the v1 button primitive documents a 12 px control radius). Deleting it silently moved every one of those corners to Tailwind's default 8 px — a design change nobody approved, discovered while verifying the wave-B tree (measured: `--radius-lg:.5rem` in dist). Cost: **0 gzip bytes** (`@theme inline` emits no custom property; only the utility's value changes), so the CSS ceiling is unaffected. A dedicated radius pass migrates the class names to `rounded-control` / `rounded-card` and deletes the line | post-migration radius pass |
| D-C5-8 | **Visible server detail in error copy (pre-existing, not introduced here).** Both rebuilt pages pass `extractProblemMessage()` straight into visible text (`MerchantSettingsPage` 400/436/459/481, `MerchantProductsPage` 1094/1375/1393/1413/1436, rendered by the panel at 194-201), and `ShippingMethodModal` sets `data-error-detail` while still rendering the same string. This contradicts §6 of this ADR, which claimed the `{code, detail}` → localized-copy rule as a property of the chunk. Corrected here: the rule is the **target** state, the pages inherited the raw-detail pattern from their previous implementations, and changing it is a copy/behaviour change that needs its own review. Impact is bounded — React escapes the string, and `shared/api/client.ts` is unchanged — but the fa UI can show an English server sentence. Fix belongs to the polish/error-copy pass, gated by the i18n parity test | post-migration polish (`errors.<code>` mapping) |
| D-C5-9 | **Tint substitutions outside the 13-name sweep map** (`bg-warning/10|/15 → bg-warning-soft`, `border-warning/40 → border-warning-foreground/40`, `bg-success/15 → bg-success-soft`, `border-success/30|/40 → border-success-foreground/…`). Mandatory once `--color-warning`/`--color-success` are deleted (otherwise no utility is emitted), class-string-only, and contrast *improves* (2.2:1 → ≈5.9:1). The computed hue does shift (amber-500 tints → amber-100 soft), so `/s/:slug/cart` and `/s/:slug/orders/:id` were added to the final 4-mode matrix as evidence. Recorded for the PR body; a future pass may replace the remaining `/opacity` tints with the soft tokens everywhere for consistency | recorded, evidenced |

## 10. Risks and mitigations

| Ref | Risk | Mitigation |
| :--- | :--- | :--- |
| R1 | Total JS overrun: 1,028 B vs a two-screen rebuild | §4.1 caps, L1/L2 deletion, stop line at 291,000 B, escalation to owner before any ceiling change |
| R2 | CSS deletion changes computed colours on screens nobody re-audits | Alias-only port (C5-A4), plus a 4-mode before/after screenshot diff on the four Chunk-5 screens **and** one storefront page as a canary |
| R3 | `tokens.test.ts` retirement hides a real contract | Every retired assertion enumerated in the PR body; `css-layer-cleanup.test.ts` re-asserts the new shape; `qasec` reviews the list |
| R4 | `.type-*` aliases drift from §3 roles | `tokens-v2.test.ts` asserts each alias resolves to the named DESIGN_SPEC token; a mismatch fails the build |
| R5 | Audit fixtures invent DTO fields | §6 of the request lists the frozen field sets; `audit-fixtures.test.ts` validates every stub |
| R6 | `#product-name` never lands and both create/edit audits fail late | It is listed as a contract requirement (C5-A1 §5) and checked at wave 1 end |

## 11. Consequences

- After this chunk the migration is closed: one token layer, four strict folders, CSS back under 8.5 kB, no
  legacy stylesheet, no per-file `STRICT_DIRS` maintenance.
- The JS ceiling stays at 291,840 B. With ~428 B of reserve after Chunk 5, **any future UI chunk starts from
  near-zero headroom** and must budget before it designs — that is the intended state of a migration that spent
  four chunks' worth of headroom on rewrites.
- The three deferred Chunk-4 polish items are small, independent, and can ride a single post-migration PR.
