# STATUS — sprint v0.2.1

| Field | Value |
| --- | --- |
| Sprint | v0.2.1 — atomic currency conversion + TMA-only access |
| Branch | `feat/v0.2.1-currency-tma-only` |
| Base | `main` |
| Date (UTC) | 2026-11-30 |
| Scope lock | **v0.2.5 UI/UX redesign is explicitly OUT of scope.** No layout, theme, spacing, typography, or component-library work was performed in this sprint. Only the functional surfaces listed in `docs/requests/v0.2.1-currency-tma-only.md` (scope A = currency correctness, scope B = TMA-only access + entry routing) were touched. |

## Phase table

| Phase | Owner | Deliverable | Status |
| --- | --- | --- | --- |
| 1. Architecture | `architect` | `docs/decisions/ADR-0002-currency-snapshot-and-conversion.md`, `docs/decisions/ADR-0003-tma-only-access-and-entry-routing.md`, `docs/requests/v0.2.1-currency-tma-only.md`, `TASKS.md` | ✅ |
| 2. Branch + infra | `devops` | Branch `feat/v0.2.1-currency-tma-only`, `.env.example` gate variable, CI `e2e` env, `infrastructure/` compose/proxy wiring | ✅ |
| 3. Backend | `backend` | Currency snapshot migration, conversion service, preview/apply endpoints, TMA gate middleware, small-id + Mini App link builders, contract regeneration | ✅ |
| 4. Frontend | `frontend` | TMA-only gate + 3-entry routing, merchant currency-change wizard, native share links, catalog sort/filter, `requestContact` checkout | ✅ |
| 5. QA | `qa` | Backend unit/integration/contract suites, frontend unit suites, full-stack E2E variants | ✅ (E2E not executable on this VM — see below) |
| 6. Delivery | `devops` | Scoped commit, push, PR to `main`, this report | ✅ |

## Verified evidence

Recorded by the owning phases on this branch (commands run against the working tree, not against `main`):

```
dotnet build backend/TelegramCrm.sln -c Release
  → 0 Warning(s), 0 Error(s)

TEST_POSTGRES_CONNECTION_STRING=<PostgreSQL 16.16 container> dotnet test backend/TelegramCrm.sln -c Release
  → TelegramCrm.UnitTests        : 139 passed / 0 failed
  → TelegramCrm.IntegrationTests :  77 passed / 0 failed
  → total 216, 0 skipped (includes OpenApiContractTests)

dotnet format backend/TelegramCrm.sln --verify-no-changes
  → exit 0

pnpm --dir frontend typecheck
  → exit 0
pnpm --dir frontend test
  → Test Files 14 passed (14), Tests 54 passed (54)
pnpm --dir frontend build
  → success
```

### Unverified item — full-stack Playwright E2E

```
node frontend/e2e/full-stack.mjs
  → NOT RUN on this VM
```

This is reported as unverified, not as passing. Two independent blockers on the delivery host:
Playwright is not installed, and the host Chromium binary is missing `libnspr4`, so the browser
cannot start. What was done instead, on the record:

- The TMA-blocked variant of the suite was added and **syntax-checked** only
  (`node --check frontend/e2e/full-stack.mjs`), never executed end-to-end.
- The jsdom gate/redirect suites (`frontend/src/test/tma-gate.test.tsx`,
  `frontend/src/test/entry-routing.test.ts`, `frontend/src/test/entry-redirect.test.tsx`) cover the
  same assertions at component level.
- CI job `e2e` runs the real suite on `ubuntu-24.04` with Playwright installed; that run is the
  first true execution of this path and must be treated as the gate, not this VM.

## Scope decisions / accepted deviations

| Ref | Decision | Rationale |
| --- | --- | --- |
| ADR-0003 §4 A11 | TMA gate implemented as **middleware only**, no authorization policy | Keeps a single enforcement point; the pre-existing `401` shape (with `telegram_auth_required`) is preserved so clients do not need a new error branch. |
| ADR-0003 §4 A12 | `amr` claim value is `tma` | Explicit token provenance: the API can distinguish a Telegram Mini App session from any other session type without reading the raw `initData`. |
| ADR-0003 §4 A13 | `Merchant.ProductDto.miniAppProductUrl` added | Merchants need a ready-to-share native link per product; composing it client-side would duplicate the deep-link format in a second place. |
| — | `.env.example` ships `APP_ENFORCE_TMA_ONLY=true` | Production-safe default. The CI `e2e` job overrides it to `false` because browser Playwright cannot carry a Telegram JWT. |
| — | Open orders never block a currency change | Refusing a change because historical orders exist would deadlock merchants on a data condition they cannot clear. Snapshotting per-order currency makes the change safe instead. |
| — | `requestContact` retained | Mission §2-B.4 requires it. |

