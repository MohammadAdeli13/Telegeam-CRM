# TASKS — v0.2.1 (Currency Snapshot & Telegram-Mini-App-Only Access)

- **Design input:** `docs/decisions/ADR-0002-currency-snapshot-and-conversion.md`, `docs/decisions/ADR-0003-tma-only-access-and-entry-routing.md`, `docs/requests/v0.2.1-currency-tma-only.md`
- **Branch:** `feat/v0.2.1-currency-tma-only`
- **Rule:** phases run strictly in the order below. No phase starts before the previous phase's gate is **green with real output** (ADR-0001 §4, phase-0-contract §7). A self-declared "done" without a log is a rejection.

---

## Phase index

| # | Phase | Owner | Depends on | Primary output | Gate |
|---|---|---|---|---|---|
| 1 | Design (ADR-0002 / ADR-0003 + intake) | **architect** | — | 3 docs + this file | Contract, DTO fields and error table fixed; 24/24 FRs traced; owner sign-off |
| 2 | Branch & config skeleton | **devops** | 1 | branch `feat/v0.2.1-currency-tma-only`, `.env.example`, compose env plumbed, CI jobs still green | `docker compose config` valid; CI `backend-build`, `frontend-build`, `lint`, `compose-config`, `contract-check` green on the branch |
| 3 | Backend implementation + contract regeneration | **backend**, with **devops** | 2 | migration, `CurrencyConverter`, `MerchantCurrencyService`, gate middleware, `tma-redirect`, `ProductShortId`, `MiniAppLinkBuilder`, regenerated `contracts/openapi.json` | `dotnet build` + `dotnet test` green on real PostgreSQL 16; `C-01…C-17`, `T-01…T-20` green; `contract-check` green |
| 4 | Frontend wiring (functional only) | **frontend** | 3 | generated types, entry router, product short-id routing, currency-change flow, order currency rendering | `pnpm gen:api && pnpm typecheck && pnpm lint && pnpm test && pnpm build` green; Playwright smoke on the six critical paths |
| 5 | Verification & security review | **qasec** | 4 | test report + findings (Blocking / Non-blocking) | Preview/apply parity, double-apply, tenant isolation, gate exemptions, link budget all proven; zero blocking findings |
| 6 | PR delivery (no merge) | **devops** | 5 | PR to `main`, green CI, runbook in PR body, `STATUS.md` | All CI jobs green; PR OPEN against `main`; merge is owner-only |

---

## Phase 1 — Design (`architect`) — ✅ delivered

| Task | Output |
|---|---|
| Record all frozen decisions verbatim | ADR-0002 §2, ADR-0003 §2, request §4 |
| Specify schema, migration and backfill | ADR-0002 §3.1 |
| Specify rate semantics, modes, rounding, coverage | ADR-0002 §3.2–§3.5 |
| Specify exact request/response DTOs | ADR-0002 §3.6–§3.7, request §5.2 |
| Specify change endpoints + PATCH guard | ADR-0002 §3.6–§3.8 |
| Full error-code table | ADR-0002 §3.9, ADR-0003 §3.9, request §6 |
| Specify gate, exemptions, `amr` claim | ADR-0003 §3.1 |
| Specify routing grammar/precedence, short id, 64-char budget | ADR-0003 §3.2–§3.3 |
| Specify `tma-redirect` and `miniAppUrl` | ADR-0003 §3.4–§3.5 |
| Trace every FR to a file and a test | request §7 |

**Do:** keep every frozen decision verbatim; mark any addition as a design decision with its rationale and rejected alternative.
**Don't:** write production code, touch `contracts/`, create a migration, or commit.

**Carried forward:** B-1 (health exemption) is resolved in ADR-0003 §3.1 — `devops`/`backend` must implement `/api/v1/health/**` in the allow-list, not only `/health/**`.

---

## Phase 2 — Branch & config skeleton (`devops`)

| # | Task | Path |
|---|---|---|
| 2.1 | Create/confirm `feat/v0.2.1-currency-tma-only` from current `main`; verify it is not behind | — |
| 2.2 | Add the three new keys as **placeholders only** | `.env.example` |
| 2.3 | Plumb `TELEGRAM_BOT_USERNAME`, `TELEGRAM_MINIAPP_SHORT_NAME`, `APP_ENFORCE_TMA_ONLY` into the API service environment | `infrastructure/docker-compose.yml`, `infrastructure/docker/api.Dockerfile` if needed |
| 2.4 | Confirm CI still has `backend-build`, `frontend-build`, `lint`, `contract-check`, `compose-config`, `ci-status` | `.github/workflows/ci.yml` |
| 2.5 | Post the branch name + CI run URL to the Orchestrator | — |

**Do:** placeholders (`REPLACE_WITH_…`) only; production value of `APP_ENFORCE_TMA_ONLY=true` documented in `docs/operations.md` and the PR runbook, real value set on the host.
**Don't:** commit `.env`, real bot usernames, real short names, or any secret; don't touch `backend/src/**` or `frontend/src/**` (ADR-0001 §3).

**Gate:** `docker compose -f infrastructure/docker-compose.yml --env-file .env.example config` exits 0 (`compose-config` green), plus the existing CI matrix green on the branch.

---

## Phase 3 — Backend + contract (`backend`, assisted by `devops`)

### 3A — Currency (ADR-0002)

| # | Task | File |
|---|---|---|
| 3.1 | `Order.Currency` property | `backend/src/TelegramCrm.Domain/Entities/Order.cs` |
| 3.2 | EF mapping + `CK_Orders_Currency` | `backend/src/TelegramCrm.Infrastructure/Persistence/Configurations/OrderConfigurations.cs` |
| 3.3 | Migration `AddOrderCurrencySnapshot` (add → backfill `COALESCE(NULLIF(BTRIM(Currency),''),'IRT')` → drop default → check constraint) | `backend/src/TelegramCrm.Infrastructure/Persistence/Migrations/<ts>_AddOrderCurrencySnapshot.cs`, `CrmDbContextModelSnapshot.cs` |
| 3.4 | Pure converter (`ResolveRoundingStep`, `Convert`, `ResolveRate`, `IsSupportedPair`) | `backend/src/TelegramCrm.Application/Common/CurrencyConverter.cs` |
| 3.5 | Preview/apply DTOs (exact field names from ADR-0002 §3.6–§3.7) | `backend/src/TelegramCrm.Application/Merchant/CurrencyChangeDtos.cs` |
| 3.6 | `MerchantCurrencyService`: preview (read-only) + apply (transaction, `fromCurrency` precondition, products + shipping methods, owner-only) | `backend/src/TelegramCrm.Application/Merchant/MerchantCurrencyService.cs` |
| 3.7 | Two endpoints under the existing `/api/v1/merchant/shop` group | `backend/src/TelegramCrm.Api/Endpoints/MerchantShopEndpoints.cs` |
| 3.8 | PATCH guard (same value → no-op, different → `400 currency_change_requires_conversion_endpoint`) | `backend/src/TelegramCrm.Application/Merchant/MerchantShopService.cs` |
| 3.9 | `StatusFor` arms for the 13 `400` codes + `forbidden_role` | `backend/src/TelegramCrm.Api/Infrastructure/ExceptionHandlingMiddleware.cs` |
| 3.10 | `Currency` on order DTOs and all mapping sites | `Application/Orders/OrderDtos.cs`, `Orders/OrderService.cs`, `Storefront/StorefrontService.cs` |
| 3.11 | `Order.Currency = tenant.Currency` at placement | `Application/Storefront/StorefrontService.cs` (`PlaceOrderAsync`) |

### 3B — TMA-only access (ADR-0003)

| # | Task | File |
|---|---|---|
| 3.12 | `Telegram:BotUsername`, `Telegram:MiniAppShortName` | `backend/src/TelegramCrm.Infrastructure/Telegram/TelegramBotOptions.cs` |
| 3.13 | `MiniAppLinkBuilder` (shop link, product link or `null` when `len(slug) > 32`) | `backend/src/TelegramCrm.Application/Common/MiniAppLinkBuilder.cs` |
| 3.14 | `ProductShortId` (encode; decode with canonical re-encode check) | `backend/src/TelegramCrm.Application/Common/ProductShortId.cs` |
| 3.15 | `amr=telegram_initdata` claim; `amr=dev` for DevAuth; startup guard against `Enforce + DevBypass` | `Infrastructure/Auth/JwtTokenService.cs`, `Api/Infrastructure/DevAuthHandler.cs`, `Api/Infrastructure/AuthenticationSetup.cs` |
| 3.16 | `MiniAppOnlyMiddleware` — deny-by-default + ordered allow-list **including `/api/v1/health/**`** | `backend/src/TelegramCrm.Api/Infrastructure/MiniAppOnlyMiddleware.cs`, registered in `Api/Program.cs` after `UseAuthorization()`, before `Map*Endpoints()` |
| 3.17 | `GET /api/v1/public/tma-redirect` + service | `Api/Endpoints/PublicEndpoints.cs`, `Application/Storefront/TmaRedirectDtos.cs`, `Storefront/TmaRedirectService.cs` |
| 3.18 | `miniAppUrl` on the three DTOs (+ `miniAppProductUrl`, `shortId`) | `Auth/AuthDtos.cs` + `Auth/AuthService.cs`, `Merchant/MerchantPanelDtos.cs` + `MerchantShopService.cs` + `ProductService.cs`, `Storefront/StorefrontDtos.cs` + `StorefrontService.cs` |
| 3.19 | Product read accepts GUID **or** short id; drop `{id:guid}` | `Api/Endpoints/StorefrontEndpoints.cs`, `Storefront/StorefrontService.cs` |
| 3.20 | Bot `/start shop_{slug}` answers with the Mini App link | `Application/Telegram/TelegramWebhookService.cs` |

### 3C — Contract (`backend` generates, `devops` commits)

| # | Task |
|---|---|
| 3.21 | Regenerate `contracts/openapi.json`: `cd backend && dotnet run --project src/TelegramCrm.Api -- --generate-openapi ../contracts/openapi.json` |
| 3.22 | Confirm the diff contains: 2 new POST endpoints, `tma-redirect`, `currency`/`miniAppUrl`/`shortId`/`miniAppProductUrl` fields, `products/{id}` without `format: uuid` |
| 3.23 | Confirm no `409`/`422` is declared for the new endpoints |

**Tests to write in this phase** (see ADR-0002 §5, ADR-0003 §5 for the full matrix):
`backend/tests/TelegramCrm.UnitTests/Currency/CurrencyConverterTests.cs`,
`.../Common/ProductShortIdTests.cs`, `.../Common/MiniAppLinkBuilderTests.cs`,
`backend/tests/TelegramCrm.IntegrationTests/Api/V021CurrencyTests.cs` (`C-01…C-17`),
`.../Api/V021TmaOnlyTests.cs` (`T-01…T-20`).

**Do:** one arithmetic implementation shared by preview and apply; ordering by `Id` ascending in both; every amount type from ADR-0002 §3.5; `AsNoTracking` everywhere on the read path.
**Don't:** hand-edit `contracts/openapi.json`; convert orders; add a `409`; use Postgres `ROUND` in one path and C# in the other; add a new `DbSet`; widen the `Merchant` policy for the currency endpoints (owner-only is enforced in the service).

**Gate (all real commands, pasted into the phase report):**
```
dotnet build backend/TelegramCrm.sln --no-restore -c Release
dotnet test  backend/TelegramCrm.sln -c Release          # TEST_POSTGRES_CONNECTION_STRING set
```
plus `qasec`-visible output proving `C-*`/`T-*` ran against PostgreSQL 16 (not InMemory).

---

## Phase 4 — Frontend wiring (`frontend`) — functional only, scope-locked

| # | Task | File |
|---|---|---|
| 4.1 | Regenerate types from the committed contract | `frontend/src/types/api.d.ts` via `pnpm gen:api` |
| 4.2 | Type `initDataUnsafe.start_param`; read precedence `start_param` → `tgWebAppStartParam` → `?startapp=` | `frontend/src/shared/lib/telegram.ts` |
| 4.3 | `parseStartParam` returning `merchant` / `storefront` / `product` | `frontend/src/shared/lib/telegram.ts` |
| 4.4 | Route by parse result; `/merchant` default | `frontend/src/app/EntryRedirect.tsx` |
| 4.5 | Product page accepts a GUID **or** a 22-char token as `productId` (no client-side decoding, no re-encoding) | `frontend/src/features/storefront/StorefrontProductDetailPage.tsx` |
| 4.6 | Currency change: currency field calls preview, lists `roundedItems` + `samples` + totals in the existing dialog primitives, then calls apply with `fromCurrency` — it must never send `PATCH` with a changed currency | `frontend/src/features/merchant/MerchantSettingsPage.tsx` |
| 4.7 | Render every order (storefront + merchant) with its own `currency` | `features/storefront/StorefrontOrdersPage.tsx`, `StorefrontOrderDetailPage.tsx`, `features/merchant/MerchantOrdersPage.tsx` |
| 4.8 | Money formatting decimals per currency (`0` for `IRR`/`IRT`, `2` for `USD`/`EUR`) | `frontend/src/shared/lib/format.ts` |
| 4.9 | Show/copy `miniAppUrl`; two i18n keys for the browser fallback | `features/merchant/MerchantSettingsPage.tsx`, `locales/fa.json`, `locales/en.json` |

**Do:** reuse existing components (`Dialog`, `ConfirmDialog`, `Button`, `Input`, `Select`); surface the server's `code` in the error toast (`currency_change_requires_conversion_endpoint`, `currency_change_stale_preview`, `acknowledge_no_conversion_required` are all user-actionable).
**Don't:** design anything (v0.2.5), build a currency wizard, add a new component library, encode short ids, re-compute rounding client-side, or format amounts with the shop's *current* currency when the order carries its own.

**Gate:** `pnpm install --frozen-lockfile && pnpm gen:api && pnpm typecheck && pnpm lint && pnpm test && pnpm build` all green; Playwright smoke covers: open by `shop_{slug}` → catalogue; open by `shop_{slug}__p_{token}` → product; no `start_param` → `/merchant`; currency change preview→apply; old order still shows the old currency; browser entry shows the Telegram fallback.

---

## Phase 5 — Verification & security review (`qasec`)

| # | Attack | Expectation |
|---|---|---|
| 5.1 | Preview/apply parity | Field-by-field equal except `appliedAt` (`C-04`) |
| 5.2 | Double apply / retry | `400 currency_change_stale_preview`, prices converted once (`C-05`) |
| 5.3 | Cross-tenant conversion | Tenant A's preview/apply never reads or writes tenant B (`C-17`) |
| 5.4 | Role escalation | `MerchantStaff` → `403 forbidden_role` on both endpoints (`C-13`) |
| 5.5 | Gate bypass | No token / forged token / DevAuth token on storefront + merchant → `401 telegram_auth_required` (`T-01…T-05`) |
| 5.6 | Gate over-blocking | `/api/v1/health`, `/api/v1/auth/telegram`, `/api/v1/public/**`, `/api/v1/telegram/webhook`, `/files/**`, `/openapi/**` all reachable (`T-07…T-10`) |
| 5.7 | `tma-redirect` leakage | Exact key set only; no catalogue/price/count; unknown ≡ inactive (`T-13`, `T-15`) |
| 5.8 | Short-id mutations | Non-canonical trailing-bit variants, 21/23 chars, `../`, cross-tenant → `404 product_not_found` (`T-16`, `T-17`) |
| 5.9 | Link budget | Product link `<= 64` chars up to slug 32; `null` above (`T-20`) |
| 5.10 | History integrity | Currency change leaves `Orders`/`OrderItems` byte-identical; open orders do not block (`C-11`, `C-12`, `T-11`) |
| 5.11 | Migration | Backfill correct on seeded pre-migration data (`C-16`) |
| 5.12 | Contract drift | Committed `openapi.json` matches the build (`contract-check`) |

**Do:** report with real command output; separate **Blocking** (correctness, contract drift, tenant isolation, secret exposure, gate bypass) from **Non-blocking** (style, minor refactor).
**Don't:** approve on a self-declared pass; don't re-run only the happy paths.

**Gate:** zero blocking findings + a signed test report linked in the PR description.

---

## Phase 6 — PR delivery (`devops`) — NO MERGE

| # | Task |
|---|---|
| 6.1 | Open the PR `feat/v0.2.1-currency-tma-only` → `main` with: scope summary, the two ADRs, the request doc, test evidence, breaking-change note (storefront now TMA-only) |
| 6.2 | Ensure every required CI job is green on the PR head |
| 6.3 | Request `architect` approval of the regenerated contract (`Contract`, `CurrencyChange*`, `TmaRedirectDto`, order/product field additions) |
| 6.4 | STOP at an open, green PR. The team is forbidden to merge to `main`/`production`; merge + deploy are owner actions |

**Do:** include the intentional breaking changes in the PR body and the release notes draft.
**Don't:** force-push `main`, merge (to any branch), tag, deploy, or touch the `production` branch / production `.env`.

---

## Ownership & handoff rules (unchanged, ADR-0001 §3)

| Path | Owner |
|---|---|
| `backend/src/**`, `backend/tests/**`, `contracts/openapi.json` (generated) | `backend` (contract approved by `architect`) |
| `frontend/src/**`, `frontend/e2e/**` | `frontend` |
| `docs/architecture/**`, `docs/decisions/**`, `docs/requests/**`, `TASKS.md` | `architect` |
| `.github/workflows/**`, `infrastructure/**`, `.env.example`, `docs/operations.md`, git/PR operations | `devops` |
| Test reports, security findings | `qasec` |

