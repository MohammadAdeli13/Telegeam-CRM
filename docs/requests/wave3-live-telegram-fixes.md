# Wave 3 — live Telegram test fixes (UI + storefront about + prepared share + currency)

- **Base:** `main` @ `0d06760`
- **Branch:** `fix/wave3-live-telegram-fixes`
- **Delivery:** one PR, **no merge, no deploy**.
- **Baseline (`bundle:check`, gzip -9, measured on the base tree 2026-12-04):**
  entry 110,406 / 128,000 (17,594 B) · total JS 278,949 / 291,840 (12,891 B) · CSS 8,507 / 8,704 (**197 B**).
  CSS headroom is the binding constraint: reuse existing token utilities, do not add new utility families
  or `@theme` mappings. If the about page cannot ship inside 8,704 B, stop and report the measured number
  instead of raising the cap silently.

Everything below was diagnosed against the working tree, not from the report alone.

---

## W3-1 — Customer detail card: `آیدی تلگرام` shows the username when present

`frontend/src/features/merchant/MerchantCustomersPage.tsx` (customer detail sheet, ~lines 800–865).

- Current: the header prints `@{telegramUsername}` under the display name **and** the two-column block prints
  `formatNumber(customer.telegramUserId)` under `telegramIdValueLabel`.
- Required: the value of `merchant.customers.telegramIdValueLabel` renders `@{telegramUsername}` when
  `telegramUsername` is non-empty, and the numeric `telegramUserId` only when it is absent. The duplicate
  `@{username}` line under the name is removed from the detail card (keep the phone line).
- The value span keeps `dir="ltr"` + `[unicode-bidi:isolate]` semantics for both forms; numeric form keeps
  `tabular-nums` and `useGrouping: false`.
- The list rows (outside the detail card) are unchanged.
- Acceptance: unit test over the detail sheet with (a) username → value is `@user_name`, no second `@user_name`
  node anywhere in the card, (b) no username → value is the digits.

## W3-2 — Customer detail card: RTL/LTR alignment of the `آیدی تلگرام` / `مشتری از` row

Same file, the `grid grid-cols-2 gap-2 border-t …` block.

- Current: `dir="ltr"` on the value paragraph inside an RTL grid drags the value to the column's left edge and
  glues it to the neighbouring `مشتری از` value; labels and values are not aligned to their own column start.
- Required: every column is `flex min-w-0 flex-col items-start gap-0.5 text-start`; label and value both sit at the
  column's **start** edge in `rtl` and `ltr`; the `dir="ltr"`/`isolate` wrapper applies to the text run only
  (an inner `span`/`bdi` with `text-start self-start`), never to the block box; column gap stays `gap-2` (or `gap-3`
  at `sm`), no `justify-*`/`text-right`/`text-left`, no physical `ml/mr/pl/pr`.
- Acceptance: `ui:audit /merchant/customers` 4 modes PASS **and** a DOM probe in the audit report (or unit test)
  showing the label and the value of each column share the same start offset (±1 px) in `fa-light`, `fa-dark`,
  `en-light`, `en-dark`; value does not touch the neighbouring column (≥ 8 px gap between the two value boxes).

## W3-3 — Merchant header: shop name + slug, no current page name

`frontend/src/features/merchant/MerchantLayout.tsx` (header, lines ~196–242).

- Current: mobile switcher prints `t(activeNav.key)` under the shop name; desktop prints `t(activeNav.key)` then a
  divider then the switch-shop button.
- Required: under/next to the logo only `activeShop.name` (line 1, `truncate`) and `activeShop.slug` (line 2,
  `truncate`, muted, `dir="ltr"` + isolate). No page/section name anywhere in the header on any page. The
  `switchShop` affordance survives (the mobile link keeps its `aria-label`; desktop keeps a switch-shop control).
  `lg` and mobile variants both aligned `start`, truncating, min touch 44 px.