## Known non-blocking items

- `/openapi` is served only in the `Development` environment (deliberate; not exposed in production).
- `validation_failed` responses carry no machine-readable `code` field. Pre-existing behaviour, unchanged in this sprint.
- Pre-existing `pnpm audit` advisories (`tinypool`/`vitest`, dev-only; `zod` self-DoS) were left untouched — no runtime exposure, and upgrading them is out of this sprint's scope.
- Duplicate `Content-Security-Policy` header emitted by the web container. Pre-existing, inherited from the nginx include chain; not introduced here.

## Deployment runbook

Owner-executed only. Full procedure (backup, env, migration note, verification curls, rollback):
`docs/operations.md` § 6 — *v0.2.1 deployment runbook (owner-executed)*.

Headline constraints: take and verify a `pg_dump` before migrating; `AddOrderCurrencySnapshot`
backfills `Orders.Currency` from `Tenants.Currency`; rollback of code does not roll back the
migration (restore the dump first).

---

# Append-only phase log

## 2026-11-30T01:48Z — `frontend` — v0.2.1 Phase 4 wiring

Branch: `feat/v0.2.1-currency-tma-only` (no commit / no push).

Created:
- `frontend/src/app/TmaOnlyGate.tsx`
- `frontend/src/app/tma-entry.ts`
- `frontend/src/features/storefront/OpenInTelegramPage.tsx`
- `frontend/src/features/merchant/CurrencyChangeWizard.tsx`
- `frontend/src/features/merchant/currency-wizard-rules.ts`
- `frontend/src/test/tma-gate.test.tsx`
- `frontend/src/test/entry-routing.test.ts`
- `frontend/src/test/currency-wizard.test.tsx`

Modified:
- `frontend/src/shared/lib/telegram.ts` (start_param typing/precedence, `parseStartParam`, `isInsideTelegram`, `openTelegramLink`, `shareProduct`, `requestContact`)
- `frontend/src/app/router.tsx` (gate wraps `/merchant` + `/s/:shopSlug`)
- `frontend/src/app/EntryRedirect.tsx` (3 BotFather entry points)
- `frontend/src/shared/api/client.ts` + `frontend/src/features/auth/AuthProvider.tsx` (`401 telegram_auth_required` no-loop path + translated message)
- `frontend/src/features/merchant/MerchantSettingsPage.tsx` (read-only currency, wizard mount, Mini App link)
- `frontend/src/features/merchant/MerchantOrdersPage.tsx`, `MerchantDashboardPage.tsx`, `StorefrontOrdersPage.tsx`, `StorefrontOrderDetailPage.tsx` (per-order `order.currency`, DTO share links)
- `frontend/src/features/storefront/StorefrontProductDetailPage.tsx` (native share inside Telegram)
- `frontend/src/features/storefront/StorefrontCartPage.tsx`, `CustomerAddressModal.tsx` (`requestContact`)
- `frontend/src/features/storefront/StorefrontCatalogPage.tsx` (`sortBy` / `inStockOnly`)
- `frontend/src/locales/fa.json`, `frontend/src/locales/en.json` (equal key sets)
- `frontend/src/types/api.d.ts` (regenerated), `frontend/src/test/session.test.ts`, `frontend/src/test/setup.ts` (Node 26 localStorage shadow polyfill)

Verification (real output):
```
pnpm --dir frontend gen:api    # openapi-typescript 7.13.0 → src/types/api.d.ts, ok
pnpm --dir frontend typecheck  # exit 0
pnpm --dir frontend test       # Test Files 11 passed (11), Tests 32 passed (32)
pnpm --dir frontend build      # vite 6.4.6, 1914 modules, built in 4.63s
pnpm --dir frontend lint       # 0 errors, 2 pre-existing exhaustive-deps warnings
```

Deviation / blockers:
- `Merchant.ProductDto` and `StorefrontProductSummaryDto` expose `shortId` but **not** `miniAppProductUrl` (ADR-0003 D-T8 promised it on `ProductDto`). No client-side product share link is composed; `MerchantProductsPage` has no share/copy action today, so nothing was rewired. Needs a backend DTO addition if a merchant-side product share button is required.
- Server codes are `invalid_exchange_rate` / `invalid_rounding_step`; the mission named `exchange_rate_must_be_positive` / `rounding_step_invalid`. The wizard handles both spellings.
- `OnboardingPage` still previews `${window.location.origin}/s/{slug}` because no shop/DTO exists before creation; not used for copy/share.

## 2026-11-30T02:14Z — `frontend` — v0.2.1 review follow-up (product share/copy + onboarding link)

Branch: `feat/v0.2.1-currency-tma-only` (no commit / no push).

