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