- Acceptance: no `t(activeNav.key)` in the header; `/merchant`, `/merchant/customers`, `/merchant/settings` audits
  show the shop name + slug and never the page title; a 375 px render shows no clipped glyphs (`clientHeight ===
  scrollHeight` on the slug line or `truncate` + ellipsis, and no horizontal overflow).

## W3-4 — Dashboard KPI cards: compact height

`frontend/src/features/merchant/MerchantDashboardPage.tsx` (KPI grid, ~lines 315–340).

- Current: `min-h-24` + `justify-between` + `p-3` produce a tall card with a dead vertical band.
- Required: compact, balanced cards — reduce vertical padding and the gap between the title/icon row and the
  figure/chevron row; keep `min-h-11` touch target for the link (the whole card is one link), keep `tabular-nums`,
  keep the 2-up base / 4-up `lg` grid, keep the chevron and icon sizes. No fixed pixel height that clips a
  two-line label at 375 px or in `fa` (Persian labels are the longer ones).
- Acceptance: rendered card height at 375 px reduced vs the base (quote both numbers), no clipping
  (`scrollHeight === clientHeight` on the label and the figure), audit PASS on `/merchant` in 4 modes.

## W3-5 — Storefront «About & Support» page (backend + frontend)

### Diagnosis
`ShopSettings` rows are merchant-authored display data (`support_telegram`, `store_bio`, `shipping_note`,
plus arbitrary custom keys), stored as `jsonb` (`Value` holds a JSON document; the client writes a JSON string
for plain text). `StorefrontShopDto` and `GET /api/v1/storefront/{shopSlug}` expose **none** of them, so the
buyer has nowhere to read them.

### Backend
- Extend `StorefrontShopDto` (`Application/Storefront/StorefrontDtos.cs`) with, appended fields:
  `string? StoreBio`, `string? SupportTelegram`, `string? ShippingNote`,
  `IReadOnlyList<StorefrontCustomFieldDto> CustomFields` where
  `record StorefrontCustomFieldDto(string Key, string Value)`.
- `StorefrontService.GetShopAsync`: after loading the tenant, read that tenant's `ShopSettings` in one query and
  project. **Value parsing mirrors the client** (`parseSettingDisplayValue`): `JsonDocument` root string → its
  text; `null`/`undefined` → empty; anything else → `GetRawText()`; a non-JSON value → the raw string. Trim,
  collapse nothing else, drop empties.
- **`SupportTelegram` is normalized and validated**: strip a leading `@`, accept only
  `^[A-Za-z][A-Za-z0-9_]{3,31}$`; anything else → `null` (never echoed back raw into a link).
- **`CustomFields` is filtered, not dumped**: exclude the three known keys; key must match
  `^[a-z0-9][a-z0-9_.-]{0,63}$` (lowercase, no spaces/homoglyphs); keys starting with `_`, `internal`, `secret`,
  `token`, `key`, `password` are dropped; value trimmed, max 300 chars, empties dropped; max 20 entries, ordered
  by key ordinal. Do not expose `Id`, `TenantId`, timestamps, or any other column.
- No new endpoint and no new TMA exemption (the route is already public behind the existing gate rules).
- Tests: unit/integration covering (a) all three known keys mapped and parsed from JSON-string values,
  (b) a custom key + value present, (c) an invalid `support_telegram` (`@bad handle`, `javascript:…`) → `null`,
  (d) `_internal` / `secret_*` keys and an over-long value excluded/truncated, (e) empty settings → all nulls and
  `customFields: []`, (f) the raw response contains no `tenantId`/`id` of a setting row.
- Regenerate: `dotnet run --project backend/src/TelegramCrm.Api -c Release -- --generate-openapi contracts/openapi.json`
  then `pnpm --dir frontend gen:api`. Commit both artefacts.

### Frontend
- New page `frontend/src/features/storefront/StorefrontAboutPage.tsx` at route `/s/:shopSlug/about` inside the
  existing `StorefrontLayout` children (lazy, same pattern as the other storefront pages). Reads `shop` from the
  outlet context — **no new query, the cached `['storefront-shop', slug]` entry is the source**.
