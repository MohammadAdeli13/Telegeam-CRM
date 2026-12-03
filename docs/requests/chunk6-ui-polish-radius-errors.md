# Post-Chunk-5 polish pass — radius migration, safe error copy, three Chunk-4 polishes

Status: **ratified at Gate 1 by `default`, 2026-12-03** (direct Gate-1 mode — no `architect` CLI run, per the
`telegram-miniapp-ui` skill's *Execution & Gate Efficiency* rule). Binding for `frontend`, `qasec`, `devops`.
Branch: `feat/ui-polish-radius-errors`, cut from `main` @ `fa44cb6` (merge of PR #23).
Source of scope: owner instruction 2026-12-03 + the deferred items recorded in `STATUS.md` (chunk-5 entry).

## 1. Scope lock

| ID | File(s) | Change (exact) |
| :--- | :--- | :--- |
| **D-C5-1** | `frontend/src/features/merchant/MerchantOrdersPage.tsx` | Delete the **status** `FilterChips` row under the count-bearing tab strip (the tab strip is the only status control). Keep the payment `FilterChips` row and `orders.paymentFilterScopeHint`. The list query/state path (`statusFilter`, `setPage(1)`, cached counts) is unchanged. |
| **D-C5-2** | `frontend/src/features/merchant/MerchantLayout.tsx` | Mobile bottom-nav label must not ellipsize at 375 px in `en` ("Custom…"). No visible-copy change; fix the class geometry only. Prove with a live probe (`label.scrollWidth <= label.clientWidth`, `getComputedStyle(label).textOverflow !== 'ellipsis'`) — not by class name. |
| **D-C5-3** | `frontend/src/features/merchant/MerchantOrdersPage.tsx` | Complete the tab↔panel wiring: each `role="tab"` gets `id="orders-tab-<key>"` + `aria-controls="orders-status-panel"`; the existing `role="tabpanel"` gets `id="orders-status-panel"` and `aria-labelledby={<active tab id>}`; its own duplicated `aria-label` (same string as the tablist) is removed, so the panel's accessible name is its active tab. |
| **D-C5-7** | 12 `.tsx` files (49 occurrences) + `frontend/src/styles/tokens.css` | Replace every `rounded-lg` class in `.tsx` with `rounded-control` (both resolve to 0.75 rem → **zero pixel drift**). `rounded-card` is used by the `Card`/`Skeleton` card surfaces already; no `rounded-lg` site is an outer card surface (they are nested panels/controls), so none is promoted. Then delete the `--radius-lg: var(--radius-control);` bridge line **and** its comment block from `tokens.css`. |
| **D-C5-8** | `frontend/src/shared/api/client.ts` + the 9 user-visible call-site files | Never render a raw server `detail`/`title` as UI text. Add `problemMessage(error, t, fallbackKey = 'app.errorGeneric')` in the shared client: it maps an allow-listed problem `code` to `errors.<code>` and otherwise returns the localized fallback. Starred files: `storefront/StorefrontCartPage.tsx`, `storefront/StorefrontOrderDetailPage.tsx`, `storefront/CustomerAddressModal.tsx`, `merchant/MerchantOrdersPage.tsx`, `merchant/MerchantCustomersPage.tsx`, `merchant/MerchantProductsPage.tsx` (its `problemText` helper's fallback becomes the localized string, never `extractProblemMessage`), `merchant/MerchantSettingsPage.tsx`, `merchant/CurrencyChangeWizard.tsx`, `merchant/ShippingMethodModal.tsx`. `extractProblemMessage` stays exported for `data-error-detail` diagnostics only. |
| **D-C5-10** | `frontend/src/styles/tokens.css`, `frontend/src/shared/lib/telegram.ts`, `frontend/src/shared/lib/ThemeProvider.tsx` | **Palette sovereignty (owner priority 1 after a production bug on Telegram Android).** `:root` and `.dark` must not read `var(--tg-theme-*)` at all: the 11 bindings become the literal DESIGN_SPEC v2 hexes (the documented fallbacks), and the `themeParams.bindCssVars()` call + its ADR-0004 comment are deleted so Telegram can never inject `--tg-theme-*` onto the root again. `Telegram.WebApp.colorScheme` stays the **initial default only** (`ThemeProvider.readInitialTheme`), a manual toggle keeps winning (`manualOverride`), and `syncTelegramChromeColors` must sync `setHeaderColor`/`setBackgroundColor` with the DS v2 values of the token the header/body actually use (guarded optional calls; the dead `--surface` read and the off-palette `#111827`/`#0b1120`/`#f8fafc` fallbacks are replaced). Keep the runtime exceptions allowed by the token gate (`design-tokens-allow`) because `setHeaderColor()` only accepts a hex string. |
| **D-C5-11** | `frontend/src/features/merchant/MerchantLayout.tsx` | **Merchant header vertical rhythm (owner report after a live Telegram test).** The MerchantLayout header (`safe-top sticky … px-4 py-2.5`, no fixed row height) sits tighter against the Telegram chrome bar than the storefront header, which uses `safe-top` + an inner `h-14 … px-4` row. Match the storefront: keep `safe-top` on the header, drop the bare `py-2.5`, and wrap the header content in the same `flex h-14 w-full items-center justify-between gap-2 px-4` row so the logo tile + shop name get identical breathing room (the desktop side is unaffected — `lg:` hides/adds rows only). Prove with a geometry probe (`header.getBoundingClientRect().height` and the brand tile's `top` offset inside the header) compared against `/s/noor-gallery`. |

New `errors` i18n block (both locales, exact keys): `slug_taken`, `concurrency_conflict`,
`insufficient_stock`, `invalid_status_transition`, `forbidden`, `tenant_isolation_violation`.
No other code is mapped; unmapped codes fall back to `app.errorGeneric`. `auth/*` surfaces already comply and are
untouched.

**Out of scope (explicit):**

1. **D-C5-6 (draw.io close-out diagram) is NOT in this PR.** Offered separately as a docs attachment afterwards.
2. No backend change, no `contracts/openapi.json` / `frontend/src/types/api.d.ts` churn, no new dependency, no new
   Radix primitive, no `design-tokens-allow`, no bundle-ceiling change, no `DESIGN_SPEC.md` §7 change, no
   `EXECUTION_PLAN.md` re-write (this doc is the ledger entry).
3. `src/shared/ui` wrapper deletion (D-C5-5) stays deferred.
4. `TmaOnlyGate`, `EntryRedirect`, `== null` rules, `localStorage` policy, API contracts — untouched.
5. Specialists do **not** edit `STATUS.md`, `TASKS.md`, `docs/**`; the orchestrator writes the ledger from its own
   gate run.

## 2. Baseline and byte budget (measured, not projected)

`pnpm --dir frontend build && pnpm --dir frontend bundle:check` on `main` @ `fa44cb6`:

| Bundle | Baseline | Ceiling (unchanged) | Headroom |
| :--- | ---: | ---: | ---: |
| entry JS | 123,864 B | 128,000 B | 4,136 B |
| total JS | 291,198 B | 291,840 B | **642 B** |
| CSS | 8,645 B | 8,704 B | **59 B** |

Gate-1 spike (`sed` sweep of all 49 `rounded-lg` → `rounded-control`, built, then `git checkout -- frontend/src`,
tree verified clean): entry 123,855 B · total **291,131 B (−67 B)** · CSS **8,636 B (−9 B)**. The longer class name
costs less gzip than the deleted `.rounded-lg` utility + mapping saves — the sweep is byte-negative by measurement.

Allocation for this pass: radius sweep **−67 B (measured)**, D-C5-1 deletion **measured at wave end**, D-C5-8 helper
≤ **+150 B**, `errors` i18n ≤ **+250 B**, D-C5-10 (11 `var(--tg-theme-*, …)` wrappers → literals) **expected
byte-negative in CSS; measured at wave end**. Ceilings do not move. **Stop line:** if total JS exceeds 291,840 B at
any wave end, stop and report instead of trimming tests or CSS.

**Measured at Gate 4 (final tree, minified):** entry 124,422 · total **291,654 / 291,840** (+456 B vs the 291,198
baseline, **186 B headroom**) · CSS **8,575 / 8,704** (−70 B, 129 B headroom). The pass consumed +456 B against a
+333 B allocation: the radius sweep (−67 B) and the `--tg-theme-*` removal were outweighed by the `errors` i18n block
plus the nine call-site rewrites. Ratified variance, **not** a ceiling change: any further copy/`errors.*` addition
needs a compensating deletion before it lands, or an explicit re-ratification.

## 2b. Post-gate fix round (qasec verdict: 0 BLOCKING, 2 MEDIUM, 4 LOW)

| Finding | Action |
| :--- | :--- |
| M-1 `HEX_COLOR` rejected the minified three-digit hex, so the light header silently used the fallback literal | **Fixed** — `toBridgeHex()` expands the short form to six digits (alpha forms still fall back) + regression test stubbing `getComputedStyle` |
| M-2 total-JS headroom effectively exhausted | Recorded in §2 as a ratified variance; no ceiling move |
| L-1 `en` customers search placeholder clipped mid-word (pre-existing) | **Fixed** — `Search customers...` / `جست‌وجوی مشتری...`; measured 243 px → 124/103 px inside a 241 px content box |
| L-2 19 `rounded-xl` + 10 `rounded-2xl` remain (numerically identical to the role tokens) | Out of the ratified scope; recorded in `STATUS.md` as the next radius pass |
| L-3 three different strings for `slug_taken` | Recorded; the merchant catalog copy is the more specific one, left as-is |
| L-4 `manualOverride` is not persisted, so a `theme_changed` after a reload can outvote the saved manual theme | Recorded, **not** fixed — persisting the flag touches the storage write policy, an owner decision |

## 3. Gate set (one combined command + per-route audit)

```
pnpm --dir frontend typecheck && pnpm --dir frontend lint && pnpm --dir frontend tokens:check \
  && pnpm --dir frontend test -- --reporter=dot && pnpm --dir frontend build \
  && pnpm --dir frontend bundle:check
```

`ui:audit` on 4 routes × 4 modes (fa/en × light/dark), `preview` on a **built** app:
`/merchant/orders` (`merchant-orders.json`), `/merchant/customers` (`merchant-customers.json`),
`/merchant/products` (`merchant-products.json`, merchant-side radius sample),
`/s/noor-gallery/cart` (`storefront-cart.json`, storefront-side radius sample).

## 4. Test edits expected (must be named with their reason in the PR body)

1. `test/merchant-orders.test.tsx` — the tabpanel is now labelled by its active tab: replace
   `getByRole('tabpanel', { name: 'فیلتر وضعیت پردازش سفارش' })` with an assertion on the panel's
   `aria-labelledby` → tab `id`, plus new assertions that every tab carries `aria-controls="orders-status-panel"`.
2. `test/merchant-orders.test.tsx` — any assertion that a duplicate status chip row exists is removed with D-C5-1;
   the payment chip row assertions stay.
3. `test/css-layer-cleanup.test.ts`, `test/design-token-aliases.test.ts`, `test/tokens-v2.test.ts` — the three
   `--radius-lg: var(--radius-control)` pins flip to absence, and gain a positive check on the **built**
   `dist/assets/*.css` that `.rounded-control` and `.rounded-card` utilities are emitted (an absence assertion alone
   pins nothing).
4. New/extended error test: a stubbed problem `{ code: 'slug_taken', detail: 'The slug x is already in use.' }`
   renders the localized `errors.slug_taken` copy and the English `detail` never appears in `textContent`.
5. Theme governance regression (D-C5-10) — three layers, all permanent:
   (a) `tokens-v2.test.ts`: the `tg` row table stops asserting `var(--tg-theme-*, …)` and asserts the **literal**
   DESIGN_SPEC v2 hex per mode; a new assertion forbids the string `--tg-theme-` anywhere in `tokens.css`
   (source scan); (b) the built-CSS scan (`tokens-v2`/`bundle-budget` style read of `dist/assets/*.css`) forbids
   `--tg-theme-` there too, so a reintroduced binding cannot reach a build; (c) a hostile-injection test that seeds
   `--tg-theme-bg-color: #000000`, `--tg-theme-secondary-bg-color: #000000`, `--tg-theme-button-color: #76c442`,
   `--tg-theme-text-color: #000000` and asserts the resolved `--background`/`--card`/`--primary`/`--foreground`
   values are still the DS v2 literals in **both** modes (document the resolver as a cascade model — jsdom does not
   resolve stylesheet custom properties), plus a `ThemeProvider` test asserting `setHeaderColor`/`setBackgroundColor`
   receive DS v2 hexes for light and dark. Owner-visible proof is the real-browser probe in §3.
6. `ui:audit` theme parity: one extra run per audited route with the hostile `--tg-theme-*` values injected, proving
   the four audit screenshots and the DS palette are unchanged (a dark-sheet/light-sheet diff is the evidence).