Modified:
- `frontend/src/app/tma-entry.ts` — added `buildProductMiniAppLink(shopSlug, productShortId)` → `${TMA_BOT_SHOP_URL}?startapp=shop_<slug>__p_<shortId>` (still the only module composing `t.me` Mini App URLs).
- `frontend/src/features/merchant/MerchantProductsPage.tsx` — per-product "Copy product link" and "Share product" actions next to Stock/Images/Edit/Delete; share renders only when `isInsideTelegram()`; copy uses `copyTextToClipboard` + `merchant.linkCopied` / `merchant.copyFailed` feedback, haptics and an `sr-only` `role="status"` announcement; mobile action bar 3×2 grid (`grid-cols-3`, desktop unchanged `sm:flex`).
- `frontend/src/features/auth/OnboardingPage.tsx` — shop-address preview is now `buildOpenInTelegramUrl(slug)` (native Mini App link) instead of `${window.location.origin}/s/<slug>`; added an `aria-live="polite"` URL line plus "opens inside Telegram" help copy. No copy button existed there, so none was added.
- `frontend/src/locales/en.json`, `frontend/src/locales/fa.json` — new keys `onboarding.slugPreviewHint`, `merchant.catalog.copyProductLink`, `merchant.catalog.shareProduct` (both locales, equal key sets).

Created:
- `frontend/src/test/product-share-links.test.tsx` — 5 tests: deep-link composition, clipboard copy of the native URL, Telegram share-sheet URL, share hidden outside Telegram, onboarding preview renders the native link and no `/s/` URL.

Verification (real output):
```
pnpm --dir frontend typecheck  # tsc --noEmit (app + node configs), exit 0, no output
pnpm --dir frontend test       # Test Files 12 passed (12), Tests 37 passed (37)
pnpm --dir frontend build      # tsc -b && vite build, 1914 modules, built in 4.20s
pnpm --dir frontend lint       # 0 errors, 2 pre-existing exhaustive-deps warnings (StorefrontCartPage)
grep -rn "window\.location\.origin" frontend/src   # only src/shared/api/client.ts:53 (allowed) + comment/test-string matches
```

Notes / residual risk:
- Deep link is copied/shared only from API fields (`activeTenant.slug`, `product.shortId`) + the frozen bot base; no `window.location.origin` or `/s/` URLs anywhere in copy/share.
- `parseStartParam` honours product tokens only for slugs ≤ 32 chars; longer slugs degrade to the storefront entry (existing ADR behaviour, not changed here).
- Backlog item from 01:48Z closed: merchant-side product share no longer needs a DTO `miniAppProductUrl`.

## 2026-11-30T03:55Z — `devops` — v0.2.1 Phase 6 delivery

Branch: `feat/v0.2.1-currency-tma-only` (commit `1bc0d91` → PR #13 to `main`; no merge, no tag, no deploy).

PR: https://github.com/MohammadAdeli13/Telegeam-CRM/pull/13 (base `main`, not `production`).
The push carried `.github/workflows/ghcr-publish.yml` without rejection — the token has the
`workflow` scope, so the `docs/operations/` workflow-file fallback was not needed.

Changed in this phase:
- `.github/workflows/ci.yml` — `e2e` job `env:` gains `APP_ENFORCE_TMA_ONLY: "false"`. No other job touched.
- `STATUS.md` — consolidated into this single report (header, phase table, evidence, deviations, known items, runbook pointer); the two frontend entries above are preserved verbatim, not duplicated.

Verification (real output):
```
docker run --rm -v "$PWD":/w mikefarah/yq:4 eval '.jobs | keys' /w/.github/workflows/ci.yml
  → backend-build, frontend-build, lint, contract-check, compose-config, e2e, ci-status  (exit 0)
docker run --rm -v "$PWD":/w mikefarah/yq:4 eval '.jobs.e2e.env.APP_ENFORCE_TMA_ONLY' /w/.github/workflows/ci.yml
  → false  (exit 0)
docker run --rm -v "$PWD":/w mikefarah/yq:4 eval '.jobs | keys' /w/.github/workflows/ghcr-publish.yml
  → publish  (exit 0)
```

Rollback: revert the commit on the branch (`git revert <sha>`) or close the PR unmerged — nothing
outside the repository was mutated, so there is no infrastructure rollback to perform.

CI result for head `f145ce5` (run
https://github.com/MohammadAdeli13/Telegeam-CRM/actions/runs/46350713552, 3m44s, conclusion
`success`): backend-build ✅, frontend-build ✅, lint ✅, contract-check ✅, compose-config ✅,
**e2e ✅ (2m5s)** → ci-status ✅. The `e2e` job is the first real execution of
`frontend/e2e/full-stack.mjs` for this branch and it passed with `APP_ENFORCE_TMA_ONLY: "false"`;
the VM-local "not run" note above still stands for this host, but the suite is no longer unverified
end-to-end.