- Content: logo + shop name, store bio, the support Telegram handle as a real link/button to
  `https://t.me/<handle>` (via `openTelegramLink`/`openTelegramUrl`, 44 px target, `dir="ltr"` isolate, hidden when
  null), shipping note, then every custom field as a label/value row (`dayjs`-free, `tabular-nums` not needed
  unless numeric). Persian/English copy from i18n; both locales in parity.
- Empty state when all five sections are empty: title + one short line, no skeleton, no error styling.
- Access: (a) an entry in the storefront hamburger menu (`ModalDialog` nav list, below the three nav items, same
  `min-h-11` row style, `Info`-family lucide icon at `strokeWidth={1.75}`) and (b) a subtle text link/outline button
  next to or under the shop title on the catalog page (`StorefrontCatalogPage.tsx` header). The bottom tab bar is
  **not** touched (stays 3 items).
- `MerchantSettingsPage.tsx`: after a successful `PUT /merchant/settings`, also
  `invalidateQueries({ queryKey: ['storefront-shop', <slug>] })` so the buyer sees changes immediately (the shop
  PATCH already does this — mirror it, and reuse the same slug source).
- Fixture: `frontend/scripts/audit-fixtures/storefront-about.json` (must validate against `src/types/api.d.ts`
  fields, with real content, `precondition.detail` showing `visible >= min`), plus add the new fields to the
  existing storefront fixtures only where a test asserts them.
- Acceptance: audit `/s/:slug/about` and `/s/:slug` in 4 modes PASS; the about page renders support link, bio,
  shipping note and ≥1 custom field from the fixture; the empty-state fixture renders the empty state; a unit test
  asserts the settings save invalidates `['storefront-shop', slug]`.

## W3-6 — Merchant product list share: prepared message, on-demand, rate-limit safe

`frontend/src/features/merchant/MerchantProductsPage.tsx` (share button in each product row, ~lines 720–735),
reusing `features/storefront/prepared-share-cache.ts` and `shared/lib/telegram.ts`.

- Current: `shareProduct(miniAppProductUrl, name)` → raw `t.me/share/url` link.
- Required: same clean message as the PDP/storefront: `POST /api/v1/telegram/prepared-share`
  (`{ kind: 'product', shopSlug, productId }`) → `sharePreparedMessage(id)`; legacy `t.me/share/url` fallback on
  any failure.