No agent edits a path it does not own; a needed change outside ownership is requested from its owner. Only `devops` runs git/`gh`. No peer-to-peer delegation — all handoffs go through `default` (Orchestrator).

---

# Sprint v0.2.5 — UI/UX Revolution (`Design System v2`) + UX-01…UX-05 — appended

- **Design input:** `docs/decisions/ADR-0004-design-system-v2.md` (mission reference ADR-03), `docs/requests/v0.2.5-ui-ux-revolution.md`, `docs/decisions/diagrams/adr-0004-token-flow.drawio`
- **Branch:** `feat/v0.2.5-ui-ux-revolution`, base `5045c29` (`main` after PR #13)
- **Scope lock:** frontend-only. No `backend/**`, no migration, no `contracts/openapi.json` change, no `pnpm gen:api`, no production deploy, no PostgreSQL on the VM.
- **Rule:** waves run strictly in order. A wave does not start before the previous wave's gate is **green with real pasted output**. A self-declared "done" is a rejection.
- **Status legend:** `☐` not started · `◐` in progress · `✅` done with pasted evidence · `✖` blocked (reason required).

## v0.2.5 wave index

| # | Wave | Owner | Depends on | Primary output | Gate |
|---|---|---|---|---|---|
| W1 | Design System v2 foundation | **frontend** | — | tokens, typography, `overlay-behaviour.ts`, 7 shared components, theme/sync wiring | `typecheck` + `lint` + `vitest` + `build` green; bundle budget (§3.6) respected; `tokens.test.ts` green |
| W2 | Storefront redesign + `OpenInTelegramPage` | **frontend** | W1 | catalogue, product, cart, checkout, order tracking, browser entry page | same four commands green; E2E selectors matched statically |
| W3 | Merchant panel + UX-01…UX-04 | **frontend** | W2 | dashboard, products, orders, customers, settings + currency sheet + slug generator + `fa.json` + disclosure | same four commands green; `currency-sheet.test.ts`, `category-slug.test.ts`, `progressive-disclosure.test.tsx` green |
| W4 | UX-05 + audit + delivery | **qasec**, **devops**, **default** | W3 | `ux-copy-audit.test.ts`, audit report, E2E suite, green CI, open PR | every GitHub Actions job green including `e2e`; PR open against `main` |

### Wave 1 — Design System v2 foundation (`frontend`)

| Id | Task | Path | Status |
|---|---|---|---|
| 1.1 | Rewrite the palette as Telegram-first tokens (`var(--tg-theme-*, fallback)`), add `--border-strong`, adjust `--destructive`/`--destructive-foreground`/`--success`/`--warning` per ADR-0004 §3.1.2 | `frontend/src/index.css` | ☐ |
| 1.2 | Call `themeParams.bindCssVars()` once after `mount()`, guarded by `isCssVarsBound()` (ADR-0004 D-1) | `frontend/src/shared/lib/telegram.ts` | ☐ |
| 1.3 | `syncTelegramChromeColors` reads resolved tokens instead of hard-coded hexes | `frontend/src/shared/lib/telegram.ts` | ☐ |
| 1.4 | Overlay arbiter: refcounted scroll lock, single Escape listener, one BackButton entry per overlay, focus save/restore | `frontend/src/shared/ui/overlay-behaviour.ts` (**create**) | ☐ |
| 1.5 | Refactor `ModalDialog` onto the hook; delete `openModalCount`, the local `prevOverflow` and its own `keydown`/BackButton code | `frontend/src/shared/ui/dialog.tsx` | ☐ |
| 1.6 | `BottomSheet` per §3.3.1 (handle, CSS transition, `safe-bottom`, `BackButton`, focus trap) | `frontend/src/shared/ui/bottom-sheet.tsx` (**create**) | ☐ |
| 1.7 | `Skeleton` shapes `card` / `row` / `detail` / `gallery` + `SkeletonGroup` with `role="status"` | `frontend/src/shared/ui/skeleton.tsx` | ☐ |
| 1.8 | `StickyActionBar` + `--sticky-bar-height` `ResizeObserver` contract | `frontend/src/shared/ui/sticky-action-bar.tsx` (**create**) | ☐ |
| 1.9 | `SegmentedControl` (radiogroup, roving tabindex, direction-aware indicator) | `frontend/src/shared/ui/segmented-control.tsx` (**create**) | ☐ |
| 1.10 | `FilterChips` (`aria-pressed` multi / radiogroup single, 44 px, `snap-x`) | `frontend/src/shared/ui/filter-chips.tsx` (**create**) | ☐ |
| 1.11 | `LightboxImage` (swipe, pinch-zoom, direction-aware arrows, `aria-live` counter) | `frontend/src/shared/ui/lightbox-image.tsx` (**create**) | ☐ |
| 1.12 | `ProductCardV2` (4:5 image, stock badge, `formatMoney`, `+` → stepper) | `frontend/src/features/storefront/ProductCardV2.tsx` (**create**) | ☐ |
| 1.13 | `.type-display/title/body/caption` utilities; apply `tabular-nums` to every amount, counter and order number | `frontend/src/index.css` + consuming components | ☐ |
| 1.14 | Token + typography contract tests: declarations parse as `var(--tg-theme-*, hex)`, documented hexes match, every §3.1.2 ratio reproduced, `--border` the single allow-listed exception; `.type-*` present, `tabular-nums` sweep, Persian digits via `formatMoney` | `frontend/src/test/tokens.test.ts`, `frontend/src/test/typography.test.ts` (**create**) | ☐ |
| 1.15 | Overlay + sheet behaviour tests: refcount, single registration, Escape/dismissible, focus return | `frontend/src/test/overlay-behaviour.test.tsx`, `frontend/src/test/bottom-sheet.test.tsx` (**create**) | ☐ |

**Do:** keep `pushTelegramBackButton` as the only back-stack primitive; keep `ModalDialog`'s public props identical so no caller changes; express motion with transform/opacity only.
**Don't:** touch `frontend/src/types/api.d.ts`; add a second scroll-lock counter; introduce `MainButton`; hardcode a hex in a component; change `rtl-audit.test.ts` or `i18n-parity.test.ts`.

**Gate:**
```
pnpm --dir frontend typecheck
pnpm --dir frontend lint
NODE_OPTIONS=--max-old-space-size=2048 pnpm --dir frontend test -- --pool=forks --poolOptions.forks.singleFork=true
pnpm --dir frontend build          # must print the five §3.6 rows and stay inside budget
```

### Wave 2 — Storefront redesign (`frontend`)

| Id | Task | Path | Status |
|---|---|---|---|
| 2.1 | Minimal brand header, no `/slug` in the chrome, `SegmentedControl` cart/nav treatment | `frontend/src/features/storefront/StorefrontLayout.tsx` | ☐ |
| 2.2 | Compact search, horizontal category `FilterChips`, `sortBy` + `inStockOnly`, V2 grid with `SkeletonCard` | `frontend/src/features/storefront/StorefrontCatalogPage.tsx` | ☐ |
| 2.3 | Full-bleed swipeable gallery + `LightboxImage` + native share (`miniAppProductUrl`) + `StickyActionBar` | `frontend/src/features/storefront/StorefrontProductDetailPage.tsx` | ☐ |
| 2.4 | Stepwise checkout: address in `BottomSheet`, bold `requestContact`, shipping step with free-shipping threshold, payment step | `frontend/src/features/storefront/StorefrontCartPage.tsx` | ☐ |
| 2.5 | Address form: primary fields visible, optional fields in "تنظیمات پیشرفته", `inputMode`/`autoComplete` per ADR-0004 §3.8 | `frontend/src/features/storefront/CustomerAddressModal.tsx` | ☐ |
| 2.6 | Order timeline, `#1001`, `order.currency`, one-tap tracking-code copy, receipt zoom for the customer | `frontend/src/features/storefront/StorefrontOrderDetailPage.tsx` | ☐ |
| 2.7 | Brand-led browser entry: shop name from `tma-redirect`, prominent CTA preserving `startapp` | `frontend/src/features/storefront/OpenInTelegramPage.tsx` | ☐ |
| 2.8 | New/renamed keys in both locales with equal key sets | `frontend/src/locales/fa.json`, `frontend/src/locales/en.json` | ☐ |
| 2.9 | Match every new E2E selector statically against the TSX and `fa.json` (no local browser run) | `frontend/e2e/full-stack.mjs` (read-only for `frontend`) | ☐ |

**Do:** reuse `formatMoney`, `EmptyState`/`ErrorState`, `triggerHaptic`; keep the `TmaOnlyGate` wrapper untouched; every card/list must degrade to `Skeleton` → `EmptyState` → `ErrorState`.
**Don't:** compose `t.me` links client-side for sharing (only DTO-provided `miniAppUrl` / `miniAppProductUrl`); change `EntryRedirect` routing; drop `requestContact`; write to `localStorage`.

**Gate:** the four W1 commands, plus `grep -rn "localStorage" frontend/src` showing no new write path.

### Wave 3 — Merchant panel + UX-01…UX-04 (`frontend`)

| Id | Task | Path | Status |
|---|---|---|---|
| 3.1 | Grouped-list settings sections; currency row opens the sheet; remove the inline wizard and the floating "بستن" | `frontend/src/features/merchant/MerchantSettingsPage.tsx` | ☐ |
| 3.2 | UX-01: wizard rendered inside `BottomSheet`; active currency absent from the target list; mode/rate sections hidden until a different target is chosen | `frontend/src/features/merchant/CurrencyChangeWizard.tsx` | ☐ |
| 3.3 | UX-02: slug generator (`cat-` + 6 base36, `^cat-[a-z0-9]{6}$`, 3 attempts total, `slug_taken` only) | `frontend/src/features/merchant/category-slug.ts` (**create**) | ☐ |
| 3.4 | UX-02: category form drops the slug field, resends `editing.slug` on edit, moves name-en/sort-order into "تنظیمات پیشرفته" | `frontend/src/features/merchant/MerchantProductsPage.tsx` | ☐ |
| 3.5 | UX-02 cleanup: retire `slugifyCategoryName` (and its `merchant-panel.test.tsx` case) once unused | `frontend/src/features/merchant/merchant-state.ts`, `frontend/src/test/merchant-panel.test.tsx` | ☐ |
| 3.6 | UX-03: line-by-line `fa.json` rewrite; remove `جادوگر`, `آدرس کوتاه`, `اسلاگ`, `شناسه`, technical errors; keep key parity | `frontend/src/locales/fa.json`, `en.json` | ☐ |
| 3.7 | UX-04: progressive disclosure for product, shipping, address, settings, onboarding + full `inputMode`/`autoComplete` matrix | the six form files listed in ADR-0004 §3.8 | ☐ |
| 3.8 | Dashboard: KPI cards, "نیازمند اقدام فوری", one-tap shop-link share card | `frontend/src/features/merchant/MerchantDashboardPage.tsx` | ☐ |
| 3.9 | Products: card/row with thumbnail + stock badge, filters that survive 360 px | `frontend/src/features/merchant/MerchantProductsPage.tsx` | ☐ |
| 3.10 | Orders: processing vs payment status split, receipt `LightboxImage` with the bank-verification banner, approve/reject | `frontend/src/features/merchant/MerchantOrdersPage.tsx` | ☐ |
| 3.11 | Customers: profile with bold "چت مستقیم در تلگرام", tidy tag management | `frontend/src/features/merchant/MerchantCustomersPage.tsx` | ☐ |
| 3.12 | Tests: sheet flow, generator retry/edit, disclosure default-collapsed | `currency-sheet.test.tsx`, `category-slug.test.ts`, `progressive-disclosure.test.tsx` (**create**) | ☐ |

**Do:** keep every v0.2.1 error-code branch in the wizard (`currency_change_stale_preview`, `forbidden_role`, `invalid_exchange_rate`, `invalid_rounding_step`, `mode_not_supported_for_currency_pair`, `acknowledge_no_conversion_required`); keep `fromCurrency` on apply.
**Don't:** send `PATCH /merchant/shop` with a changed currency; retry the category create on any code other than `slug_taken`; render `slug` anywhere; weaken `i18n-parity.test.ts`.

**Gate:** the four W1 commands, plus `pnpm --dir frontend test` showing ≥ 55 tests green.

### Wave 4 — UX-05, audit and delivery (`qasec` → `devops`)

| Id | Task | Owner | Path | Status |
|---|---|---|---|---|
| 4.1 | UX-05 copy audit: banned word/status list, `[^A-Za-z0-9_]` boundaries, exact-equality for raw statuses, exported list | `qasec` | `frontend/src/test/ux-copy-audit.test.ts` (**create**) | ☐ |
| 4.2 | Code + security audit: no `dangerouslySetInnerHTML` in new components, no data leak on `OpenInTelegramPage`, `401 telegram_auth_required` intact, zero `localStorage` | `qasec` | audit report in the PR | ☐ |
| 4.3 | E2E authoring: theme/lang seed + reload, 360/390 overflow, currency sheet, category create/edit, receipt zoom, zero `localStorage` | `qasec` | `frontend/e2e/full-stack.mjs` | ☐ |
| 4.4 | Static selector match for every new E2E step (no local Chromium — Playwright/libnspr4 absent) | `qasec` | `node --check frontend/e2e/full-stack.mjs` | ☐ |
| 4.5 | Bundle report for W1–W3 collected into the sprint report | `default` | `STATUS.md` | ☐ |
| 4.6 | Clean commits, push, PR to `main` (no merge, no deploy, no production `.env`) | `devops` | PR | ☐ |
| 4.7 | All GitHub Actions jobs green on the PR head (`frontend-build`, `lint`, `backend-build` 216 tests, `contract-check`, `compose-config`, `e2e`, `ci-status`) | `devops` | PR checks | ☐ |

**Do:** report Blocking vs Non-blocking separately; treat the CI `e2e` job as the only real execution of the Playwright suite.
**Don't:** attempt a local browser run; merge, tag, deploy, or touch `production`; start a PostgreSQL container; raise a bundle threshold without an ADR-0004 amendment.

**Gate:** PR open against `main` with every CI job green, including `e2e` (zero horizontal overflow at 360 px and 390 px in all four FA/EN × light/dark combinations).

## v0.2.5 status ledger (append one row per wave, do not rewrite)

| Wave | Owner | Gate result | Bundle (entry / largest lazy / largest page / CSS gzip) | Date (UTC) | Note |
|---|---|---|---|---|---|
| W1 | `frontend` | ☐ | ☐ | — | — |
| W2 | `frontend` | ☐ | ☐ | — | — |
| W3 | `frontend` | ☐ | ☐ | — | — |
| W4 | `qasec` / `devops` | ☐ | ☐ | — | — |

## v0.2.5 carried-forward constraints

| Id | Constraint | Owner |
|---|---|---|
| C-1 | `themeParams.bindCssVars()` must be called before any token is trusted in a real client (ADR-0004 D-1) — without it every `--tg-theme-*` is undefined and the app silently renders fallbacks | `frontend` |
| C-2 | `--border-strong` must be applied to every interactive boundary; a missed `Input` keeps the 1.42:1 border | `frontend`, verified by `qasec` |
| C-3 | Rule T-4: hint text (`text-muted-foreground`) never on `bg-muted`/`bg-secondary` | `frontend` |
| C-4 | Slug retries happen **only** on `slug_taken` (HTTP 409); any other error surfaces immediately | `frontend` |
| C-5 | px numbers in ADR-0004 §3.1.2 were computed on this VM; a palette change requires re-running the contrast script and updating the ADR | `architect` |
| C-6 | No `frontend/src/types/api.d.ts` churn: the contract is frozen at the v0.2.1 shape this sprint | `devops` review |


---

# Chunk 4 — Merchant panel: layout, dashboard, orders, customers (`Design System v2`) — appended

- **Design input:** `docs/requests/chunk4-merchant-panel.md` (contract), `docs/decisions/adr-chunk4-merchant-panel.md`
  (bundle strategy + page decisions), `docs/ui-reference/EXECUTION_PLAN.md` §5 "Chunk 4", `DESIGN_SPEC.md`, `ADR-0004`.
- **Branch:** `feat/ui-chunk4-merchant-panel`, cut from `main` @ `8ab79b92` (PR #21 merge).
- **Operative budget (measured at the branch HEAD):** entry 123,779/128,000 B · **total JS 289,539/291,840 B
  ⇒ 2,301 B headroom** · CSS 9,009/9,728 B (≤350 B of new CSS this chunk). Per-file gzip allocation and levers
  L1–L6 are binding — see ADR §4; `adr-chunk3-cart-checkout-orders.md` §7.6 was re-baselined to this figure.
- **Rule:** pages run in the order below; `pnpm build && pnpm bundle:check` is run **after each page**, with the
  four-file gzip table recorded. A red gate is a stop, not a warning. No commit/push/PR before the owner approves
  the gate report and the three contact sheets.

## Chunk 4 phase index

| # | Phase | Owner | Depends on | Primary output | Gate |
|---|---|---|---|---|---|
| 1 | Intake & design (contract + ADR + budget) | `architect` | — | `docs/requests/chunk4-merchant-panel.md`, `docs/decisions/adr-chunk4-merchant-panel.md`, §7.6 amendment, these rows, draw.io diagram | Spec, per-file budget and deferred-scope decisions fixed; owner decisions D-C4-1/2/3 answered or defaulted to **not built** |
| 2 | Branch | `devops` | 1 | `feat/ui-chunk4-merchant-panel` from `main` @ `8ab79b92` | Clean tree, HEAD = `8ab79b92` |
| 3 | Implementation | `frontend` | 2 | 5 in-scope files + 3 fixtures + 2 new tests + `STRICT_DIRS` per-file entries | `pnpm typecheck && pnpm lint && pnpm test` green; `tokens:check` **0 errors / 0 warnings**; `bundle:check` PASS with total ≤ 291,840 B after every page |
| 4 | Independent verification + visual audit | `default` then `qasec` | 3 | gate log, 3 × `ui:audit` on `vite build` + `vite preview`, `report.json` + `contact-sheet.png`, spec-compliance & security review | All gates green; C4-A1…A8 evidenced; 4 modes PASS on 3 routes; zero blocking findings |
| 5 | Owner visual approval, then delivery | owner → `devops` | 4 | approved contact sheets → scoped commit, push, PR to `main`, `STATUS.md` | PR OPEN against `main`, CI green, no merge (owner-only) |

> **Phase 1 gate — satisfied 2026-12-02 (with a recorded deviation):** contract + ADR + §7.6 amendment + C4 rows
> are on disk and were cross-checked by `default` against `api.d.ts`, `contracts/openapi.json`, the locale files
> and a fresh `bundle:check` measurement (one fix: the customer fixture field list now matches the frozen
> `CustomerDto`). Owner decisions D-C4-1/2/3 default to **not built**. `architect`'s final ratification pass was
> skipped by owner instruction after repeated provider outages (429/503); the draw.io data-flow diagram is a
> deferred docs follow-up, not a code gate.

## Wave C4-A — Shell + dashboard (`frontend`)

| Id | Task | Path | Δ cap (gzip) | Status |
|---|---|---|---|---|
| C4-1 | L1: single nav renderer — one `NavLink`/`aria-current` component mapped in both the desktop sidebar and the mobile bottom bar; exactly five destinations; `pb-[env(safe-area-inset-bottom)]`; redirect contract (`/auth`, `/onboarding`) unchanged | `frontend/src/features/merchant/MerchantLayout.tsx` | +150 | ☐ |
| C4-2 | Dashboard reshape: header → 2×2 KPI grid (2-up base, 4-up only at `lg`) → "needs action" groups → recent orders / shop link; L4 query-identical (three existing `pageSize=1` totals, no new endpoint); `tabular-nums` on every figure, 44 px card targets; delete superseded render helpers | `frontend/src/features/merchant/MerchantDashboardPage.tsx` | +550 | ☐ |
| C4-3 | **Not built (D-C4-3, no data in the frozen contract):** sales-target ring, chart, promo banner, growth map, per-product deltas. No fake data, no placeholder numbers | — | 0 | ☐ recorded |
| C4-4 | Extend `test/merchant-dashboard.test.tsx` for the grid breakpoints/`tabular-nums`; keep `test/typography.test.ts` green; `test/app-shell.test.tsx` may only gain `aria-current="page"` + ≤5 bottom-nav pins | `frontend/src/test/merchant-dashboard.test.tsx`, `app-shell.test.tsx` | — | ☐ |

## Wave C4-B — Orders (`frontend`)

| Id | Task | Path | Δ cap (gzip) | Status |
|---|---|---|---|---|
| C4-5 | Status tabs with **real** counts: six cached `pageSize=1&status=<S>` queries (`staleTime: 60_000`, enabled only on `/merchant/orders`), `total` per tab, "All" from the unfiltered list; a failed count renders the tab **without** a number and never blocks the list; `role="tab"`/`tablist`, `aria-selected`, arrow-key navigation, roving `tabIndex` | `frontend/src/features/merchant/MerchantOrdersPage.tsx` (+ `merchant-state.ts` if shared) | inside C4-6 | ☐ |
| C4-6 | Rows as `main ol > li` with a 44 px expand button (`aria-expanded`, `aria-controls`, chevron mirrored in RTL) and an expanded region holding the existing detail grid (items, shipping, payment decision, timeline via `/orders/{id}` + `/history`); L2: delete the `ModalDialog` detail path, do not copy it; in-card pagination; toolbar keeps the status + payment chip filters (payment filter page-scoped, existing `orders.paymentFilterScopeHint`) | `frontend/src/features/merchant/MerchantOrdersPage.tsx` | +750 | ☐ |
| C4-7 | C4-A5 optimistic status transitions: `onMutate` cancel + snapshot + patch, `onError` restore + inline `role="status"` message, 409 `concurrency_conflict` uses the existing message and refetches; illegal transitions rejected client-side via `getNextOrderStatuses`; terminal statuses have no action buttons; no `role="alert"` | `frontend/src/features/merchant/MerchantOrdersPage.tsx`, `merchant-state.ts` | — | ☐ |
| C4-8 | **Not built:** orders search (list endpoint has no `q` parameter), Export (D-C4-1, no locale key and `locales/*.json` locked), accent "New Order" (D-C4-2, no `POST /merchant/orders`) | — | 0 | ☐ recorded |
| C4-9 | New `test/merchant-orders-detail.test.tsx` (expanded-row grid + transition buttons, moved out of the list test); retarget `merchant-orders.test.tsx` selectors to the new DOM only where the old selector pinned superseded markup — every such edit is named in the PR body with its reason | `frontend/src/test/merchant-orders-detail.test.tsx` (**create**), `merchant-orders.test.tsx` | — | ☐ |

## Wave C4-C — Customers + shared chrome + fixtures (`frontend`)

| Id | Task | Path | Δ cap (gzip) | Status |
|---|---|---|---|---|
| C4-10 | L3: shared merchant list chrome (tabs + toolbar + row shell) emitted once from a single module so orders and customers do not duplicate the same JSX; **measure** the four files after extraction — if the shared module costs more than it saves, revert it and keep the smaller local implementation | `frontend/src/features/merchant/MerchantListChrome.tsx` (**create**, optional) | shared saving | ☐ |
| C4-11 | Customers reshape: tag filter, search (`q` exists), rows with 44 px expansion, in-card pagination, detail grid with `https://t.me/<username>` chat link and `tel:` fallback (`resolveChatHref`), tag add/remove via the existing endpoints, accent "Add Customer" in a `BottomSheet` + `useOverlayBehaviour` (`POST /merchant/customers`) | `frontend/src/features/merchant/MerchantCustomersPage.tsx` | +700 | ☐ |
| C4-12 | C4-A6 tenancy: every query key keeps `['merchant', tenantKey, …]`; 403 renders a permission message, `NOT_FOUND` stays masked, no retry storm; **zero diff** to `shared/api/client.ts` | `frontend/src/features/merchant/*` (5 in-scope files) | — | ☐ |
| C4-13 | New `test/merchant-tenancy.test.tsx` (403/`NOT_FOUND` masking surfaces as a message, no retry storm) | `frontend/src/test/merchant-tenancy.test.tsx` (**create**) | — | ☐ |
| C4-14 | Three audit fixtures seeded with a valid token, `tenants`, explicit `activeTenant`, only `/api/v1/` stubs matched by method + pathname + query subset, UUIDv4 ids, `expect.min` ≥ 1, only fields present in the frozen `api.d.ts`: products/orders/customers paged totals, six per-status count stubs, `/orders/{id}`, `/orders/{id}/history`, `/customers/{id}/orders`, `/tags` | `frontend/scripts/audit-fixtures/merchant-dashboard.json`, `merchant-orders.json`, `merchant-customers.json` (**create**) | — | ☐ |
| C4-15 | `STRICT_DIRS`: append the five in-scope files as **per-file** entries (plus any new file from C4-10); `src/features/merchant` must **not** become a folder entry — six files belong to Chunk 5 | `frontend/scripts/check-design-tokens.mjs` | — | ☐ |
| C4-16 | Per-page gzip table recorded against the §2 baseline; each file inside its ADR §4.1 cap, 151 B reserve intact; CSS delta ≤ 350 B; any cap breach reclaims/hoists first, then re-allocates explicitly or escalates — never raise `ENTRY_MAX`/`TOTAL_JS_MAX`/`CSS_MAX` | `STATUS.md`, PR body | — | ☐ |

## Wave C4-D — Verification, visuals and delivery (`default` → `qasec` → owner → `devops`)

| Id | Task | Owner | Status |
|---|---|---|---|
| C4-17 | Independent gate run on a clean build: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm tokens:check` (0/0), `pnpm bundle:check` (total ≤ 291,840 B) | `default` | ☐ |
| C4-18 | `ui:audit` on the **built** bundle via `vite preview --port 4173 --strictPort` for `/merchant`, `/merchant/orders`, `/merchant/customers` with the three fixtures: `main ul > li` ≥ 4, `main a[href="/merchant/orders"]` ≥ 1; `main ol > li` ≥ 3 + `[role="tab"]` ≥ 4; `a[href^="https://t.me/"]` ≥ 3 + `input[type="search"]` ≥ 1; zero `[role=alert]`, zero `[aria-busy=true]`, no horizontal overflow at 360 px in any of the 4 modes | `default` | ☐ |
| C4-19 | Spec-compliance (C4-A1…A8), test-suite re-run, security/secret review; any assertion weakened or retargeted is listed with its reason | `qasec` | ☐ |
| C4-20 | Gate report + three contact sheets to the owner; **commit/push/PR only after approval** | `default` → owner | ☐ |
| C4-21 | Scoped commit, push, PR to `main` (no merge, no deploy); PR body carries the measured budget table, the deferred decisions D-C4-1/2/3 and every retargeted assertion | `devops` | ☐ |

## Chunk 4 status ledger (append one row per wave, do not rewrite)

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| C4-A | `frontend` | ☐ | ☐ | — | — |
| C4-B | `frontend` | ☐ | ☐ | — | — |
| C4-C | `frontend` | ☐ | ☐ | — | — |
| C4-D | `default` / `qasec` / `devops` | ☐ | ☐ | — | — |

## Chunk 4 carried-forward constraints

| Id | Constraint | Owner |
|---|---|---|
| C4-C1 | No new dependency, no new i18n key, no `locales/*.json` diff, no new `design-tokens-allow`, no raw colour, no physical directional class, no `100vh`/`h-screen`, no arbitrary z-index | `frontend`, verified by `qasec` |
| C4-C2 | No backend change, no `contracts/openapi.json` or `frontend/src/types/api.d.ts` churn, no `shared/api/client.ts` diff | `devops` review |
| C4-C3 | Six files belong to Chunk 5 and must not be edited: `MerchantProductsPage`, `MerchantSettingsPage`, `CurrencyChangeWizard`, `ShippingMethodModal`, `category-slug.ts`, `currency-wizard-rules.ts` | `frontend` |
| C4-C4 | No fake data, no fake client-side pagination/search/counts; the five data-less dashboard blocks, orders search, Export and New Order stay **not built** | `frontend`, `qasec` |
| C4-C5 | No `role="alert"` for derived conditions, no new `aria-live`; the six count queries are the only extra-request pattern allowed (cached, `pageSize=1`) | `frontend` |

---

# Chunk 5 — Merchant products + settings, legacy CSS deletion

- **Design input:** `docs/requests/chunk5-merchant-products-settings.md`, `docs/decisions/adr-chunk5-merchant-products-settings.md`, `docs/ui-reference/EXECUTION_PLAN.md` §Chunk 5
- **Branch:** `feat/ui-chunk5-merchant-products-settings` (cut from `main` @ `50c0ed0`; no push until Gate 5)
- **Rule:** Gate 1 = the ratified ADR + request above (no `architect` run). One or two implementation waves, targeted
tests in-loop, one combined gate at the end, owner approval before `devops` ships.

## Wave C5-A — Settings rebuild + CSS close-out (`frontend`)

| Id | Task | Path | Δ cap (gzip) | Status |
|---|---|---|---|---|
| C5-1 | Rebuild `/merchant/settings` on §6.7 form cards: profile (`#settings-shop-name`, slug read-only), storefront-link card, branding (logo / default product image), currency read-only + sheet CTA, checkout settings, shipping list, shop-info key-value editor; one sheet shell for shipping edit; destructive delete via `ConfirmDialog`; `merchant-state.ts` codec unchanged | `frontend/src/features/merchant/MerchantSettingsPage.tsx`, `ShippingMethodModal.tsx` | **+0** (target −200) | ☐ |
| C5-2 | Currency wizard rebuilt on `BottomSheet` with preview → confirm → irreversible ack; payloads and rules untouched | `CurrencyChangeWizard.tsx`, `currency-wizard-rules.ts` | inside C5-1 | ☐ |
| C5-3 | L4 bridge: delete legacy `:root`/`.dark`/`@theme inline`/`.type-*` from `index.css`; port the eight names as `var(<DESIGN_SPEC token>)` aliases **plus** their `@theme` mappings **plus** `.type-*` with legacy metrics into `tokens.css` (ADR §4.4/§5.3 — aliases are a bridge, not the destination); zero new hex | `frontend/src/index.css`, `frontend/src/styles/tokens.css` | CSS ≤ 8,704 (bridge lands ≈ 8,951) | ☐ |
| C5-4 | Re-point `test/typography.test.ts` at `styles/tokens.css`; extend `tokens-v2.test.ts` with the alias table; new `test/design-token-aliases.test.ts`, `test/css-layer-cleanup.test.ts` | tests | — | ☐ |
| C5-5 | Wave gate: combined `typecheck && lint && tokens:check && test && build && bundle:check`; record per-surface + ceilings; `total ≤ 290,900 B` | `STATUS.md` | — | ☐ |

## Wave C5-B — Products rebuild + gates (`frontend`, then `default`)

| Id | Task | Path | Δ cap (gzip) | Status |
|---|---|---|---|---|
| C5-6 | Products list rebuilt: tabs (Products/Categories, counts), `input[type="search"]`, `Card > ul.divide-y > li` rows with 40×40 thumbnail, price/stock `tabular-nums`, action set (Edit / Images / Stock / Copy+Share / Delete) with `shrink-0` 44 px controls | `MerchantProductsPage.tsx` | **+600** (target −300) | ☐ |
| C5-7 | L2 one `MerchantFormSheet` + local `Field`: add/edit product (**`#product-name` contract id**), category create/rename (slug via `category-slug.ts`, unchanged retry rules), stock adjust, image manager (3-up tiles, set-primary, delete, upload). If the shared shell costs more than it saves, keep the smaller local implementation and record it | `MerchantProductsPage.tsx` | inside C5-6 | ☐ |
| C5-8 | `STRICT_DIRS` → four folders (`src/components/ui`, `src/app`, `src/features`, `src/shared`); remove the per-file merchant + `shared/ui` entries; update `check-design-tokens.test.mjs` (named companion edit) | `frontend/scripts/check-design-tokens.mjs` (+ test) | — | ☐ |
| C5-8b | **L4 final (named scope exception):** class-token-only sweep of the 14 residual files (135 occurrences, mapping in ADR §4.2 L4), then delete the bridge from `tokens.css` once `grep` proves nothing references it; then free the last 14–60 B from the rebuilt pages' utilities | 14 named files + `tokens.css` | CSS ≤ 8,704 (floor 8,718 measured) | ☐ |
| C5-9 | Four audit fixtures (`merchant-products`, `merchant-product-create`, `merchant-product-edit`, `merchant-settings`) — frozen DTO fields only, data-URI images, `interact` for both product sheets | `frontend/scripts/audit-fixtures/*.json`, `test/audit-fixtures.test.ts` | — | ☐ |
| C5-10 | `CSS_MAX` 9,728 → **8,704** + `DESIGN_SPEC.md` §7 revert 9.5 → 8.5 kB with the migration note removed (`default` applies the spec line in the same commit) | `check-bundle-budget.mjs`, `design-spec` | — | ☐ |
| C5-11 | Extend `test/category-form.test.tsx`; keep `currency-sheet`/`currency-wizard`/`category-slug`/`product-share-links` green; retire `test/tokens.test.ts` with the assertion list | tests | — | ☐ |

## Wave C5-C — Verification, visuals, delivery (`default` → `qasec` → owner → `devops`)

| Id | Task | Owner | Status |
|---|---|---|---|
| C5-12 | One combined gate command on the final tree + `ui:audit` 4 modes × 4 screens on a fresh `build` + `preview` (127.0.0.1:4173, `--strictPort`) | `default` | ☐ |
| C5-13 | Diff review, C5-A1…A12, a11y/security, retired-assertion audit, contact sheets (`web-design-guidelines` + vision); no typecheck/lint/test/build re-run | `qasec` | ☐ |
| C5-14 | Gate report + four contact sheets to the owner; **no commit/push/PR before approval** | `default` → owner | ☐ |
| C5-15 | Scoped commit, push, PR to `main` (no merge); PR body: measured budget table, CSS flip, STRICT_DIRS collapse, retired assertions, D-C5-1…D-C5-6, the two untouched polish notes | `devops` | ☐ |

## Chunk 5 status ledger (append one row per wave, do not rewrite)

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| C5-A | `frontend` | PASS (combined gate exit 0, 533 tests, 4/4 modes) | 290,882 / 123,804 / 8,964 | 2026-12-02 | settings 9,641 B → +318 over its surface cap, covered by aggregate slack (ratified) |
| C5-B | `frontend` | PASS (combined gate exit 0, 551 tests, 20/20 mode runs) | 291,014 / 123,787 / 8,645 | 2026-12-02 | sweep + bridge deletion; `CSS_MAX` flipped to 8,704 (59 B headroom); D-C5-7 radius remnant kept at 0 byte cost |
| C5-C | `default` / `qasec` / `devops` | qasec review in flight | 291,014 / 123,787 / 8,645 | 2026-12-02 | owner approval required before `devops` ships |

## Chunk 5 carried-forward constraints

| Id | Constraint | Owner |
|---|---|---|
| C5-C1 | No new dependency, no new Radix primitive, no new library export (`useQueries` specifically banned here), no new `design-tokens-allow`, no raw colour, no physical directional class, no `100vh`, no arbitrary z-index | `frontend`, verified by `qasec` |
| C5-C2 | No backend change, no `contracts/openapi.json` / `api.d.ts` churn, no `shared/api/*` diff, no `router.tsx`/`MerchantLayout.tsx`/`ui-visual-audit.mjs` diff | `devops` review |
| C5-C3 | Chunk 1–4 files are not edited. The three deferred polish items (D-C5-1/2/3) stay untouched in this chunk | `frontend` |
| C5-C4 | Total JS spend ≤ +600 B; `ENTRY_MAX`/`TOTAL_JS_MAX` untouched; `CSS_MAX` flips to 8,704 only with the ≤ 8,704 proof | `frontend`, `default` |
| C5-C5 | Every retired or retargeted assertion is named with its reason in `STATUS.md` and the PR body | `frontend`, `qasec` |

---

# Wave 2 — full-stack UI/UX polish + bundle-budget recovery — appended

- **Design input:** `docs/requests/wave2-fullstack-ui-polish.md` (contract + its `Design review` R1–R10),
  `docs/decisions/adr-wave2-stock-count-and-prepared-share.md` (D-W2-1…D-W2-6), `ADR-0003`, `DESIGN_SPEC.md` §6 item 8.
- **Branch:** `feat/ui-ux-polish-wave-2` (cut from `main` @ `adfb3f1`, PR #26 merged). **No merge, no deploy.**
- **Baseline (`bundle:check`, gzip -9):** entry 123,875/128,000 · **total JS 290,939/291,840 (901 B)** · CSS 8,530/8,704.
- **Rule:** item 6 is a hard prerequisite for items 1–5 to fit; a red `bundle:check` is a stop, not a warning.
  Code-splitting is not a budget lever — `TOTAL_JS_MAX` sums every emitted `.js`.

| # | Item | Owner | Target files | Acceptance |
|---|---|---|---|---|
| W2-1 | Stock count opt-in (domain → contract → UI → storefront) | **backend** then **frontend** | `Domain/Entities/Tenant.cs`, `Persistence/Configurations/TenantConfigurations.cs`, migration `AddShopShowStockCount` + snapshot, `Application/Merchant/MerchantPanelDtos.cs`, `Merchant/MerchantShopService.cs`, `Application/Storefront/StorefrontDtos.cs`, `Storefront/StorefrontService.cs`, `contracts/openapi.json`, `frontend/src/types/api.d.ts`, `MerchantSettingsPage.tsx`, `ProductCardV2.tsx`, `StorefrontProductDetailPage.tsx`, `StorefrontCatalogPage.tsx`, `locales/{fa,en}.json` | Migration SQL has `DEFAULT FALSE` and **no** `UPDATE` / `AlterColumn` / `DROP DEFAULT`; `showStockCount=false` by default in both DTOs and after a PATCH `{showStockCount:true}` in both reads; switch lives in the existing checkout draft and submits with the section's Save (R7); badge grain false/true/out-of-stock on card + PDP; `#shortId` gone; empty «مشخصات» not rendered; `storefront.inStockOnly` added without reusing `inStockOnlyLabel`; `i18n-parity` green |
| W2-2 | Prepared share — backend (`savePreparedInlineMessage`) | **backend** | `Api/Endpoints/PreparedShareEndpoints.cs` (**new**), `Application/Telegram/PreparedShareService.cs` (**new**), `Application/Abstractions/ITelegramPreparedMessageSender.cs` (**new**), `Infrastructure/Telegram/HttpTelegramPreparedMessageSender.cs` (**new**), `Api/Program.cs`, `contracts/openapi.json` | Bearer-authenticated (no new gate exemption); error matrix 401 `telegram_auth_required` / 404 `shop_not_found` (unknown ≡ inactive) / 404 `product_not_found` / 422 `invalid_share_kind`,`product_id_required` / 429 `rate_limited`+`Retry-After` / 503 `share_unavailable`; serialized payload has `user_id`, `result.type="article"`, `parse_mode="HTML"`, all four `allow_*`; escaping test decodes back to the original and cannot close the anchor; `MiniAppLinkBuilder` `null` → 503, fallback link used verbatim; limiter partitions on `telegram_user_id` 10/60 s |
| W2-3 | Prepared share — frontend + silent fallback | **frontend** | `shared/lib/telegram.ts`, `features/storefront/StorefrontProductDetailPage.tsx`, `features/merchant/MerchantDashboardPage.tsx` | `canShareMessage()` requires inside-Telegram **and** a function **and** `isVersionAtLeast('8.0')`; `sharePreparedMessage(id, onDone?)`; POST uses the existing `apiClient` session (no initData plumbing); any failure falls through to `shareProduct(url, text)` with no error toast; pending state + `triggerHaptic('success'|'error')`; no new dependency |
| W2-4 | Multi-image upload queue | **frontend** | `features/merchant/MerchantProductsPage.tsx` (`ImagesPanel`) | `<input multiple>`; new selection appends and dedupes on `name+size+lastModified`; 10-file cap with `merchant.catalog.queueLimit`; thumbnails via `URL.createObjectURL` revoked on remove/unmount; per-file × with file name in `aria-label`; nothing uploaded before the button; sequential upload via `mutateAsync`, failing file stays queued, summary `k of n`; `altText` applies to the whole batch; `autoFocus` picker label preserved |
| W2-5 | Edge-to-edge square imagery | **frontend** | `features/storefront/ProductCardV2.tsx`, `features/storefront/StorefrontProductDetailPage.tsx`, `src/test/product-card-v2.test.tsx` | Card media `aspect-square` + `object-cover` on the same neutral mat, image `pointer-events-none`; PDP centred `max-w-[260px] aspect-square` frame + `object-cover`, old `h-[260px]` mat deleted, swipe/keyboard/`touch-pan-y` and lightbox tap preserved; lightbox stays `object-contain`; `h1` + price inside 375×812; no horizontal overflow at 360 px |
| W2-6 | Bundle recovery + «فعال» picker placement | **frontend** | `frontend/index.html`, `shared/lib/telegram.ts`, `package.json`, `pnpm-lock.yaml`, `features/auth/AuthPage.tsx`, `src/test/*` | `telegram-web-app.js` added to `<head>` before the module entry; `@tma.js/sdk-react` gone from code and lockfile; 16 value + 2 type exports unchanged (sorted `Object.keys` snapshot + type-level file); `isTMA()` = non-empty `WebApp.initData`; start_param precedence incl. launch hash; refcounted BackButton via `WebApp.BackButton`; `bundle:check` green with **≥ 4,000 B** total-JS headroom; picker badges in an end-side column with the row locator (button text = shop name) still working and no `aria-label` added |

---

# Wave 7 — merchant panel & storefront About wave (11 items) — appended

- **Design input:** `docs/requests/wave7-merchant-panel-support.md` (items + `## Backend design (frozen)` F-1…F-9),
  `docs/architecture/wave7-bundle-risk.md` (per-item CSS/JS risk, deny list, consolidation levers, Δ budget),
  `AGENTS.md`, `docs/ui-reference/DESIGN_SPEC.md` §1/§3/§6.5/§7, `frontend/scripts/check-bundle-budget.mjs`
  (ceilings: `128000` entry / `307200` total JS / `8704` CSS — the total-JS ceiling was raised from
  `291840 B` (285 kB) to `307200 B` (300 kB) on 2026-12-05 by explicit owner decision; see ADR-0006).
- **Branch:** `feat/wave7-merchant-panel-support` (already cut from `main` @ `b1b3d02`, PR #32 merged).
  **No merge, no deploy.**
- **Baseline (`bundle:check`, gzip -9, measured on this branch):** entry **113,859/128,000** (14,141 B) ·
  total JS **289,342/291,840** (**2,498 B**) · CSS **8,521/8,704** (**183 B**). CSS headroom is the binding
  constraint: only selectors already emitted in `dist/assets/index-DWz6aUgf.css` may be used.
- **Rule:** waves run strictly in order and a phase does not start before the previous phase's gate is green with
  real pasted output. A red `bundle:check` is a stop, not a warning. `TOTAL_JS_MAX` sums every emitted `.js`, so
  code-splitting is not a budget lever.
- **Status legend:** `☐` not started · `◐` in progress · `✅` done with pasted evidence · `✖` blocked (reason
  required).

## Wave 7 phase index

| # | Phase | Owner | Depends on | Primary output | Gate |
|---|---|---|---|---|---|
| P1 | Backend W7-1 (five contact lists, no migration) | **backend** | frozen contract F-1…F-9 | projection + DTO + service call site + validator + `ConsumedKeys`, 3 test files extended, regenerated `contracts/openapi.json` | `dotnet format --verify-no-changes` · `dotnet build` 0/0 · unit + integration green on real PG16 · openapi regen idempotent |
| P2 | Frontend Wave A — orders/dashboard + shared receipt panel | **frontend** | P1 contract merged into `api.d.ts` | `ReceiptReviewPanel.tsx` (**new**), W7-7/8/9/10/11 | `npx tsc --noEmit -p tsconfig.app.json` · `npx eslint <files>` · targeted `vitest run` on the 4 affected test files |
| P3 | Frontend Wave B — settings multi-value + accordion + About page | **frontend** | P2 (shared locale files + the panel exist) | W7-1 client half, W7-2/3/4/5/6 | same three specialist commands on the settings/about surface |
| P4 | Orchestrator gates | **default** | P1–P3 | single chained gate + `ui:audit` 4×4 + e2e on `:8090` + fixture updates | the frozen chain below, exit 0, with pasted numbers |
| P5 | Security/quality review | **qasec** | P4 | one review round of the full diff | verdict APPROVE with 0 blocking |
| P6 | PR delivery | **devops** | P5 | PR against `main`, merge commit style, **no merge, no deploy** | PR open, CI green, owner approval requested |

### P1 — Backend W7-1 (`backend`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-1a | Five key constants + `MaxContactListItems` + `ConsumedKeys`; `switch` cases for the five plural keys; `ReadContactList` + per-type normalisers; `Truncate`/dedupe/`Take(5)` per F-1/F-3 | **backend** | `Application/Storefront/StorefrontAboutProjection.cs` | F-7 projection tests green; no key reaches `customFields` |
| W7-1b | `StorefrontShopDto` + `StorefrontAboutContent` gain the five `IReadOnlyList<string>` fields in the frozen F-2 order | **backend** | `Application/Storefront/StorefrontDtos.cs`, `Application/Storefront/StorefrontAboutProjection.cs` | build green; 28 → 33 parameters, `CustomFields` is argument 33 in the single call site |
| W7-1c | Single call site passes the five lists (no extra query, no extra projection call) | **backend** | `Application/Storefront/StorefrontService.cs` | integration round-trip green |
| W7-1d | Validator rules R2–R7c with the exact F-4 messages; `IsKey` reuse; `[]` accepted; blanks ignored-not-counted | **backend** | `Application/Merchant/MerchantPanelValidators.cs` | F-7 validator tests green; W6-8 `"at most 5"` message untouched |
| W7-1e | Projection + validator tests (14 + 9 cases per F-7), integration tests (+5) and the private `ShopDto` record extended | **backend** | `backend/tests/TelegramCrm.UnitTests/Storefront/StorefrontAboutProjectionTests.cs`, `…/UnitTests/Merchant/UpdateSettingsRequestValidatorTests.cs`, `backend/tests/TelegramCrm.IntegrationTests/Api/StorefrontAboutSettingsTests.cs` | `env -u APP_ENFORCE_TMA_ONLY … dotnet test` green on real PostgreSQL 16 |
| W7-1f | Regenerate the contract | **backend** | `contracts/openapi.json` (generated only) | regen idempotent: second run ⇒ `git diff --exit-code` = 0 |

**Do:** implement F-1…F-9 verbatim; keep `MaxSupportAccounts` and its message untouched; keep the single
`ShopSettings` read in `GetShopAsync`; keep every existing W6-8 test green without editing it.
**Don't:** add a migration, a table, an entity, a new endpoint, a new DTO type, or a second `StorefrontShopDto`
construction site; don't put the new keys in `_reservedKeyPrefixes`; don't truncate on write; don't change
`SupportTelegram`/`SupportTelegramAccounts` precedence; don't hand-edit `contracts/openapi.json`.

**Gate:**
```
dotnet format backend/TelegramCrm.sln --verify-no-changes
dotnet build backend/TelegramCrm.sln                      # 0 warnings / 0 errors
env -u APP_ENFORCE_TMA_ONLY TEST_POSTGRES_CONNECTION_STRING=... dotnet test backend/TelegramCrm.sln
# openapi regen per AGENTS.md, then: git diff --exit-code contracts/openapi.json
```

### P2 — Frontend Wave A: orders + dashboard + shared receipt panel (`frontend`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-A0 | Extract `<ReceiptReviewPanel>` from `OrderDetailRegion`: bank banner (W7-9 alignment), order number, amount, receipt image + lightbox, reject reason, approve/reject, the existing payment-decision mutation and its cache-invalidation list | **frontend** | `features/merchant/ReceiptReviewPanel.tsx` (**new**, colocated with its two merchant call sites — not `shared/ui`, which is domain-free), `features/merchant/MerchantOrdersPage.tsx` | orders-detail tests green; the panel is presentational + mutation only (host owns the detail query) |
| W7-7 | Orders closed card → 3 full-width rows (code + total · name + date · badges + disclosure toggle), no clipped money at 9 digits | **frontend** | `features/merchant/MerchantOrdersPage.tsx`, `src/test/merchant-orders.test.tsx` | 375 px line check; no `truncate` on the total; toggle ≥ 44 px |
| W7-8 | `orders.searchPlaceholder` shortened in **both** locales | **frontend** (A keys) | `locales/fa.json`, `locales/en.json` | no mid-word clip at 375 px; key parity holds |
| W7-9 | Bank box: `text-start` label + value in one column, value `<bdi dir="ltr">` + `tabular-nums` (via W7-A0) | **frontend** | `features/merchant/ReceiptReviewPanel.tsx`, `features/merchant/MerchantOrdersPage.tsx` | RTL and LTR aligned; `#1002` sits under its own label |
| W7-10 | Delete both «مشاهده همه سفارش‌ها» buttons | **frontend** | `features/merchant/MerchantDashboardPage.tsx` | `merchant.dashboard.viewAllOrders` becomes unreferenced and is **kept** in both locale files; the wave also removed 35 keys left with zero references (verified path-by-path, no dynamic lookup can produce them — recorded in the W7-G5 row and STATUS.md) |
| W7-11 | «بررسی فیش» opens an on-dashboard `ModalDialog` hosting the shared panel; no navigation; closes after a decision; urgent rows stop clipping the amount | **frontend** | `features/merchant/MerchantDashboardPage.tsx`, `src/test/merchant-dashboard.test.tsx` | dialog primitive (no new dependency); detail fetch is tap-driven; dashboard + orders caches invalidated; name **and** full amount readable |

**Do:** import `ModalDialog` from `shared/ui/dialog` and `LightboxImage` / `PaymentStatusBadge` from the existing
shared chunks (files already emitted ⇒ 0 total-JS cost); keep the orders detail **inline** (it must not become a
dialog — `merchant-orders-detail.test.tsx` pins "no dialog"); reuse the existing `invalidateOrderData` key list.
**Don't:** add a dependency, a new icon that is not already imported in `src/`, a new route, or a prefetch on the
dashboard; don't touch `locales` keys outside `orders.*` / `merchant.dashboard.*`; don't edit
`frontend/src/types/api.d.ts`.

**Gate:**
```
npx tsc --noEmit -p frontend/tsconfig.app.json
npx eslint frontend/src/features/merchant/MerchantOrdersPage.tsx \
           frontend/src/features/merchant/MerchantDashboardPage.tsx \
           frontend/src/features/merchant/ReceiptReviewPanel.tsx
npx vitest run frontend/src/test/merchant-orders.test.tsx \
               frontend/src/test/merchant-orders-detail.test.tsx \
               frontend/src/test/merchant-dashboard.test.tsx
```

### P3 — Frontend Wave B: settings multi-value, accordion, About page (`frontend`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-1g | Settings half of W7-1: five repeatable channel groups (row 1 visible, `+` disabled at 5 with the max hint, per-row destructive delete, `dir="ltr"` on machine values); write the plural key **and** mirror item 1 to the scalar in the same PUT; omit both keys when empty; `KNOWN_KEYS` += 5 | **frontend** (B keys) | `features/merchant/MerchantSettingsPage.tsx`, `src/test/merchant-settings-*.test.tsx` | payload shape matches F-9 exactly; row 1 keeps today's accessible name; `+` at cap is disabled with the hint |
| W7-2 | All eight sections become disclosures (`type="multiple"` equivalent), closed by default, trigger = icon + title + live summary; a section with a save/validation error opens automatically | **frontend** | `features/merchant/MerchantSettingsPage.tsx`, `src/test/merchant-settings-*.test.tsx` | keyboard + `aria-expanded` from the disclosure widget; the error-opens rule pinned by a test; existing per-section `<form>` submit unchanged. **Implemented as native `<details>`/`<summary>`, not Radix** — measured +8.1 kB gzip for `@radix-ui/react-accordion` (same figure that made Chunk 2 reject it); reconciliation recorded in the request doc §W7-2 and `ADR-0006` |
| W7-3 | Shop address `Input` → shared `Textarea rows={3}` (keep `id`, `<Label>`, error wiring, `maxLength`) | **frontend** | `features/merchant/MerchantSettingsPage.tsx` | `Textarea` chunk already loaded by this page ⇒ 0 JS delta |
| W7-4 | Support-account label moves **inside** its own button, `@username` on the same row; first account keeps `data-testid="about-support"`; `aria-label` keeps label + handle | **frontend** | `features/storefront/StorefrontAboutPage.tsx`, `src/test/storefront-about.test.tsx` | each button independent, ≥ 44 px; no label rendered outside the button |
| W7-5 | Channel rows: icon aligned with the title, values below it, `text-start` + `<bdi dir="ltr">`, one per line, each independently actionable; every value of a multi-value channel rendered | **frontend** | `features/storefront/StorefrontAboutPage.tsx`, `src/test/storefront-about.test.tsx` | `tel:` / `mailto:` / `openTelegramLink` / `openLink` per value; nothing truncated away |
| W7-6 | About header logo frame `size-9` → `size-16` (`rounded-control`, `object-cover`), title block `min-w-0 break-words`, placeholder icon scaled | **frontend** | `features/storefront/StorefrontAboutPage.tsx` | 375 px and desktop balanced; `size-20` is forbidden (adds CSS) |

**Do:** build **one** generic dynamic-row builder and drive all seven row groups from it (support accounts, custom
fields, and the five contact channels) — that is the only consolidation that pays for W7-2; derive the About
contact card from one data array instead of five copy-pasted `<li>` blocks.
**Don't:** add a `@theme` token, a spacing/opacity step, an arbitrary value, or any selector outside the emitted
set (`docs/architecture/wave7-bundle-risk.md` §1.1 is the deny list — `break-all`, `size-20`, `text-end`,
`rounded-md/lg`, `me-*`, `ps-2` are the realistic accidents); don't write `[]`; don't re-truncate on the client;
don't touch `merchant.settings.*` keys owned by P2's range or vice versa.

**Gate:**
```
npx tsc --noEmit -p frontend/tsconfig.app.json
npx eslint frontend/src/features/merchant/MerchantSettingsPage.tsx \
           frontend/src/features/storefront/StorefrontAboutPage.tsx
npx vitest run frontend/src/test/storefront-about.test.tsx \
               frontend/src/test/merchant-settings-custom-fields.test.tsx \
               frontend/src/test/merchant-settings-stock-count.test.tsx \
               frontend/src/test/merchant-settings-storefront-invalidation.test.tsx
```

### P4 — Orchestrator gates (`default`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-G1 | Regenerate the contract client | **default** | `contracts/openapi.json`, `frontend/src/types/api.d.ts` | `pnpm --dir frontend gen:api` + `git diff --exit-code` on both, twice |
| W7-G2 | Fixture updates for the audit matrix (see the gap list in `STATUS.md`): a 9-digit total row in `merchant-orders.json` **and** `merchant-dashboard.json`, multi-value lists in `storefront-about.json`, the five lists in `merchant-settings.json`, and accordion-open `interact` steps | **default** | `frontend/scripts/audit-fixtures/{merchant-orders,merchant-dashboard,storefront-about,merchant-settings}.json` | fixtures parse; every audited route renders with no unmatched `/api/**` |
| W7-G3 | Single chained frontend gate | **default** | — | `pnpm --dir frontend typecheck && lint && tokens:check && test && build && node frontend/scripts/check-bundle-budget.mjs` |
| W7-G4 | `ui:audit` 4 modes × 4 routes | **default** | — | `/merchant` (+ modal open) · `/merchant/orders` (+ expanded card with a 200,700,000 total) · `/merchant/settings` (closed + contact accordion open with multi values) · `/s/noor-gallery/about` (2 accounts + multi channels) — 16/16 mode runs pass |
| W7-G5 | Full-stack e2e | **default** | — | docker compose on `:8090`, `E2E_BASE_URL=http://localhost:8090`, `APP_ENFORCE_TMA_ONLY=false`; teardown with `docker compose down -v` |

**Ceilings:** entry JS ≤ **128,000 B** · total JS ≤ **307,200 B** (300 kB) · CSS ≤ **8,704 B**.
The total-JS ceiling moved from `291,840 B` (285 kB) to `307,200 B` (300 kB) in W7-G0 by explicit owner
decision (`ADR-0006`); the constant, its pinned test (`frontend/src/test/bundle-budget.test.ts`),
DESIGN_SPEC §7 and AGENTS.md moved in the same reviewed change. **Entry and CSS did not move** and remain
per-artifact hard gates. Branch-point headroom: 14,141 / 2,498 / **183**; the final W7 tree measures
112,903 / 291,072 / 8,530 → 15,097 / **16,128** / 174.

**CSS allowance:** verified absent from `dist/assets/index-DWz6aUgf.css` — `size-20`, `size-24`, `size-7`,
`text-end`, `break-all`, `max-h-96`, `w-11`, `min-h-16`, `basis-1/2`, `overflow-visible`, `items-baseline`,
`align-baseline`, `self-end`, `justify-self-end`, `content-start`, `tracking-tight`, `leading-6`,
`border-s-2`, `border-e-2`, `rounded-lg`, `rounded-md`, `rounded-sm`, `shadow-sm`, `me-2`, `me-auto`, `ps-2`,
`space-x-2`, `flex-nowrap`, `text-[13px]`, `text-[14px]`, `text-[15px]`, `bg-muted/50`, `capitalize`,
`select-all`, `align-middle`, `break-inside-avoid`, `font-black`, `text-2xl`. Using any of them adds CSS; the
emitted equivalents (`size-16`, `size-11`, `rounded-control`, `break-words`, `max-h-64`, `gap-*`, `ms-*`,
`pe-*`, `text-caption`, `text-label`, `bg-muted`, `tabular-nums`, `whitespace-nowrap`, `truncate`) are free.

**Gate:**
```
bash scripts/verify-local.sh all
```

### P5 — Security/quality review (`qasec`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-Q1 | Review the full diff against F-1…F-9 and the wave contract: tenant isolation on the anonymous route, no internal key/column leak, validator-vs-projection split (reject on write / truncate on read), no `customFields` leakage, no physical-directional class, no hardcoded colour, RTL/LTR parity, 44 px targets, locale key parity at equal counts | **qasec** | whole diff | APPROVE with 0 blocking; every finding either fixed or explicitly accepted with a reason |

### P6 — PR delivery (`devops`)

| Id | Task | Owner | Target files | Gate |
|---|---|---|---|---|
| W7-D1 | Push `feat/wave7-merchant-panel-support`, open the PR against `main` with the budget table (before/after per item), the F-1…F-9 mapping, the audit matrix, and the e2e evidence | **devops** | — | PR open, CI green, **merge style = merge commit**, **no merge, no deploy** without explicit owner approval |

## Wave 7 status ledger (append one row per phase, do not rewrite)

| Phase | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| P1 design | `architect` | frozen contract delivered (F-1…F-9), targets verified, no code | 289,342 / 113,859 / 8,521 (baseline) | 2026-12-05 | 8/8 named files verified; 7 request-doc defects reported |
| P1.5 ceiling | `default` | W7-G0: `TOTAL_JS_MAX` 291,840 → 307,200 B (owner-approved), constant + pinned test + §7 + AGENTS.md + `ADR-0006` in one change; `ENTRY_MAX`/`CSS_MAX` untouched | 291,072 / 112,903 / 8,530 (after) | 2026-12-05 | `bundle:check` PASS with 16,128 / 15,097 / 174 B headroom |
| P2–P4 impl | `backend`, `frontend` | all 11 items implemented; backend Unit 328 / Integration 125 on real PostgreSQL, frontend 69 files / 873 tests | — | 2026-12-05 | Design deviations reconciled in F-10 (5) and §W7-2 (1) |
| P5 review r1 | `qasec` | REJECT — 0 BLOCKING / 4 MEDIUM / 5 LOW / 8 INFO (full diff, 30 tracked + 10 untracked files) | 291,072 / 112,903 / 8,530 (measured) | 2026-12-05 | MEDIUMs were record/contract items, no security defect |
| P5 review r2 | `qasec` | **APPROVE — 0 BLOCKING / 0 MEDIUM / 5 LOW / 9 INFO**; every r1 finding re-verified CLOSED | 291,165 / 112,925 / 8,521 (shipped) | 2026-12-05 | LOW/INFO fixes applied to records only after the verdict; code untouched |
| P6 delivery | `devops` | branch pushed, **PR #33** to `main` opened; no merge, no deploy | — | 2026-12-05 | CI **7/7 green** on `a7668d1` |

## Wave 7 carried-forward constraints

| Id | Constraint | Owner |
|---|---|---|
| W7-C1 | No new npm dependency, no new Radix primitive, no new icon import that is not already imported in `src/`, no new `design-tokens-allow` | `frontend`, verified by `qasec` |
| W7-C2 | No migration, no new table/entity, no new endpoint, no `router.tsx` / `MerchantLayout.tsx` diff. Two owner-approved exceptions to the old "no script diff" rule: (a) `check-bundle-budget.mjs` `TOTAL_JS_MAX` 291,840 → 307,200 B only, with its pinned test + §7 + ADR-0006 (W7-G0); (b) `ui-visual-audit.mjs` fixture-mode/interaction support for the 4×4 audit matrix (W7-G4). No other line of either script may change | `backend`, `devops` review |
| W7-C3 | `contracts/openapi.json` and `frontend/src/types/api.d.ts` are generated only — never hand-edited | `backend`, `default` |
| W7-C4 | Locale files are edited by P2 (`orders.*`, `merchant.dashboard.*`) then P3 (`merchant.settings.*`, `storefront.*`); the second writer re-reads the file; key sets stay identical | `frontend` |
| W7-C5 | Frontend test files are owned by the wave that changes their route (`merchant-orders*.test.tsx` + `merchant-dashboard.test.tsx` → P2; `storefront-about.test.tsx` + `merchant-settings-*.test.tsx` → P3). The request doc's ownership map omitted them; it and this row are now aligned | `frontend`, `qasec` |
| W7-C6 | `features/merchant/ReceiptReviewPanel.tsx` is the canonical shared receipt panel (not `shared/ui`). `shared/ui` stays domain-free; a second copy of the bank-banner JSX anywhere is a review blocker | `frontend`, `qasec` |

---

# v0.3.0-a1 — Structured catalog (nested categories, spec sheet, primary image, low-stock threshold) — appended 2026-12-07

- **Design input:** `docs/requests/v0.3.0-a1-structured-catalog.md` (scope-locked contract, items 1–4),
  `docs/decisions/ADR-0007-v0.3.x-bundle-budget-and-lazy-loading.md` (caps, reserve, stop line).
- **Branch:** `feat/v0.3.0-a1-structured-catalog`, cut from `main` at `092374e` (PR #39 merge). No merge,
  no deploy, no commit to `main`.
- **Rule:** phases run strictly in the order below; no phase starts before the previous phase's gate is
  green with real output. Any revision of a ceiling, of the error-code table or of a DTO field name needs
  a new Gate 1 decision — not an inline edit during implementation.

## v0.3.0-a1 phase index

| # | Phase | Owner | Depends on | Primary output | Gate |
|---|---|---|---|---|---|
| P0 | Baseline + ceiling decision | `default` | — | `STATUS.md` Gate 0 entry (PR #39, measured 118,052 / 304,569 / 8,856), ADR-0007 + instrument alignment | `bundle:check` records the branch-point numbers; `AGENTS.md` untouched |
| P1 | Design (this contract) | **`architect`** | P0 | `docs/requests/v0.3.0-a1-structured-catalog.md`, `docs/decisions/ADR-0007-…md`, this table, three instruments | Every item traced to files + a test; error table single-coded; per-surface caps sum inside the headroom |
| P1.5 | Instrument change merged into the branch | `default` | P1 | `check-bundle-budget.mjs` (`TOTAL_JS_MAX` 320,000, `CSS_MAX` 9,728), `bundle-budget.test.ts`, `DESIGN_SPEC.md` §7 | `pnpm --dir frontend test` green on the pinned constants; script + §7 agree; `ENTRY_MAX` untouched |
| P2 | Backend: one migration + the three services | `backend` | P1.5 | `AddCatalogStructure` migration (+ Designer + snapshot), `Category`/`Product`/`Tenant` columns, `CategoryService` hierarchy rules, `ProductService` sku/cost/specs + image fallback, `ProductImageEndpoints` PATCH alias, `CurrencyChangeService` cost conversion, two 409 codes in the middleware | `dotnet format --verify-no-changes` + `dotnet build` green; unit + integration suites green on real PostgreSQL 16; migration up/down and apply-twice verified |
| P3 | Contract regeneration (generated only) | `backend`, verified by `default` | P2 | `contracts/openapi.json`, `frontend/src/types/api.d.ts` | `--generate-openapi` + `pnpm --dir frontend gen:api`; `git diff --exit-code` on both after a second run |
| P4 | Frontend: tree, spec editor, threshold badge, thresholds in settings | `frontend` | P3 | `MerchantProductsPage`, `MerchantSettingsPage`, `StorefrontCatalogPage`, `StorefrontProductDetailPage`, `ProductCardV2`, both locales, `client.ts` code map | Single chained gate green (`typecheck && lint && tokens:check && test && build && bundle:check`); per-surface bundle table reported against ADR-0007 §2.1 |
| P5 | Verification & security review | `qasec` | P4 | Findings (Blocking / Non-blocking) on the whole diff | Cross-tenant 404s, storefront `costPrice`/`sku` leak, delete-guard precedence, generated-only contracts, RTL/LTR + 44 px + semantic tokens, zero feature loss |
| P6 | PR delivery (no merge, no deploy) | `devops` | P5 | PR to `main` with the per-surface budget table and the critical-path evidence | CI green; merge style = merge commit; merge + deploy are owner-only |

**Ceilings for this wave (`ADR-0007`):** entry JS ≤ **128,000 B** (unchanged) · total JS ≤ **320,000 B**
(312.5 kB, raised from 307,200 B) · CSS ≤ **9,728 B** (9.5 kB, raised from 8,960 B). Branch-point
headroom: 9,948 / 2,631 / 104 B → after the raise 9,948 / **15,431** / **872** B. Per-surface caps:
4,000 + 5,500 + 0 (item 3 is already shipped) + 1,500 = 11,000 B of total JS, with 4,431 B unallocated.
**Stop line:** if the final tree exceeds any ceiling, stop and report — never raise a ceiling inside the
wave.

## v0.3.0-a1 status ledger (append one row per phase, do not rewrite)

| Phase | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| P1 design | `architect` | frozen contract delivered (items 1–4 + out-of-scope list), ADR-0007 + 3 instruments aligned, no code touched | 304,569 / 118,052 / 8,856 (baseline, verified) | 2026-12-07 | 5 brief corrections recorded (storefront detail has no `primaryImageUrl`, `sku` merchant-only, low-stock copy reuse, subtree-depth overflow, merchant filter stays exact-match) |

---

# TASKS — v0.3.0-b bundle 1 (reminders, reorder, customer stats, bulk discount, QR/channel post)

- **Design input:** `docs/requests/v0.3.0-b-bundle1.md`, `docs/decisions/ADR-0008-v030b-bundle1.md`
- **Branch:** `feat/v0.3.0-b-wave` (from `main` @ `7d42bd1`, PR #41 merged)
- **Pipeline:** Autonomous Large-Wave v2 — Phase 0 contract freeze, Phase 1 non-overlapping lanes, Phase 2 single authoritative gate + QA/E2E, Phase 3 auto-fix and approved delivery.

| # | Phase | Owner | Primary output | Gate |
|---|---|---|---|---|
| 0 | Contract freeze + shared core | `default` (orchestrator) | request doc, ADR-0008, branch, `ValidatedCartLineDto` extension, pre-seeded i18n keys, `PROBLEM_CODE_KEYS`, regenerated `contracts/openapi.json` + `api.d.ts` | generated contract contains `nameEn`/`primaryImageUrl`; branch clean off `main` |
| 1a | Backend lane B1 (W1 + W3) | `backend` | reminder column + processor + outbox type; customer stats DTO/query; hand-written migration; unit + integration tests | `verify-local.sh backend` green on real PostgreSQL 16 with DB-backed cases executed |
| 1b | Backend lane B2 (W4 + W5) | `backend` | bulk discount endpoint/report; `DiscountBasePrice` column; QR SVG endpoints; prepared photo channel post; tests | contract regenerated; cross-tenant 404s covered |
| 1c | Frontend lane F1 (W2) | `frontend` | reorder on orders list + detail, validated-price cart rebuild, inline result copy | targeted vitest + typecheck green |
| 1d | Frontend lane F2 (W3/W4/W5 UI) | `frontend` | customer stats block, «تخفیف گروهی» page, QR modal + prepared/ copy channel post | targeted vitest + typecheck green |
| 2 | Authoritative gate + QA | `default` + `qasec` | full `verify-local.sh frontend`, backend gate on PostgreSQL, 4-mode audit on changed routes, full-stack e2e, diff review | every command observed green; zero BLOCKING/MEDIUM findings |
| 3 | Delivery (no merge, no deploy) | `devops` | STATUS entry, commit, push, PR to `main` | PR open, CI jobs green, production untouched |

---

# v0.3.0-b3 — coolicons icon subsystem + eight UI/UX fixes — appended 2026-12-08

- **Design input:** `docs/requests/v0.3.0-b3-ux-and-icons.md` (owner brief, scope-locked §1 + F1–F8),
  `docs/decisions/ADR-0010-icon-subsystem-and-b3-budget.md`, `docs/ui-reference/icon-migration.md`.
- **Branch:** `feat/v0.3.0-b3-ux-and-icons`, cut from `main` @ `49696f8` (PR #43 merge). No merge, no
  deploy, no commit to `main`.
- **Frontend-only wave:** no backend, no contract regeneration, no migration.

## v0.3.0-b3 phase index

| # | Phase | Owner | Primary output | Gate |
|---|---|---|---|---|
| B3-0 | Intake + scope freeze | `default` | request doc, branch off `main`, mapping pre-verified against the coolicons v5.5.0 manifest | branch clean; every mapped name exists; 66 lucide identifiers enumerated |
| B3-1 | Icon subsystem (phase 3a) | `frontend` | `src/shared/ui/icons/*` (65 vendored line/regular glyphs + factory + barrel + README), all 38 import statements migrated, `lucide-react` removed, `icon-migration.md`, DESIGN_SPEC inventory note | typecheck/lint/tokens/test/build/bundle green; entry and total JS not above their ceilings; zero `lucide` references |
| B3-2 | Eight fixes (phase 3b) | `frontend` | F1 back button, F2 truthful QR download outcome, F3 single-source post preview, F4 manage-images row action, F5 settings dead space, F6 locked inherited spec rows + seller extras, F7 choice UX + Persian guidance, F8 comma grouping + `MoneyInput` | same chained gate green; per-item tests; no budget raise without ADR; category-editor DnD untouched |
| B3-3 | Verification & security review | `qasec` | findings on the whole diff, spec compliance F1–F8, icon rules §1, full-stack E2E | every gate command observed green; zero BLOCKING/MEDIUM; E2E passes or is reported unverified with its exact blocker |
| B3-4 | Delivery (no merge, no deploy) | `devops` | `STATUS.md` entry, scoped commit, push, PR to `main` | PR open, CI green, `main`/production untouched |

## v0.3.0-b3 status ledger (append one row per phase, do not rewrite)

| Phase | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| B3-1 icons | `frontend` | typecheck, lint, tokens, 95 files / 1,441 tests, build + budget: PASS; zero lucide refs | 325,894 / 125,367 / 9,052 (ceiling 329,000 / 128,000 / 9,728) | 2026-12-08 | 65 glyphs, no mapping deviations; manual chunk entry re-pointed at the local barrel; two Lucide-class test assertions replaced with path-based checks |

---

# v0.3.0-c — order completion, bulk print and advanced coupons — appended 2026-12-10

- **Design input:** `docs/requests/v030c-orders-bulk-print-and-coupons.md` (§6 Gate 1 corrections are
  binding), `docs/decisions/ADR-0014-v030c-bundle-budget.md`.
- **Branch:** `feat/v0.3.0-c-orders-bulk-print-and-coupons`, cut from `main` @ `7e6cf58` (PR #49
  merge). No merge, no deploy, no commit to `main`.
- **Shape:** one backend pair and one frontend pair of non-overlapping lanes, gated once by `default`
  + `qasec`.

## v0.3.0-c lane index

| # | Phase | Owner | Primary output | Gate |
|---|---|---|---|---|
| C-B1 | Backend lane — orders (filters, bulk status, print data) | `backend` | Finish and harden the seeded surface: move both date bounds from `CreatedAt` to `PlacedAt` (§6 C-1), delete the duplicate `invalid_date_range` throw so the boundary 400 is the only status (§6 C-2), rename `createdAtUtc` → `placedAtUtc` (§6 C-6), then the tests — filter matrix, mixed bulk outcome, print-data 404 on one unknown id, cross-tenant 404s. Already seeded: `OrderDtos` additions, `ApplyAdvancedFiltersAsync`, `GetMerchantOrderFilterOptionsAsync`, `OrderBulkStatusService`, `OrderPrintDataService`, the three routes and both validators. | `verify-local.sh backend` green on real PostgreSQL 16; every new filter, a mixed bulk outcome (applied / rejected / not_found) and cross-tenant 404s covered; `contracts/openapi.json` regeneration idempotent |
| C-B2 | Backend lane — coupons + print media | `backend` | `Coupon.ApplicableTagId` / `AllowOnDiscountedProducts` with FK `ON DELETE SET NULL`; `CouponConfiguration` index; hand-written migration + snapshot; `CouponService`/validators/DTOs; tag gate in `CouponPreviewService` (§6 C-7); discounted-cart gate on `(DiscountBasePrice ?? CompareAtPrice)` (§6 C-8/C-9); §2.7 media follow-up — wire the four non-share consumers to `IPublicMediaUrlBuilder` and add `ArgumentException` to its probe catch filter (the print-logo path is already wired, §6 C-5); tests | migration up/down applied twice on PG16; `23505` → `coupon_code_taken` still proven; `ON DELETE SET NULL` proven; both new coupon rejections covered; `ValidatedCartLineDto` unchanged |
| C-F1 | Frontend lane — orders + print | `frontend` | `orders-api` query params and `useOrders` filter state; `OrderFilterSheet`; `OrderBulkBar` + `OrderBulkStatusDialog`; `OrderPrintDialog` + `src/features/orders/print/*` (document builder, invoice/label layout, preview, blob download, `print.css`); lazy wiring in `src/app/router.tsx`; targeted tests | typecheck/lint/test green on the surface; every new surface lazy; per-surface Δ inside the ADR-0014 caps (3,600 / 2,600 / 4,200 B) |
| C-F2 | Frontend lane — coupons | `frontend` | `coupons-api` params; `CouponFormSheet` tag select, "allow on discounted products" switch, eligibility badges; `MerchantCouponsTab` column; storefront cart copy for the two new codes | same chained gate; badges and both error copies rendered through `t()`; Δ inside the 1,300 B coupon cap |
| C-G | Authoritative gate + audit + E2E | `default` + `qasec` | single chained frontend gate; backend gate on PostgreSQL 16; 4-mode audit of the five surfaces; full-stack E2E on `:8090`; the ADR-0014 stop-line measurement; diff review | every command observed green with numbers pasted; 0 BLOCKING / 0 MEDIUM; mid-wave check run at the 9,060 B threshold; no ceiling raised inside the wave |

- **Ownership boundaries:** `architect` writes `docs/` only. Request §6 C-2 is a **deletion**, not a new
  arm: C-B1 removes the duplicate `invalid_date_range` throw and C-B2 throws `NotFoundException` for
  `coupon_tag_not_found`, so `Api/Infrastructure/ExceptionHandlingMiddleware.cs` — owned by no lane — is
  not edited at all. The three ceiling instruments
  (`frontend/scripts/check-bundle-budget.mjs`, `frontend/src/test/bundle-budget.test.ts`,
  `docs/ui-reference/DESIGN_SPEC.md` §7) belong to the orchestrator and must land in one reviewed
  change **before** C-F1 starts.

- **Copy ownership (amendment to C-G):** the waves copy lives in `frontend/src/locales/v030c.*.json` and is
  merged by `shared/lib/i18n-v030c.ts`; the entry cap could not absorb 80 leaves in the eager bundle
  (131,240 B measured). Any module that resolves one of those keys must import the merge module for its
  side effect, or it will render raw key paths. The orchestrator owns the two locale files and their
  parity tests; lanes must not add keys there.

---

## Wave v0.3.5-a — public web catalog + v0.3.0-c live-test fixes

- Design: `docs/decisions/ADR-0015-public-web-catalog-and-print-downloads.md`, `docs/requests/v0.3.5-a-plan.md`
- Intake (verbatim): `docs/requests/v0.3.5-a-public-catalog-and-c-fixes.md`
- Branch: `feat/v0.3.5-a-public-catalog-and-c-fixes` off `06eb2a7`. No merge, no tag, no deploy. `AGENTS.md` untouched.
- Ceilings: entry **130,000 B** and CSS **10,496 B** unchanged; **total JS raised 372,000 → 378,000 B** by `docs/decisions/ADR-0016-total-js-budget-v035a.md` (the wave's tree measured 375,734 B; final tree 375,867 B → 2,133 B headroom). Branch-point headroom was 356 / 8,186 / 704 B; final headroom is **161 / 2,133 / 648 B**. The 268 B entry overshoot was copy and was fixed, not budgeted.

| ID | Owner | Target files | Verifiable acceptance criterion |
|---|---|---|---|
| G0 | `default` | `frontend/src/locales/v035a.{fa,en}.json` *(new)*, `frontend/src/shared/lib/i18n-v035a.ts` *(new)*, `frontend/src/locales/{fa,en}.json` (7 `errors.*` leaves only) | `pnpm --dir frontend test -- --reporter=dot` green including `i18n-parity.test.ts` and `base-copy-resolution.test.ts` **before** any lane starts; no lane edits those five files afterwards |
| B0 | `backend` | `Application/Merchant/MerchantPanelDtos.cs`, `Application/Storefront/StorefrontDtos.cs`, `Application/Merchant/MerchantShopShareDtos.cs`, `Application/Orders/PrintDocumentDtos.cs` *(new)*, `Api/Endpoints/MerchantOrderEndpoints.cs`, `Api/Endpoints/PublicEndpoints.cs`, `contracts/openapi.json`, `frontend/src/types/api.d.ts` | Two consecutive OpenAPI generations produce identical `sha256sum`; `pnpm --dir frontend gen:api` then `typecheck` green; emitted schema matches plan §2 (fields, paths, 201/422 codes) |
| B1 | `backend` | `Domain/Entities/Tenant.cs`, `Infrastructure/Persistence/Migrations/20261211_AddAllowPublicWebCatalog.cs` *(new)*, `Migrations/CrmDbContextModelSnapshot.cs` | On real PG16 the migration applies twice with the second run a no-op, `Down` reverts cleanly, and every pre-existing row reads `allowPublicWebCatalog = false` |
| B2 | `backend` | `Api/Program.cs` (`AddMemoryCache`, 64 MiB `SizeLimit`), `Infrastructure/DependencyInjection.cs`, `Infrastructure/Storage/PrintDocumentStore.cs` *(new)*, `Application/Orders/IPrintDocumentStore.cs` *(new)* | 5 live docs per tenant and a 6th evicts the oldest; a > 1,048,576 B document is refused; global expiry is absolute 5 min; every cache entry sets `SetSize` |
| B3 | `backend` | `Api/Endpoints/MerchantOrderEndpoints.cs`, `Application/Orders/OrderValidators.cs`, `Application/Orders/PrintDocumentDtos.cs`, `Application/Orders/OrderPrintDocumentRenderer.cs` *(new)* | `POST /api/v1/merchant/orders/print-document` takes `{orderIds, docType, paperSize, lang}`, renders server-side from tenant-scoped print data, and returns 201 with absolute HTTPS `downloadUrl` + `fileName` + `expiresAt`; each `print_document_*` code is reachable at 422, foreign id is 404 `order_not_found`, nothing answers 400, and the golden-file renderer test is green |
| B4 | `backend` | `Api/Endpoints/PublicEndpoints.cs` | Unauthenticated `GET /api/v1/public/print-downloads/{token}` returns 200 with `Content-Disposition: attachment`, `text/html; charset=utf-8`, CSP `sandbox`, `Cache-Control: no-store`, `nosniff`; malformed/expired token → 404 `print_download_not_found` with no cache probe |
| B5 | `backend` | `Api/Infrastructure/TmaOnlyEnforcementMiddleware.cs`, `Api/Infrastructure/PublicCatalogGate.cs` *(new)* | The four storefront GETs are allowed iff the shop is active **and** opted in, every other storefront/merchant method is 401, and a resolver failure denies (fail-closed); the exempt-prefix list is unchanged |
| B6 | `backend` | `Application/Merchant/MerchantShopShareService.cs`, `Application/Storefront/SharePageService.cs` | Crawler HTML for `/share/s/{slug}` is byte-identical to `06eb2a7` (golden compare); browser HTML gains the web-catalog link only when the flag is on; `webCatalogUrl` is `null` when off |
| B7 | `backend` | `tests/TelegramCrm.IntegrationTests/Api/V021TmaOnlyTests.cs`, `V035aPrintDocumentTests.cs` *(new)*, `V035aPublicCatalogTests.cs` *(new)* | `bash scripts/verify-local.sh backend` green on PG16 with `env -u APP_ENFORCE_TMA_ONLY`, 0 failed / 0 skipped; `dotnet format --verify-no-changes` 0; build 0 warnings |
| F1-1 | `frontend` | `frontend/src/shared/data/iran-locations.ts` *(new)* | 31 provinces and 484 counties with `COUNTIES` indexing `PROVINCES`; raw ≤ 11 KB; the module is reachable only through a dynamic `import()` (`grep -rn "iran-locations" frontend/src` shows no static import from `main.tsx`, the router, or any layout) |
| F1-2 | `frontend` | `frontend/src/shared/lib/fa-normalize.ts` *(new)* | Unit test proves `ی/ي`, `ک/ك`, ZWNJ and repeated spaces normalise in both directions, and that search for `كرج` matches `کرج` |
| F1-3 | `frontend` | `frontend/src/shared/ui/searchable-combobox.tsx` *(new)* | Rows ≥ 44 px; `role="listbox"` + `aria-activedescendant` + `aria-expanded`; in-field "show all" chevron and a clear button when a value is set; opening does **not** raise the mobile keyboard unless the input is focused; RTL/LTR mirrored; same props used by both consumer features |
| F1-4 | `frontend` | `frontend/src/features/storefront/CustomerAddressModal.tsx` | Picking a province limits city to that province's counties; changing/clearing the province clears an incompatible city; a legacy out-of-dataset value stays visible and selected |
| F1-5 | `frontend` | `frontend/src/features/merchant/OrderFilterSheet.tsx` | Same province/city rules; a selected category limits the product field to the whole descendant subtree; an out-of-subtree product is cleared; with no category every shop product is searchable |
| F1-6 | `frontend` | `frontend/src/features/merchant/print/print-client.ts`, `frontend/src/features/merchant/OrderPrintDialog.tsx` | Download sends exactly one `POST {orderIds, docType, paperSize, lang}`, then `downloadFileViaBridge` (Bot API ≥ 8.0) → `openTelegramLink(downloadUrl)` inside Telegram → anchor/`window.open` in a browser; real outcome surfaced (started / cancelled); preview and `window.print()` unchanged; no `blob:` download on the primary path |
| F2-1 | `frontend` | `frontend/src/features/merchant/MerchantSettingsPage.tsx` | Toggling sends `PATCH /api/v1/merchant/shop {allowPublicWebCatalog}` and invalidates the storefront shop query on success; the explanation states the ≤ 60 s propagation |
| F2-2 | `frontend` | `frontend/src/features/merchant/ShopShareDialog.tsx` | The web link row + copy button appear only when `webCatalogUrl` is non-null; a failed prepared-share still degrades to `fallbackShareUrl`; flag-off rendering matches today |
| F2-3 | `frontend` | `frontend/src/app/TmaOnlyGate.tsx` | `/merchant/**` outside Telegram still renders `OpenInTelegramPage`; `/s/**` mounts; with the flag off the storefront still ends on `OpenInTelegramPage` after the shop lookup |
| F2-4 | `frontend` | `StorefrontLayout.tsx`, `StorefrontCatalogPage.tsx`, `StorefrontProductDetailPage.tsx`, `ProductCardV2.tsx`, `OpenInTelegramPage.tsx` | ADR-0015 §4 matrix reproduced: catalog/search/filters/PDP/about render in browser mode; CTA is the DTO-fed `startapp=shop_{slug}_p_{id}` link (no `t.me/` literal, `grep` 0 hits); web-mode nav is shop/about/open-in-Telegram and never fires an authed query; `ThemeProvider` still writes nothing to `localStorage` on automatic mount |
| F2-5 | `frontend` | `frontend/src/test/{tma-gate,open-in-telegram,storefront-layout,storefront-catalog,storefront-product-detail,merchant-settings-storefront-invalidation}.test.tsx` | `typecheck + lint + test` green on the F2 surface with the updated expectations |
| Q | `qasec` | `/tmp/review.diff` vs `origin/main` | **APPROVE — 0 BLOCKING, 0 MEDIUM**: bearer/tenant isolation on both new endpoints, capability URL unguessable + hardened headers, gate table reproduced, budget instruments untouched, no `requestFullscreen`, zero feature loss |
| V | `default` | `docs/ui-reference/DESIGN_SPEC.md` (read-only), audit + E2E artefacts | Chained frontend gate green in one run (`typecheck && lint && tokens:check && test && build && bundle:check`); four-state visual audit on the affected routes; `fullscreen-safe-area-probe.mjs` 7/7; `frontend/e2e/v035a.mjs` passes all four intake scenarios on `:8090`, then `docker compose down -v` |
| D | `devops` | branch, PR body | One clean commit, push, PR to `main` (no merge/tag/deploy), 7/7 GitHub Actions jobs green, `git status --short` clean |

- **Ownership boundaries:** `architect` writes `docs/` only. LANE-B owns every `backend/**` file plus both generated contract artefacts; LANE-F1 and LANE-F2 share **zero** files (ownership table in plan §4). `frontend/src/shared/lib/telegram.ts` is touched by nobody — `downloadFileViaBridge` already exists at line 580. The three ceiling instruments (`check-bundle-budget.mjs`, `src/test/bundle-budget.test.ts`, `DESIGN_SPEC` §7) are not edited this wave because no ceiling changes.

- **Append-only status ledger:**

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| v0.3.5-a | `architect` (design) | plan + ADR-0015 written, no code | baseline 363,814 / 129,644 / 9,792 | 2026-12-11 | Capability-URL print downloads (client-rendered, CSP `sandbox`), opt-in public web catalog, 3,354 B lazy DST chunk; every cited path verified in-repo |

## Wave v0.4.0 — orders ops completion + two-way channel sync

- Contract: `docs/architecture/v0.4.0-contract.md`; decisions: `docs/decisions/ADR-0017-orders-ops-and-channel-sync.md`; intake: `docs/requests/v0.4.0-orders-channel-sync.md`
- Branch: `feat/v0.4.0-orders-channel-sync` off `4a57c4d`. Single PR, no merge/tag/deploy. `AGENTS.md` untouched.
- All six flags default **off**, tenant-scoped, backend-enforced; master kill switch `Features:Enabled`.

| ID | Owner | Target files | Verifiable acceptance criterion |
|---|---|---|---|
| B1 | `backend` | `Domain/Entities/{Tenant,IdempotencyRecord}.cs`, `Application/Features/*` *(new)*, `Application/Idempotency/*` *(new)*, `Application/Orders/{OrderBulkStatusService,OrderService,OrderDtos,TrackingImport/*}`, `Api/Endpoints/MerchantOrderEndpoints.cs`, `Migration AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes` | Flags default off + dependency matrix + kill switch; atomic bulk status rollback with pre/post counts; persistent idempotency replay (`Idempotent-Replay`) and 409 on hash mismatch; preview zero-write; CSV+XLSX import; two real tenants isolated; migration clean/upgrade/double-apply/Down |
| B2 | `backend` | `Domain/Entities/{ChannelLink,IngestionSession,ProductDraft}.cs`, `Application/Channel/Ingestion/*` *(new)*, `Application/Telegram/{ITelegramMediaFetcher,ChannelCaptionParser}.cs` *(new)*, `Infrastructure/Telegram/HttpTelegramMediaFetcher.cs` *(new)*, `Api/Endpoints/MerchantChannelEndpoints.cs` *(new)*, webhook DTO/handler, `Migration AddV040ChannelIngestion` | Album → one ordered draft + one debounce row; webhook replay no-op; forward-to-bot path; duplicate detection; TTL sweep; merge/complete/discard; end-session → exactly one `bot.reply`; flag off → 403; two-tenant isolation |
| B3 | `backend` | `Domain/Entities/ChannelPost.cs`, `Product.ChannelRevision`, `OutboxMessage.NextAttemptAt`, `Infrastructure/Telegram/OutboxProcessor.cs`, `Application/Channel/Publishing/*` *(new)*, `Migration AddV040ChannelPublishing` | One post per product/chat; stale revision skipped; price change → one update, never a duplicate post; album message-id order; backoff + give-up; admin check at link and publish |
| V0 | `default` | `contracts/openapi.json`, `frontend/src/types/api.d.ts` | Two consecutive generations byte-identical (SHA-256 proof); `pnpm gen:api` + `typecheck` green |
| F1 | `frontend` | `MerchantOrdersPage.tsx`, `OrderFilterSheet.tsx`, new `QuickOrderTable.tsx` + `TrackingImportDialog.tsx` + bulk-dialog upgrade, `shared/lib/i18n-v040.ts` + `locales/v040.{fa,en}.json` *(new)* | Filters (statuses/paymentMethods/hasTracking/carrier), quick-table inline edit with RowVersion, bulk mode+preview+idempotency key, import preview/apply; flags hide surfaces; FA/EN parity; bundle ceilings respected |
| F2 | `frontend` | new `MerchantChannelDraftsPage.tsx` + `ChannelDraftSheet.tsx` + `ChannelMergeDialog.tsx` + route entry, `MerchantSettingsPage.tsx` connect block, `MerchantProductsPage.tsx` publish badge, shared `i18n-v040` | Draft inbox list/detail/edit/merge/complete/discard, end-session, connect/unlink, publish + sync status; every action's error code rendered safely in both languages |
| V1 | `default` | run outputs | Backend gates in order, frontend chain in one run, full-stack E2E (new scenarios) on isolated stack, four-state visual audit |
| Q1 | `qasec` | `/tmp/review.diff` vs `origin/main` | APPROVE with 0 Critical/High, verdict bound to the reviewed SHA; ≤5 official rounds |
| D1 | `devops` | branch, PR body, CI | One PR to `main` (no merge/tag/deploy), 7/7 jobs green on the PR head SHA, wave-owned cleanup only |

- **Ownership boundaries:** `architect` writes `docs/` only; `backend` never touches `frontend/`, `contracts/`, `.github/`; `frontend` never touches `backend/`, `contracts/`, `.github/`; `qasec` is read-only; only `devops` pushes and opens the PR.
- **Append-only status ledger entry:** populated at D1 with the measured bundle numbers, migration list, qasec round and CI SHA.

## Wave v0.5.0 — polish & fix wave

- Plan: `docs/requests/v0.5.0-plan.md`; intake: `docs/requests/v0.5.0-polish-and-fixes.md`; baseline `d853ca7`; branch `fix/v0.5.0-polish-and-fixes`. Docs-only design entry — no code, no migration, no git operation by `architect`.
- **Ownership boundaries:** `architect` writes `docs/` only. LANE-B owns `backend/**` plus both generated contract artefacts; LANE-F owns `frontend/**`; `qasec` is read-only; only `devops` pushes and opens the PR. The three ceiling instruments and `AGENTS.md` are touched by nobody this wave (no ceiling changes).
- **Pre-condition before any gate run:** both lanes are editing the same worktree; settle the tree first (plan §9 R1/R2).

- **Append-only status ledger:**

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| v0.5.0 | `architect` (design) | plan written, no code | baseline 401,702 / 129,976 / 9,949 | 2026-12-12 | Channel identifiers canonical both ways + discriminated lookup (400/404/403/503); all-on flag default via constant + column default + `{}`-only backfill; one `+989xxxxxxxxx` phone normalisation, mandatory on all four checkout paths; no payment deadline writer (reject path included) with `ReceiptSubmittedAt` sweep guard; coupon Jalali field hand-rolled into a lazy chunk; every item carries an owner item → file → test row (§8) |

## Wave v0.6.0 — wishlist · colorblind-safe palette · digital delivery · stock alerts · campaigns

- Contract: `docs/architecture/v0.6.0-contract.md`; budget: `docs/decisions/ADR-0019-total-js-budget-v060.md`; intake: `docs/requests/v0.6.0-wishlist-a11y-automation.md`
- Branch: `feat/v0.6.0-wishlist-a11y-automation` off `origin/main` @ `2ea4c29`. Single PR to `main`, no merge / tag / deploy. `AGENTS.md` untouched (ADR-0019 §D5). No `requestFullscreen()` anywhere.
- Five features, **all default-on** (no feature flag, no `tenants.feature_flags` write). Entry ceiling 130,000 B frozen — this wave adds **0 B** to Entry. Baseline measured on this branch: **402,612 / 129,633 / 9,910** gzip (57 files).
- Three migrations, hand-written: `20261214120000_AddV060WishlistAndStockAlerts` (B1), `20261214120500_AddV060DigitalDelivery` (B2), `20261214121000_AddV060Campaigns` (B3).
- New endpoints: **B1 = 10, B2 = 10 (+1 buyer-order DTO extension, +1 public download), B3 = 8 (+1 webhook `callback_query` path)**.

| ID | Owner | Target files | Verifiable acceptance criterion |
|---|---|---|---|
| G1 | `default` | `frontend/src/locales/{fa,en}.json` (eager `errors.*` only), `frontend/src/shared/api/client.ts` (`PROBLEM_CODE_KEYS`) | The 13 new user-visible codes from contract §6 resolve through `problemMessage` in **both** locales before any lane starts; `safe-error-copy.test.tsx`, `i18n-parity.test.ts` and `base-copy-resolution.test.ts` green. No lane edits these three files afterwards (contract §10.4) |
| B1 | `backend` | `Domain/Entities/{CustomerFavoriteProduct,CustomerFavoriteShop,BackInStockSubscription}.cs` *(new)*, `Product.LowStockAlertState`, `StockMovementSource` (+2), `Application/Favorites/*` *(new)*, `Application/Stock/*` *(new)*, `Api/Endpoints/{FavoriteEndpoints.cs *(new)*,CustomerEndpoints.cs}`, `Configurations/{CustomerFavoriteProduct,CustomerFavoriteShop,BackInStockSubscription}Configuration.cs` *(new)*, `Migrations/20261214120000_AddV060WishlistAndStockAlerts.cs` *(new)*, `MerchantPanelDtos.cs`, `StorefrontDtos.cs`, `ProductService.cs`, `StorefrontService.cs`, `OrderService.cs` | 10 routes (contract §8.1) with idempotent POST/DELETE and cross-tenant **404**; `CustomerFavoriteShops` carries **no** query filter and no guard (asserted by a test that saves a shop in tenant A and reads it while scoped to tenant B); `isFavoriteShop` comes from the new `favorites/summary` route, never from a cached public DTO; `POST back-in-stock` on an in-stock product is **409 `product_in_stock`**; 0→5 fires exactly one `back_in_stock.notify` per subscriber; the low-stock machine walks 6→4→3→2→0→5→3 with exactly two alerts and resets to `None`; Up→Down→Up on real PG16 with `HasPendingModelChanges() == false` |
| W1 | `default` | `Infrastructure/DependencyInjection.cs` (one `AddV060StockServices` line), `Api/Infrastructure/ExceptionHandlingMiddleware.cs` (B1 codes) | B1's build is green with the wiring applied; no lane touched either file |
| B2 | `backend` | `Domain/Entities/{ProductDigitalConfig,ProductDigitalCode,OrderDigitalDelivery}.cs` *(new)*, `Domain/Enums/Digital*` *(new)*, `Application/Digital/*` *(new)*, `Application/Common/DigitalAssetValidator.cs` *(new)*, `Infrastructure/Storage/DigitalDownloadTokenStore.cs` *(new)*, `Api/Endpoints/{MerchantDigitalEndpoints,PublicDigitalEndpoints}.cs` *(new)*, `Configurations/*` *(new)*, `Migrations/20261214120500_AddV060DigitalDelivery.cs` *(new)*, `ITelegramBotSender.cs`, `TelegramBotSender.cs`, `OutboxProcessor.cs`, `infrastructure/docker/telegram-mock.conf` (`sendDocument`) | 10 routes (contract §8.2); two parallel claims on a 2-code pool deliver **no** code twice (union size = 4, no duplicate value); shortage is all-or-nothing → `OutOfStock` + one seller outbox row + retry after top-up → `Delivered`; `Products.Stock` and `StockMovements` counts prove **no** double decrement and that cancellation keeps `IsClaimed = true`; serialising every storefront DTO for a live pool never contains the code string, and the container log grep for two planted codes returns 0; `PaymentStatus` other than `Verified`/`NotRequired` never delivers (contract B-2); download token is 2 min, `Content-Disposition: attachment`, `no-store`, `nosniff`, `sandbox`, 404 on malformed/expired |
| B3 | `backend` | `Domain/Entities/{MerchantCampaign,MerchantCampaignRecipient}.cs` *(new)*, `Domain/Enums/Campaign*` *(new)*, `Customer` (+3 columns), `Application/Campaigns/*` *(new)*, `Infrastructure/Campaigns/{CampaignDispatchWorker,CampaignRateLimiter}.cs` *(new)*, `Api/Endpoints/{MerchantCampaignEndpoints,NotificationPreferenceEndpoints}.cs` *(new)*, `Application/Telegram/{CallbackQueryHandler,Payloads/CampaignPayloads}.cs` *(new)*, `TelegramWebhookService.cs`, `Configurations/*` *(new)*, `Migrations/20261214121000_AddV060Campaigns.cs` *(new)*, `telegram-mock.conf` (`answerCallbackQuery`, `editMessageReplyMarkup`) | 8 routes + the webhook branch (contract §8.3); a 429 pauses **globally** and releases the claimed recipient (no recipient lost); 403 / 400 chat-not-found → recipient `Blocked` + `Customer.IsBotBlocked = true` with **no retry**; 3 campaigns/24 h, 5,000 recipients, 5 test sends/hour all answer **429 `campaign_rate_limited`** with `retryAfterSeconds`; `callback_query` `co:{tenantId:N}` flips `MarketingOptOut` for that tenant only and is answered + the keyboard edited; campaign preview counts skipped opted-out/blocked; the worker holds **no** transaction across a network call and never writes an `OutboxMessage` |
| F1 | `frontend` | `frontend/index.html` (pre-paint inline palette bootstrap), `src/lib/a11y-palette.ts` *(new)*, `src/lib/telegram-theme-engine.ts`, `src/shared/lib/ThemeProvider.tsx`, `src/styles/tokens.css` (two new blocks only), `src/shared/ui/{FavoriteHeart,BackInStockButton,StatusIcon}.tsx` *(new)*, `src/features/storefront/{FavoritesPage,FavoriteShopsTab,SaveShopButton,A11yPaletteSwitch}.tsx` *(new)*, `src/features/storefront/use-favorites.ts` *(new)*, `src/locales/v060.{fa,en}.json` *(new)*, `src/shared/lib/i18n-v060.ts` *(new)*, `src/app/router.tsx`, `StorefrontLayout.tsx`, `StorefrontCatalogPage.tsx`, `ProductCardV2.tsx`, `StorefrontProductDetailPage.tsx`, `StorefrontAboutPage.tsx` + their tests | **0 B** Entry delta (`entry 129,633 B` before and after); 4-tab bar (`Shop | Saved | Cart | Orders`) with `scrollWidth <= clientWidth` at 360 px in fa **and** en; heart is optimistic with rollback, ≥44×44, `aria-pressed` + bilingual `aria-label`, haptic, and the catalog hydrates from `productIds` in one request; public web mode issues **zero** `/favorites` calls (fetch spy) and a heart tap opens the deep-link guidance sheet; `data-a11y-palette="colorblind"` is on `<html>` before first paint, survives reload, and the default path writes **nothing** to `localStorage`; WCAG AA proven for light+colorblind and dark+colorblind (text ≥4.5:1, control ≥3:1); every status badge carries a distinct lucide icon; `tokens:check` 0/0 and `tokens-v2.test.ts` still pins `:root` to the DESIGN_SPEC rows |
| W2 | `default` | `Infrastructure/DependencyInjection.cs`, `ExceptionHandlingMiddleware.cs` (B2 codes) | Additive one-liners only; B2's build green |
| W3 | `default` | `Infrastructure/DependencyInjection.cs` (`AddHostedService<CampaignDispatchWorker>` + B3 services), `ExceptionHandlingMiddleware.cs` (B3 codes) | Additive one-liners only; B3's build green |
| W4 | `default` | `contracts/openapi.json`, `frontend/src/types/api.d.ts`, then `frontend/scripts/check-bundle-budget.mjs`, `frontend/src/test/bundle-budget.test.ts`, `docs/ui-reference/DESIGN_SPEC.md` §7, `docs/decisions/ADR-0019-…md` §6 | Two consecutive `--generate-openapi` runs produce an **identical `sha256sum`** (AC-17); `pnpm gen:api && typecheck` green; ceilings set once to measured + ~2 KB in all four instruments in one commit, Entry left at 130,000 B, and the ADR §6 table filled with the real numbers (AC-18) |
| F2 | `frontend` | `src/features/merchant/digital/*` *(new)*, `src/features/storefront/DigitalDeliveryCard.tsx` *(new)*, `src/features/merchant/campaigns/*` *(new)*, `src/features/storefront/NotificationPreferencesSwitch.tsx` *(new)*, `MerchantProductsPage.tsx`, `MerchantCustomersPage.tsx` (campaign entry button only — the 5-tab nav is untouched), `MerchantOrdersPage.tsx`, `StorefrontOrderDetailPage.tsx`, `StorefrontOrdersPage.tsx`, `src/app/router.tsx` (`/merchant/campaigns`) + tests | Digital section: 3-way selector, bulk code box with live free/claimed counter, uploader showing name + size, note field, sync switch, and an amber badge when a pool has zero free codes; buyer card shows LTR/monospace codes with per-code copy and a working download; retry/resend surface real outcomes and every error code renders through `problemMessage` in both languages; composer previews the exact audience stats before the two-step confirm, history shows progress + Sent/Blocked/Failed and «توقف ارسال» for Queued/Sending; the opt-out switch round-trips `notification-preferences`; lazy chunks stay inside their ADR-0019 §D2 caps |
| V1 | `default` | run outputs | Backend: `dotnet format --verify-no-changes` 0, `dotnet build` 0 warnings, full unit + integration on real PostgreSQL 16 with `env -u APP_ENFORCE_TMA_ONLY`, 0 skipped. Frontend: the single chained gate in the intake's exact order (`typecheck && lint && tokens:check && test && build && bundle:check`), never re-running `test` after `build` |
| V2 | `default` | `frontend/e2e/v060.mjs` *(new)*, `frontend/e2e/full-stack.mjs`, audit artefacts | All five intake §6 scenarios green on the isolated stack (`:8090`, `APP_ENFORCE_TMA_ONLY=false`, mock with `sendDocument` / `answerCallbackQuery` / `editMessageReplyMarkup`), then `docker compose down -v`; visual audit FA/EN × Light/Dark **plus** explicit colorblind runs on the new pages and the 4-tab bar at 360 px; zero console 401 on the public-web path (AC-19) |
| Q1 | `qasec` | `/tmp/review.diff` vs `origin/main` | **APPROVE — 0 Critical / 0 High / 0 Medium**: no code/static/path leak in any public DTO, cross-tenant 404 on every new table, `CustomerFavoriteShops` unguarded by design and safe, capability token unguessable + hardened headers, no `IDataProtectionProvider`, campaign injection-safe with HTML escaping, budget instruments touched only by W4, no `requestFullscreen`, zero feature loss, verdict bound to the reviewed SHA |
| D1 | `devops` | branch, PR body, CI | One PR to `main` (no merge / tag / deploy), 7/7 GitHub Actions jobs green on the PR head SHA, `git status --short` clean, every temporary container / stack / test database of this wave torn down |

- **Ownership boundaries:** `architect` writes `docs/` only. `backend` never touches `frontend/`, `contracts/`, `.github/`; `frontend` never touches `backend/`, `contracts/`, `.github/`; `qasec` is read-only; only `devops` pushes and opens the PR. Orchestrator-owned shared files (contract §10.4): `Api/Program.cs`, `Infrastructure/DependencyInjection.cs`, `Api/Infrastructure/ExceptionHandlingMiddleware.cs`, `CrmDbContext.cs`, `contracts/openapi.json`, `frontend/src/types/api.d.ts`, `frontend/src/locales/{fa,en}.json`, `frontend/src/shared/api/client.ts`. **No lane adds a `DbSet`** — services use `db.Set<T>()`, so `CrmDbContext.cs` is not edited at all.
- **Ceiling instruments:** `check-bundle-budget.mjs`, `bundle-budget.test.ts` and `DESIGN_SPEC` §7 are edited **only** at W4, once, together with ADR-0019 §6. `AGENTS.md` is not edited this wave (ADR-0019 §D5).

- **Append-only status ledger:**

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| v0.6.0 | `architect` (design) | contract + ADR-0019 written, no code | baseline 402,612 / 129,633 / 9,910 | 2026-12-14 | Five default-on features, Entry frozen (+0 B), one pre-approved total-JS raise after the final measurement; 3 hand-written migrations (wishlist/stock alerts, digital delivery, campaigns); 28 new routes (B1 10 / B2 10 / B3 8); `CustomerFavoriteShops` deliberately outside `ITenantOwned` with both enforcement mechanisms verified to key on that interface; claim is raw `FOR UPDATE SKIP LOCKED` SQL + a unique delivery index; campaigns isolated in their own worker at 18 msg/s with 429 pause and 403 → `IsBotBlocked`; colorblind palette is a 348 B gzip CSS override measured here, so `CSS_MAX` likely stays; 10 intake/tree differences recorded in contract appendix B |

## v0.4.0 QA sweep (runs after v0.6.0; release naming open — see ADR-0020)

- Triage: `docs/requests/2026-12-14-v0.4.0-triage.md` (77 decisions: 3 FIXED · 15 PARTIAL · 36 OPEN · 23 UNVERIFIABLE). Decisions: `docs/decisions/ADR-0020-v040-qa-sweep.md`. Intake: `docs/requests/2026-12-14-v0.4.0-qa-sweep.md`.
- Branch: `fix/v0.4.0-qa-sweep` off `origin/main` @ `c06ce41`. No new routes, no new tables, no new workers; **no `contracts/openapi.json` / `api.d.ts` regeneration expected** (if a lane needs one, it is out of scope — escalate).
- Gate order: **G0 (theme) → B1 (caption) → B2/B3 (timestamps, money/label) → B4/B5/B6/B7 → FE-B ∥ FE-C → C1 (copy) → T1/T2/T3 → Q1 → D1**. FE lanes may not start before G0 lands (every visual check runs against 3 themes).
- Every row is `pending`. A row may be dropped only with the triage row ID it kills.

| ID | Lane | Status | Target files | Acceptance (traceable to request IDs) |
|---|---|---|---|---|
| G0 | FE-A | pending | `shared/lib/{theme-context,ThemeProvider,a11y-palette,telegram}.ts(x)`, `shared/ui/toolbar-controls.tsx`, `features/merchant/{MerchantLayout,MerchantSettingsPage}.tsx`, `features/storefront/StorefrontLayout.tsx`, `main.tsx`, `src/styles/*` | 3-way picker (light/dark/high-contrast) in the shared toolbar, colorblind toggle + appearance drawer gone, `data-a11y-palette` replaced by the theme value, auto-mount writes **nothing** to `localStorage`, chrome header colour ≠ page background in every mode, nav badges not clipped and not colliding with the active indicator at 375 px — **2.1.1, 2.1.2, 2.1.3, 2.1.4, 9.1, 9.2** |
| B1 | BE | pending | `Application/Merchant/{ChannelPublishCaption,ChannelPostCaption,ChannelPostWorker,ChannelCaptionSyncService,MerchantShareService,ProductService}.cs` | caption carries title + price + specifications + description + labelled link; 1024/4096 policy = compact caption + follow-up message (no ellipsis); `CaptionHash` covers content only (never the deep link); `Specifications` added to `ProductService.cs:306-310`; spec-only edit → `ChannelRevision++` → outbox → `PublishedRevision` advances; preview (`BuildText`) and live post (`BuildHtml`) render the same shape — **1.1, 1.3.b, 1.3.c, 1.3.d, 7.2.a** |
| B2 | BE | pending | `Application/Merchant/ChannelPostWorker.cs` + one data-only migration | both inserts stamp `CreatedAt`/`UpdatedAt`; existing rows backfilled; a published post renders a real Jalali date, not «۶۲۱» — **1.3.a** |
| B3 | BE | pending | `Application/Common/CurrencyDisplay.cs`, `Application/Merchant/MerchantShareService.cs` | caption money = Persian digits + `,` while grouping stays `N0`; link text «مشاهده و خرید محصول» / `View & buy product` on both the media and text paths; `shared/lib/format.ts` untouched — **1.2** |
| B4 | BE | pending | `Application/Inventory/StockLifecycleService.cs`, `Application/Storefront/BackInStockService.cs`, `Infrastructure/Telegram/OutboxProcessor.cs` | waiter marked notified only after delivery (or terminal failure + log); `CustomerTelegramUserId <= 0` is a failure, not a success; inactive product → `product_not_available` (not `product_in_stock`); integration test on real PG proves the outbox row after `AdjustStockAsync(0→1)` and that a failed send does not burn the waiter — **1.2.1, 1.2.2 (server half)** |
| B5 | BE | pending | `Application/Digital/*`, `Api/Infrastructure/ExceptionHandlingMiddleware.cs` | resend answers exactly `200` · `409 digital_delivery_not_retryable` · `429 digital_resend_rate_limited` · `403 forbidden` · `404 not_found` (ADR-0020 D3); no envelope fallback — **1.4** |
| B6 | BE | pending | `Application/Campaigns/CampaignMessageBuilder.cs`, `Application/Telegram/Payloads/CampaignPayloads.cs` | unit test proves `ReplyMarkupJson` carries CTA + opt-out rows; substituted values isolated (`\u2066…\u2069`), the merchant's prose is not — **1.3.1, 1.3.2** |
| B7 | BE | pending | `Infrastructure/Telegram/OutboxProcessor.cs` | status labels use ZWNJ («تأیید‌شده», «ارسال‌شده») and the payment sentence reads naturally — **5.4.2** |
| B8 | BE | pending | `Application/Merchant/CouponService.cs` (doc only) | device-local day boundary documented in the service; `Tenants.TimeZone` **not** added this wave (ADR-0020 D5) — **1.5.2** |
| FB1 | FE-B | pending | `features/storefront/StorefrontCartPage.tsx` | «پاک‌سازی سبد» opens `ConfirmDialog`; `clearCart` fires only on confirm — **3.1.1** |
| FB2 | FE-B | pending | `features/storefront/StorefrontProductDetailPage.tsx`, `shared/ui/sticky-action-bar.tsx` | one «ناموجود» instead of three, price printed once, sticky CTA = «در صف اطلاع‌رسانی / لغو», badge not clipped, gallery counter `1 از 4` + `+n` tile, web-mode back affordances reduced to one — **3.2.1, 3.2.2, 3.2.3, 3.2.4, 1.2.2 (client half)** |
| FB3 | FE-B | pending | `features/storefront/{ProductCardV2,wishlist}.ts(x)`, favourites page | saved heart is visually distinct in light mode, «+ ناموجود» loses its `+`, wishlist badge equals the favourites count without a refetch — **3.3.1, 3.3.2, 3.3.3** |
| FB4 | FE-B | pending | `features/storefront/StorefrontOrderDetailPage.tsx`, `shared/api/digital.ts` | status history collapses behind a chevron with one title; every resend failure code maps to a specific message — **3.4.2, 1.4 (client half)** |
| FB5 | FE-B | pending | `features/merchant/{CouponFormSheet,jalali-date-input}.tsx`, `features/merchant/coupons-api.ts`, new `jalali-calendar.tsx` | calendar icon inset equals the reserved padding side (unit-asserted); popover calendar in RTL × 3 themes, clearable, `YYYY/MM/DD`, within the bundle ceiling; placeholders are Persian («۲۵») — **6.1, 6.2, 6.4.a–6.4.d** |
| FC1 | FE-C | pending | `features/merchant/QuickOrderTable.tsx`, `TrackingImportDialog.tsx`, `MerchantOrdersPage.tsx` | status column keeps a readable minimum, payment cell cannot bleed under the sticky order column, tracking hidden for instant/digital and editable inline, button reads «ثبت گروهی رهگیری» with a styled file picker, control bars flattened; sticky `thead` left alone — **5.1.1–5.1.6** |
| FC2 | FE-C | pending | `features/merchant/MerchantOrdersPage.tsx` | payment confirm and status change cannot contradict each other (explicit dependency), ship/cancel sit under their fields, physical shipping fields hidden for instant delivery, bidi of the tracking placeholder fixed, money summary separated with «مبلغ نهایی» — **5.2.1–5.2.5** |
| FC3 | FE-C | pending | `features/merchant/{OrderPrintDialog}.tsx`, `features/merchant/print/print-document.ts` | nothing clipped at 375 px in either tab, no stray «۱», buyer phone on the label, no empty address box for instant orders, visible «فاکتور فروش» title, «جمع کالاها», «رایگان», Persian digits in the phone — **5.3.1–5.3.4** |
| FC4 | FE-C | pending | `features/merchant/MerchantDashboardPage.tsx`, `MerchantCustomersPage.tsx` | «فیش در انتظار بررسی» keeps the warning tone and gains «مشاهده همه»; `#VIP` renders as `#VIP` in both the filter and the customer card — **5.4.1, 4.3.1** |
| FC5 | FE-C | pending | `features/merchant/campaigns/*` | preview shows the literal `{customer_name}` + 📢 header, substituted values isolated, counter `{{used}} از {{max}}`, third chip not clipped, confirm sentence, history counter `۰ از ۲ · ۰٪` with a meaningful bar and `HH:mm` — **4.1.1–4.1.6, 4.2.1–4.2.3** |
| FC6 | FE-C | pending | `features/merchant/{ChannelConnectionPanel,ChannelPublishPanel,ProductShareDialog,ChannelDraftSheet,MerchantChannelDraftsPage}.tsx`, `features/merchant/digital/*` | one save button in the digital section, pool counters not duplicated and the empty pool hidden behind a reveal switch, per-code delete confirm, «به‌روزرسانی پست کانال» when published, «۴ پیام · نسخهٔ X» with honest copy, `undefined` never reaches the price input, TTL reads «باقی‌مانده: ۴۷ ساعت و ۵۸ دقیقه» and disappears for terminal rows, «پایان نشست» removed **only after Q4 is answered**, review-modal/media/header/form polish, wording pass — **2.2.2, 7.1.a–7.1.e, 7.2.b, 7.2.c, 8.1–8.9** |
| C1 | COPY | pending | `locales/{fa,en}.json`, `v030c.*`, `v040.*`, `v060.*` | fa + en in one commit for every key a code lane requested; parity green; «رونوشت»→«کپی», «کوپن»→«کد تخفیف», «۰ پشتیبان»→«۰ غیرفعال», «جمع جزء»→«جمع کالاها», delete-hint and sync-hint rewritten **after** B1/G0 land — **2.2.1, 3.4.1, 4.1.6, 6.4.e, 7.1.d, 7.2.c, 8.9** |
| T1 | TEST | pending | `backend/tests/**` (see triage §14) | the 10 unit/integration assertions in `2026-12-14-v0.4.0-triage.md` §14 exist and are green on real PostgreSQL 16 |
| T2 | TEST | pending | `frontend/src/**/__tests__/**` | cart-confirm, theme-provider, jalali-date-input, channel-draft-sheet, print-document assertions from triage §14 |
| T3 | TEST | pending | `ui:audit` artefacts, `check-bundle-budget.mjs` (read-only) | 375 px × {fa,en} × {light,dark,high-contrast}; Entry ≤ 128,000 B, Total JS ≤ 307,200 B, CSS ≤ 8,704 B |
| Q1 | `qasec` | pending | diff vs `origin/main` | every OPEN row either closed with its test or explicitly deferred with an ADR-0020 reference; no locale file touched by a code lane; no generated artefact edited by hand; 0 Critical / 0 High |
| D1 | `devops` | pending | branch, PR body, CI | one PR, all jobs green on the head SHA, `git status --short` clean, temporary stacks torn down |

- **Shared-file ownership:** `MerchantLayout.tsx` / `StorefrontLayout.tsx` carry both G0 (theme + chrome) and the §9 badges → **FE-A only**. `ProductCardV2.tsx` is used by the shop grid *and* favourites → **FE-B only**. `shared/lib/format.ts` is **frozen** (its grouping rule is the contract three request items depend on) — a change there is a Gate-0 escalation, not a lane fix. Locale JSON is **COPY only**.
- **Append-only status ledger:**

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| v0.4.0 QA sweep | `architect` (triage) | triage + ADR-0020 written, no code | baseline 402,612 / 129,633 / 9,910 (branch head, same as v0.6.0) | 2026-12-14 | 77 decisions triaged from the tree, not from the request: 3 already shipped (sticky `thead`, coupon whitespace, stock-history separator), 36 real defects located by `file:line`, 23 need one screenshot each; root causes: caption hash excludes description/specs (`ChannelPublishCaption.cs:102`), `Specifications` missing from the change detector (`ProductService.cs:306-310`), no audit stamps on `ChannelPost` inserts (`ChannelPostWorker.cs:143,364`), `NotifiedAtUtc` set before delivery (`StockLifecycleService.cs:119`); `PublishedAt` named by the request has never existed; no contract regeneration expected |

---

# Wave v0.4.1 — channel-post quotes, theme revert, PDF documents, back-in-stock

- **Design input:** `docs/requests/2026-12-15-v0.4.1-channel-pdf-bis-theme.md`, `docs/architecture/v0.4.1-contract.md`, `docs/decisions/ADR-0022-server-side-pdf-documents.md`
- **Base:** `origin/main` @ `28892cc` · **Branch:** `feat/v0.4.1-channel-pdf-bis-theme`
- **Hard limits:** no merge to `main`, no tag/release, no production deploy. PR stays OPEN.

| # | Phase | Owner | Gate (real output required) |
|---|---|---|---|
| 1 | Design | `architect` | request + contract + ADR-0022 with QuestPDF spike evidence ✅ |
| 2 | Channel caption composer (deliverable 1) | `backend` | golden fa/en fixtures, escaping fuzz, tag-balanced truncation, follow-up/EditAsync state table green ✅ |
| 3 | Theme revert (deliverable 2) | `frontend` | two-state toggle in both headers, `contrast` → `dark` migration test, `tokens:check` + `bundle:check` green ✅ |
| 4 | PDF documents (deliverable 3) | `backend` then `frontend` | real PDF bytes for A4 + 80 mm (`%PDF-`, font/text present), `format=pdf\|html` backward compatible, openapi + api.d.ts byte-identical ✅ |
| 5 | Back-in-stock root cause (deliverable 4) | `backend` + `frontend` | integration on real PostgreSQL (T1–T11) and full-stack E2E E1–E4 green, D.6 probe transcript ✅ |
| 6 | Verification | `qasec` | 0 BLOCKING, 0 MEDIUM; every gate command below re-run from a clean tree ✅ |
| 7 | Delivery | `devops` | branch pushed, PR to `main` OPEN, CI 7/7, `STATUS.md` updated |

Gate commands (exact, run from the repo root):

```bash
cd backend && dotnet build -warnaserror && dotnet test
cd frontend && pnpm typecheck && pnpm lint && pnpm tokens:check && pnpm test && pnpm build && pnpm bundle:check
# contract: regenerate then `git diff --exit-code contracts/openapi.json frontend/src/types/api.d.ts`
# PDF: file header + pdffonts/pdftotext assertions for invoice-*.pdf / label-*.pdf at A4 and 80 mm
# E2E: . /tmp/e2e.env && PROXY_HTTP_PORT=8090 docker compose --env-file /tmp/e2e.env up -d --build
# ui:audit: 375 px × {fa,en} × {light,dark}; artefacts under an ignored path
```

| Wave | Owner | Gate result | total JS / entry / CSS gzip | Date (UTC) | Note |
|---|---|---|---|---|---|
| v0.4.1 | `default` (lead) | 899 unit + 560 integration backend; 137 files / 2,305 frontend tests; full-stack E2E exit 0 (twice, one database); contract byte-identical; PR #57 OPEN (`ab75d0e`), CI 7/7 green | 447,491 / 127,165 / 10,842 B | 2026-12-15 | No merge, no tag, no deploy. Ledger filled only from observed command output. |