- **Rate limit (10/min per user):** no mount-time prefetch for the page's products. Warm **only on intent** for a
  single product (`onPointerDown`, `onFocus`, `onPointerEnter` on that row's share control), single-flight via the
  existing cache (60 s TTL, bounded, per product), and never more than **8 warm requests per rolling 60 s** per
  client (module-scope budget); the 9th+ intent does nothing. Re-warm after a successful share only inside budget.
- Tap handler stays **synchronous**: consume the cached id → `sharePreparedMessage(id)` (fallback to
  `shareProduct(url, name)` when it returns `false`); no id → `shareProduct(url, name)` in the same tick. No
  `await` before any `openTelegramLink`/`shareProduct` call.
- `canShareMessage()` gate stays; outside Telegram the current behaviour (raw sheet) is unchanged.
- Acceptance: unit test (a) intent fires exactly one POST and a second intent inside TTL fires none,
  (b) tap with a warm id calls `shareMessage` and no `openTelegramLink`, (c) tap without an id calls
  `openTelegramLink` synchronously while the POST mock never resolves, (d) budget caps at 8/60 s,
  (e) no POST on mount when the page has N products. Audit `/merchant/products` unchanged (4 modes PASS).

## W3-7 — Dashboard «آخرین سفارش‌ها» currency unit

### Diagnosis
`Order.Currency` is a **snapshot taken at order creation** (ADR-0002 §3.1) and the currency-change wizard rewrites
only product/shipping prices — orders keep their snapshot. The dashboard formats with `order.currency` (correct
for the stored number), while the customers page formats with `activeShop.currency`; for a shop that switched
`IRR → IRT` those two disagree on the same row. Relabelling the number as `تومان` without converting would be a
10× error, so the fix converts.

### Fix (frontend + one additive contract field)
Reviewer finding closed during the wave: `CustomerOrderDto` did not expose the order's currency snapshot, so the
customer order-history rows could not format a legacy `IRR` order at all. The DTO now carries
`string Currency` (projected from `Order.Currency` — additive, no path/migration/auth change) and the customers
row uses `formatOrderMoney(amount, order.currency, shopCurrency, lang)`, the same call the dashboard makes.
Add `formatOrderMoney(amount, orderCurrency, shopCurrency, language)` to `shared/lib/format.ts`:
- identical codes → `formatMoney` unchanged;
- `IRR`/`IRT` pair → convert at the fixed 10:1 ratio of `CurrencyConverter` (1 IRR = 0.1 IRT), round to the whole
  unit (banker's-free `Math.round` on the absolute value, sign preserved), then `formatMoney` in the shop currency;
- any other mismatch (USD/EUR) → keep the snapshot label (no rate available).
Use it in `MerchantDashboardPage` recent orders **and** `MerchantCustomersPage` order rows (which currently
hardcodes the shop currency), so both read the same rule.
- Unit tests: IRT/IRT identity; IRR 250,000 → `۲۵٬۰۰۰ تومان` / `25,000 IRT`; IRT→shop IRR; USD vs IRT keeps `$`/`USD`
  label; rounding of 1,235 rial → 124 toman (matches `CurrencyConverterTests`).
- Acceptance: the dashboard row and the customer row for a legacy `IRR` order of the same id print the same
  string, and the unit equals `activeShop.currency`; audit `/merchant` and `/merchant/customers` PASS.

---

## Ordering / parallelism
1. **Gate 1 (this document + dispatch)** — `default`.
2. **Wave A, parallel:** `backend` (W3-5 backend only) ∥ `frontend` (W3-1,2,3,4,7 — merchant files only).
3. **Contract freeze** — regenerate `contracts/openapi.json` + `src/types/api.d.ts`, review the diff.
4. **Wave B:** `frontend` (W3-5 frontend + W3-6) — needs the regenerated types.
5. **Gate 4:** combined backend+frontend gate, `ui:audit` matrix (`/merchant`, `/merchant/customers`,
   `/merchant/products`, `/merchant/settings`, `/s/:slug`, `/s/:slug/about`, 4 modes each), e2e on compose (`:8090`).
6. **qasec** review with a prebuilt evidence packet.
7. **Gate 5:** `devops` commit/push/PR. No merge, no deploy.

## Out of scope
- No auth/gate changes, no new endpoint, no migration, no schema column, no new dependency, no new `@theme`
  mapping, no `main` commit, no deploy.

## Artefacts added during execution (orchestrator)
- `frontend/scripts/audit-fixtures/storefront-about.json` + `storefront-about-empty.json` (W3-5),
  `merchant-customer-detail.json` (W3-1/W3-2 — expands the first customer row via the harness `interact` step,
  because the list route alone never renders the detail card).
- Audit matrix on the built app (`--mock-tma`, 4 modes): `/merchant`, `/merchant/customers` (list **and**
  expanded detail), `/merchant/products`, `/merchant/settings`, `/s/noor-gallery`, `/s/noor-gallery/about`
  (content + empty state) — 36/36 mode runs PASS, `unmatchedApi: []`.
- DOM measurements proving the visual acceptance rows: username appears once in the detail card, label/value
  start edges equal per column (333/333 and 184/184 in `fa`), 101 px gap between the value boxes, KPI card
  height 69 px vs 96 px on the base tree, and `۹۰٬۰۰۰ تومان` for a legacy `IRR` order in an `IRT` shop.

