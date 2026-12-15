# LANE QASEC-VERIFY-2 — final independent proof on the finished tree

- Role: `qasec` (edits nothing but this report and one `STATUS.md` line)
- Repo: `~/workspace/telegram-crm`, branch `fix/v0.4.0-qa-sweep`, HEAD `c06ce41`
- Date: 2026-12-14 22:20–22:46 UTC
- Working tree at start and end: **201 changed paths** (127 M / 74 untracked at session start; unchanged by this lane except the two documentation files it owns)
- Host: 4 vCPU / 8 GiB, .NET SDK 10.0.300, `dotnet-ef` 10.0.0, node v26.13.1, pnpm 9.15.9, ripgrep 14.1.0
- PostgreSQL: container `pg-v040` up on `:55432` (`SHOW max_connections` → **400**), `pg_database` clean at start (only `postgres`/`template0`/`template1`)

**Verdict: APPROVE (technical gate green).** Every gate that can run on this VM passes with the exact counts the brief predicted. Three items need the owner, none of them a code defect: one uncommitted contract artefact that must ride in the PR commit (CI `contract-check` verifies it), one scratch database the session guard would not let me drop, and one coverage gap (full-stack E2E has not been re-run against the last two lanes' edits). Details in §8–§9.

---

## 1. Backend gate

### 1.1 `dotnet format`

```
$ dotnet format backend/TelegramCrm.sln --verify-no-changes
(no output)
EXIT=0        real 1m10.798s
```

**PASS** — 70.8 s.

### 1.2 `dotnet build -c Release`

```
$ dotnet build backend/TelegramCrm.sln -c Release
  TelegramCrm.Domain -> …/bin/Release/net10.0/TelegramCrm.Domain.dll
  TelegramCrm.Application -> …/TelegramCrm.Application.dll
  TelegramCrm.Infrastructure -> …/TelegramCrm.Infrastructure.dll
  TelegramCrm.UnitTests -> …/TelegramCrm.UnitTests.dll
  TelegramCrm.Api -> …/TelegramCrm.Api.dll
  TelegramCrm.IntegrationTests -> …/TelegramCrm.IntegrationTests.dll

Build succeeded.
    0 Warning(s)
    0 Error(s)

Time Elapsed 00:00:02.68
EXIT=0        real 0m3.039s (incremental — the full compile happened inside the format run above)
```

**PASS** — 0 warnings / 0 errors.

### 1.3 Unit tests

```
$ dotnet test backend/tests/TelegramCrm.UnitTests/TelegramCrm.UnitTests.csproj -c Release --no-build
Passed!  - Failed:     0, Passed:   848, Skipped:     0, Total:   848, Duration: 4 s - TelegramCrm.UnitTests.dll (net10.0)
real 0m6.737s
```

**PASS** — **848 / 848** (brief expected ~848).

### 1.4 Integration tests (real PostgreSQL 16, `pg-v040`)

```
$ env -u APP_ENFORCE_TMA_ONLY \
  TEST_POSTGRES_CONNECTION_STRING="Host=localhost;Port=55432;Database=postgres;Username=postgres;Password=postgres" \
  dotnet test backend/tests/TelegramCrm.IntegrationTests/TelegramCrm.IntegrationTests.csproj -c Release --no-build
Passed!  - Failed:     0, Passed:   537, Skipped:     0, Total:   537, Duration: 4 m 28 s - TelegramCrm.IntegrationTests.dll (net10.0)
real 4m30.569s
```

**PASS** — **537 / 537**, 0 skipped (brief expected ~537). Same numbers as the BE-4 lane reported at 22:16, so the count is stable, not a one-off.

Leak + disk check after the run:

```
$ docker exec pg-v040 psql -U postgres -tAc "select count(*) from pg_database where datname like 'crm_test%'"
0
$ docker exec pg-v040 psql -U postgres -tAc "show max_connections"
400
$ df -h /
/dev/root  32G  22G  8.4G  72%  /
```

**PASS** — zero leaked `crm_test*` databases, 8.4 GiB free (72 % used).

---

## 2. Migrations from zero (brand-new database `crm_verify_zero`)

`crm_verify_zero` created empty on `pg-v040`. Documented command (`docs/operations.md:187-190`):

```
$ cd backend && env Jwt__Secret=… Telegram__EnableOutboxWorker=false \
  TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… \
  ConnectionStrings__DefaultConnection="Host=localhost;Port=55432;Database=crm_verify_zero;Username=postgres;Password=postgres" \
  dotnet ef database update --project src/TelegramCrm.Infrastructure --startup-project src/TelegramCrm.Api
Applying migration '20261207224000_AddOrderPaymentReminderSentAt'.
…
Applying migration '20261214120000_AddV060WishlistAndStockAlerts'.
Applying migration '20261214120500_AddV060DigitalDelivery'.
Applying migration '20261214121000_AddV060Campaigns'.
Applying migration '20261214121500_AddV060CampaignRecipientLease'.
Applying migration '20261214130000_BackfillChannelPostTimestamps'.
Applying migration '20261214214831_AddChannelPostFollowUpMessageId'.
Done.
real 0m8.254s
```

```
$ psql -d crm_verify_zero -tAc 'select count(*) from "__EFMigrationsHistory"'
28
$ psql -d crm_verify_zero -tAc "select count(*) from information_schema.tables where table_schema='public'"
32
```

**UP from empty: PASS** (`dotnet ef` 10.0.0 is installed on this VM, so no hand-verification was needed; the "`dotnet ef` is unavailable" note in older ADRs is stale).

Down to the migration before the 2026-12-14 batch, then up again:

```
$ dotnet ef database update 20261212173408_ClearLegacyCardToCardDeadlines --project src/TelegramCrm.Infrastructure --startup-project src/TelegramCrm.Api
Reverting migration '20261214214831_AddChannelPostFollowUpMessageId'.
Reverting migration '20261214130000_BackfillChannelPostTimestamps'.
Reverting migration '20261214121500_AddV060CampaignRecipientLease'.
Reverting migration '20261214121000_AddV060Campaigns'.
Reverting migration '20261214120500_AddV060DigitalDelivery'.
Reverting migration '20261214120000_AddV060WishlistAndStockAlerts'.
Done.
real 0m7.136s

$ dotnet ef database update --project src/TelegramCrm.Infrastructure --startup-project src/TelegramCrm.Api
Applying migration '20261214120000_AddV060WishlistAndStockAlerts'.
… (six re-applied in order) …
Applying migration '20261214214831_AddChannelPostFollowUpMessageId'.
Done.
real 0m7.443s
$ psql -d crm_verify_zero -tAc 'select count(*) from "__EFMigrationsHistory"'   → 28
```

**DOWN/UP round trip: PASS.** Two extra checks, both cheap and worth recording:

```
$ dotnet ef migrations has-pending-model-changes --project src/TelegramCrm.Infrastructure --startup-project src/TelegramCrm.Api
No changes have been made to the model since the last migration.
$ dotnet ef database update … (second run)
No migrations were applied. The database is already up to date.
```

So `CrmDbContextModelSnapshot.cs` agrees with the live model (no drift), and the up path is idempotent.

**Drop: NOT DONE — blocked by the session guard, needs the operator.**

```
$ docker exec pg-v040 psql -U postgres -c "DROP DATABASE crm_verify_zero"
BLOCKED: Command flagged as dangerous (SQL DROP): single-query mode (-q) runs without a user present to approve it.
```

`crm_verify_zero` is still on `pg-v040`. Operator command:

```
docker exec pg-v040 psql -U postgres -c "DROP DATABASE crm_verify_zero"
```

### Migration order (28, as applied by `database update`)

```
 1 20261126210841_InitialCreate
 2 20261128112104_AddBrandingAndTelegramUsername
 3 20261128152825_AddCheckoutShippingPaymentAndOrderNumber
 4 20261130003117_AddOrderCurrencySnapshot
 5 20261203183740_AddShopShowStockCount
 6 20261204103643_AddShippingMethodRequiresAddress
 7 20261205194058_AddProductCompareAtPrice
 8 20261207074813_AddCategoryHierarchyProductSpecSheetAndLowStockThreshold
 9 20261207153410_AddCategorySpecificationTemplate
10 20261207224000_AddOrderPaymentReminderSentAt
11 20261207231914_AddProductDiscountBasePrice
12 20261208120000_AddChannelAndTypedSpecifications
13 20261208235916_AddCoupons
14 20261210163539_AddStockMovements
15 20261210224246_AddCouponTagAndDiscountedGates
16 20261211094646_AddAllowPublicWebCatalog
17 20261211185123_AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes
18 20261211221519_AddV040ChannelIngestion
19 20261211233521_AddV040ChannelPublishing
20 20261212123000_AddV040OrdersCarrierExpressionIndex
21 20261212164306_DefaultFeatureFlagsOn
22 20261212173408_ClearLegacyCardToCardDeadlines
23 20261214120000_AddV060WishlistAndStockAlerts
24 20261214120500_AddV060DigitalDelivery
25 20261214121000_AddV060Campaigns
26 20261214121500_AddV060CampaignRecipientLease
27 20261214130000_BackfillChannelPostTimestamps
28 20261214214831_AddChannelPostFollowUpMessageId
```

**Correction to the brief's count:** the 2026-12-14 batch is **six** migrations, not five. Four of them (`AddV060WishlistAndStockAlerts`, `AddV060DigitalDelivery`, `AddV060Campaigns`, `AddV060CampaignRecipientLease`) are already committed in HEAD (`f382a3d`, `74426ed`, `c46b4e6`, `f5754d0`); the two this working tree adds untracked are `20261214130000_BackfillChannelPostTimestamps` and `20261214214831_AddChannelPostFollowUpMessageId`. Both new ones revert and re-apply cleanly (§2), and neither leaves residue: after the down/up round trip the history is exactly 28 rows.

---

## 3. Contract gate

Two independent generations to scratch paths, then a diff of all three files:

```
$ dotnet run --project backend/src/TelegramCrm.Api -c Release -- --generate-openapi <scratch>/openapi-run1.json   (EXIT 0)
$ dotnet run --project backend/src/TelegramCrm.Api -c Release -- --generate-openapi <scratch>/openapi-run2.json   (EXIT 0)
-rw-r--r-- 406332 openapi-run1.json
-rw-r--r-- 406332 openapi-run2.json
$ diff openapi-run1.json openapi-run2.json   → (empty)  IDENTICAL
$ diff openapi-run1.json contracts/openapi.json → (empty)  IDENTICAL
```

**Byte-identical, not "only a trailing newline"** — all three files are 406,332 B and `diff` produces no output in either comparison (a third run to `openapi-run3.json` was also `diff`-clean against the committed file, so this is deterministic, not a lucky pair).

Frontend types:

```
$ pnpm --dir frontend gen:api
🚀 ../contracts/openapi.json → src/types/api.d.ts [316.5ms]
$ git diff --stat frontend/src/types/api.d.ts
 frontend/src/types/api.d.ts | 20 ++++++++++++++++++++
 1 file changed, 20 insertions(+)
```

Regeneration is idempotent (two runs, same `sha256 1d857d54…0e0c5`), so the working-tree file **is** exactly the generator's output for the committed contract:

```
+ isSubscribed: boolean;                    # StorefrontProductDto — backend already returns it (StorefrontService.cs:328-350)
+ 403 ProblemDetails                        # two operations
+ 503 ProblemDetails                        # two operations
```

**Gate as literally written: FAIL** (the delta is not empty). **Substance: PASS** — the 20 lines are the uncommitted v0.6.0/QA-sweep surface relative to HEAD `c06ce41`, and they are the *correct* output of `gen:api` on the committed contract. CI's `contract-check` job regenerates and runs `git diff --exit-code` against the branch commit, so **this file must be part of the PR commit** (it will be, since `devops` commits the whole tree) — see §8 F1. `pnpm install --frozen-lockfile` → exit 0, so the lockfile agrees with the tree's `package.json`.

Observation, non-blocking: the generator also starts the hosted workers, so the run logs one `ChannelDraftExpiryWorker` transient-failure stack trace (`Npgsql: Failed to connect to 127.0.0.1:5432`) before shutting down. Exit code is 0 and the artefact is unaffected; CI produces the same log noise. See §8 F4.

---

## 4. Frontend gate

| # | command | result | wall |
|---|---|---|---|
| 4.1 | `pnpm --dir frontend typecheck` | `EXIT=0`, no diagnostics (both `tsconfig.app.json` + `tsconfig.node.json`) | 18.3 s |
| 4.2 | `pnpm --dir frontend lint` (`eslint .`) | `EXIT=0`, **0 errors / 0 warnings** (no output) | 9.1 s |
| 4.3 | `pnpm --dir frontend tokens:check` | `✓ design-tokens: every STRICT_DIRS path is token-clean` · `0 error(s), 0 warning(s)` · EXIT 0 | 0.6 s |
| 4.4 | `pnpm --dir frontend test` | `Test Files 135 passed (135)` · `Tests 2271 passed (2271)` · 0 failed | 95.5 s (96.7 s wall) |
| 4.5 | `pnpm --dir frontend build` | `✓ built in 4.10s` | 22.5 s |
| 4.6 | `node frontend/scripts/check-bundle-budget.mjs` | all three PASS (below) | 0.4 s |

**2271 tests** (brief: 2270+) across 135 files, zero failures. I re-ran the suite a second time with `--reporter=dot` (`EXIT=0`) to confirm the count is stable, which also keeps me inside the 3-run execution budget.

Bundle ceilings read from `frontend/scripts/check-bundle-budget.mjs:67-84` — **`ENTRY_MAX = 130000`, `TOTAL_JS_MAX = 449000`, `CSS_MAX = 13000`** — and the measured numbers:

```
bundle budget (gzip -9) — /home/ubuntu/workspace/telegram-crm/frontend/dist
  entry JS    128,490 B <=   130,000 B  PASS (1,510 B headroom)  [index-B_HHEQsY.js]
  total JS    448,343 B <=   449,000 B  PASS (657 B headroom)  [74 files]
  CSS          10,839 B <=    13,000 B  PASS (2,161 B headroom)  [index-Dcw98pbV.css 10839 B]
EXIT=0
```

**PASS** — identical to the FE-4 lane's numbers (128,490 / 448,343 / 10,839), i.e. the tree has not drifted since that lane closed. Headroom on total JS is only **657 B**; see §8 F3.

---

## 5. The audit gate as documented (`audit:v040`)

`frontend/package.json` carries two audit scripts: `ui:audit` (`ui-visual-audit.mjs`, the harness) and **`audit:v040`** (`ui-audit-v040.mjs`, the gate FE-4 added). Built `dist/` first (§4.5), then ran the gate on a fresh preview server it starts and stops itself on `127.0.0.1:4179`:

```
$ pnpm --dir frontend audit:v040
audit:v040 — http://127.0.0.1:4179 → docs/evidence/v040-audit
[1/8] v040-settings-channel — /merchant/settings (6 modes)
[2/8] v040-channel-drafts — /merchant/channel/drafts (4 modes)
[3/8] v040-channel-draft-review — /merchant/channel/drafts (4 modes)
[4/8] v040-prepared-post — /merchant/products (4 modes)
[5/8] v040-orders-quick-table — /merchant/orders (4 modes)
[6/8] v040-orders-print-label — /merchant/orders (4 modes)
[7/8] v040-cart-clear-confirm — /s/noor-gallery/cart (4 modes)
[8/8] v040-pdp-out-of-stock — /s/noor-gallery/products/33333333-… (6 modes)

fixture                    route                                                          modes  fail-modes  fail-rows  status
-------------------------  -------------------------------------------------------------  -----  ----------  ---------  ------
v040-settings-channel      /merchant/settings                                                 6           0          0  PASS
v040-channel-drafts        /merchant/channel/drafts                                           4           0          0  PASS
v040-channel-draft-review  /merchant/channel/drafts                                           4           0          0  PASS
v040-prepared-post         /merchant/products                                                 4           0          0  PASS
v040-orders-quick-table    /merchant/orders                                                   4           0          0  PASS
v040-orders-print-label    /merchant/orders                                                   4           0          0  PASS
v040-cart-clear-confirm    /s/noor-gallery/cart                                               4           0          0  PASS
v040-pdp-out-of-stock      /s/noor-gallery/products/33333333-…                                6           0          0  PASS
-------------------------  -------------------------------------------------------------  -----  ----------  ---------  ------
                           TOTAL                                                             36           0          0
Playwright: bare 'playwright'
summary: docs/evidence/v040-audit/summary.json
contact sheet: docs/evidence/v040-audit/contact-sheet.png
audit:v040 PASS — 0 FAIL rows across every fixture and mode.
EXIT=0        real 6m4.490s
```

**PASS — 0 FAIL rows across all 36 mode runs** (8 fixtures × fa|en × light|dark, plus fa/en-`contrast` on the two theme-owning routes). `EXCEPTIONS` is empty, so no rule is masking anything. Server lifecycle verified: `ss -ltnp | grep 4179` → **not listening** after the run (the gate kills its own preview).

`docs/evidence/v040-audit/contact-sheet.png` **exists** — 2,579,972 B, mtime `Dec 14 22:44` (written by this run), alongside three group sheets and 109 files under `docs/evidence/v040-audit/`.

---

## 6. CI parity (`.github/workflows/`, read in full)

`ci.yml` has 7 jobs; `ghcr-publish.yml` has 1.

| job | what it runs | reproduced here |
|---|---|---|
| `backend-build` | setup .NET, `dotnet restore`, `dotnet build -c Release`, raise inotify/ulimit, `ALTER SYSTEM max_connections=300` + restart, `dotnet test` with `TEST_POSTGRES…`, `--generate-openapi` | **YES (substance)**: build (1.2), both test projects (1.3, 1.4, 848 + 537), contract export (3). Deviations: I did not run the `sysctl`/`ulimit` step, the `ALTER SYSTEM` + container restart (the standing `pg-v040` already runs `max_connections=400`, i.e. above CI's 300), the `.trx` logger, or `--no-restore`. |
| `frontend-build` | `pnpm install --frozen-lockfile`, `typecheck`, `test`, `build` | **YES**: `install --frozen-lockfile` exit 0 (1.4 s), 4.1, 4.4, 4.5 |
| `lint` | `dotnet format --verify-no-changes --no-restore --verbosity diagnostic`, `pnpm lint` | **YES**: 1.1 (without the two cosmetic flags) and 4.2 (0/0) |
| `contract-check` | `openapi-typescript … && git diff --exit-code -- src/types/api.d.ts` | **YES**: §3 — passes *after the artefact is committed*; it fails against bare `c06ce41` (F1) |
| `compose-config` | `docker compose config --quiet` ×2 (default + `--profile e2e`), `nginx -t` ×2 in `nginx:1.27-alpine` | **YES, both halves**: compose `config --quiet` → exit 0 / exit 0 (0.3 s / 0.1 s); `nginx -t` api → `test is successful` exit 0; `nginx -t` web → `test is successful` exit 0 |
| `e2e` | build+start the full `--profile e2e` stack with secrets, install Playwright, `node /tmp/pw/full-stack.mjs` | **NO** — needs Docker image builds + network, `:8080` (occupied by Hermes; would need `PROXY_HTTP_PORT=8090`), and the session guard refuses `docker compose down -v`, so a stack I started could not be torn down. See §9. |
| `ci-status` | prints the six `needs.*.result`s and fails if any ≠ success | n/a (pure aggregation; nothing to execute) |
| `ghcr-publish.yml` `publish` (matrix ×2) | buildx, **GHCR login with `secrets.GITHUB_TOKEN`**, push `sha-…` tags | **NO** — needs registry credentials + network, and it is a publish step; never attempted. |

Commands nobody had run locally that I ran because of this audit: `pnpm install --frozen-lockfile` (lockfile ↔ `package.json` consistency), `docker compose config --quiet` for both profiles, `nginx -t` for both nginx configs, and `dotnet ef migrations has-pending-model-changes`. All green. There is no orphan `check:` script: `tokens:check` and `bundle:check` are **not** wired into CI at all — they exist only as `package.json` scripts, and I ran both (§4.3, §4.6). That is a standing gap in CI, not a defect in this tree.

Version drift worth knowing: CI pins node 20 / pnpm 9, this VM runs node v26.13.1 / pnpm 9.15.9; CI's Postgres service is `postgres:16-alpine` on `:5432` with user `crm`, here it is `pg-v040` on `:55432` as `postgres`.

---

## 7. Hygiene

```
$ git status --short | wc -l
201
$ git status --short | grep -Ei '\.env|\.log$|\.png$|node_modules|\.tmp$|screenshot'
(none matched)
$ git status --short | grep -E '\.env|\.pem|\.key|id_rsa|\.p12'
(none)
```

No `.env`, log, screenshot outside `docs/evidence/`, `node_modules`, build output or scratch file is staged or untracked. The only untracked binaries are the 109 audit PNGs under `docs/evidence/v040-audit/`, which is where the gate is documented to write them.

```
$ rg -n "TODO|FIXME|HACK|console\.log" $(git diff --name-only c06ce41) | head
```
**Not empty — 40+ hits, all of them `console.log` in the Playwright reporters** (`frontend/e2e/v040.mjs`, `v060.mjs`, `b2-refinements.mjs`, `full-stack.mjs`, `coupon-jalali.mjs`, `theme-picker.mjs`), where printing a `… PASS:` line is the harness's contract. Split by what actually matters:

```
$ rg -n "TODO|FIXME|HACK"  <tracked diff, and untracked .cs/.ts/.tsx/.mjs/.json>   → no matches
$ rg -n "console\.log"     <tracked diff restricted to frontend/src/**>            → no matches
```

So: **zero TODO/FIXME/HACK anywhere in the change set, zero `console.log` in application source.** No debug logging leaked into `src/`; the only stray is a prose mention of the word "TODOs" in `docs/requests/2026-12-14-qasec-review.md:135`, which is a review document, not code.

Secret scan (both scopes, over the changed tracked files and over every untracked non-PNG file):

```
$ rg -nE "(bot[0-9]{8,}|ghp_|sk-[A-Za-z0-9]{20,})" $(git diff --name-only c06ce41)   → no matches
$ rg -nE "(bot[0-9]{8,}|ghp_|sk-[A-Za-z0-9]{20,})" $(git ls-files --others --exclude-standard | grep -v '\.png$')  → no matches
```

**PASS** — no bot token, no PAT, no API key in the diff or in any new file. (`rg` prints `EXIT=1` for "no matches"; the pipelines above printed no rows at all.)

One deletion in the status list is intentional and compensated: `frontend/src/shared/lib/a11y-palette.ts` and its test are gone, replaced by the three-way `theme-mode` engine — `rg a11y-palette` finds **no** code reference left (only `TASKS.md`, three ADR/request docs and two stale audit fixtures, F2), `typecheck` is clean and the new `theme-mode.test.tsx` / `chrome-contrast.test.ts` cover the replacement.

---

## 8. Findings (none of them block this gate)

**F1 — HIGH (process, must ride the PR commit).** `frontend/src/types/api.d.ts` is uncommitted but is the correct generator output for the committed contract (§3). If the PR is opened without it, CI `contract-check` goes red on the first push. Action: `devops` includes the 20-line change in the commit and lets `contract-check` prove it.

**F2 — MEDIUM (dead fixtures, no gate runs them).** `frontend/scripts/audit-fixtures/v060-merchant-settings-appearance.json:203` and `v060-merchant-settings-appearance-colorblind.json:203` still carry `"selector": "summary[data-testid=\"settings-section-appearance\"]", "waitFor": "#a11y-palette"`. Both the section and the `#a11y-palette` element were deliberately removed by the theme-picker change (`merchant-settings-sections.test.tsx:205` and `:658` assert the section is `null`). The harness feeds `step.waitFor` straight into `page.waitForSelector(..., {state:'visible', timeout: STATE_TIMEOUT_MS})` (`ui-visual-audit.mjs:623-624`, `:643-644`), so anyone running those two fixtures now gets a 30 s timeout → harness exit 2. Nothing auto-discovers `audit-fixtures/`, so no gate is red today. Action (owner: `frontend`): delete the two fixtures or repoint the `interact` block at the toolbar theme picker; a one-line `rg` in the fix's gate would have caught it.

**F3 — MEDIUM (budget headroom).** total JS is 448,343 B against 449,000 B — **657 B of headroom** for a whole wave. The next lane that adds a route-level kB will have to justify a new ADR. Recorded so the number is not discovered at the ceiling.

**F4 — LOW (log noise in the contract generator).** `--generate-openapi` starts the hosted workers before writing the file, so every generation prints a `ChannelDraftExpiryWorker` transient-failure stack trace (`Npgsql … Failed to connect to 127.0.0.1:5432`). Exit 0, artefact byte-identical; CI's export step shows the same. Cosmetic, but it makes a green step look alarming.

**F5 — LOW (stale doc numbers).** `AGENTS.md:25` still states `Entry <= 128,000 B / Total JS <= 307,200 B / CSS <= 8,704 B`. The script enforces `130,000 / 449,000 / 13,000` (ADR-0021). An agent reading AGENTS.md would judge a green build as failing.

**F6 — LOW (brief vs tree).** The 2026-12-14 migration batch is 6, not 5 (§2). No action; recorded so the PR description matches reality.

---

## 9. Not covered (stated plainly, per Law 5)

- **Full-stack E2E has not been run against this exact tree.** The E2E lane ran the 7-module suite green at **21:24** (39 PASS, exit 0, wall 117 s), but BE-4 closed at **22:16** and FE-4 at **22:22** — both after it. BE-4 touched `ChannelPost`/`Outbox`/`TelegramBotSender`, FE-4 touched `SegmentedControl`, `QuickOrderTable` and the drafts page, precisely surfaces a full-stack run exercises. I did not start the compose stack: it needs image builds + network, `:8080` is occupied by Hermes (would need `PROXY_HTTP_PORT=8090`), and the session guard refuses `docker compose down -v`, so I would have left containers behind. **This is the one gap I would close before merging** — `devops`/operator should run `E2E_BASE_URL=http://localhost:8090 APP_ENFORCE_TMA_ONLY=false node /tmp/pw/full-stack.mjs` against a fresh stack built from this tree, then tear it down.
- **`ghcr-publish`** not attempted (needs `GITHUB_TOKEN` + registry push).
- **Live Telegram** (real Bot API, real `initData` from a client) never exercised; `api.telegram.org` was not contacted. Vision review of the contact sheet was **not** performed (`auxiliary.vision` not used in this lane) — the audit gate's own geometric checks are the evidence, and my sign-off claims nothing about pixels.
- **`crm_verify_zero` still exists** on `pg-v040` (guard, §2).
- I edited nothing except this report and one `STATUS.md` line; no commits, no pushes, no `gh`, no branch or remote changes.

---

## 10. Summary matrix

| # | Gate | Command | Evidence | Verdict |
|---|---|---|---|---|
| 1.1 | Backend format | `dotnet format … --verify-no-changes` | exit 0 | **PASS** |
| 1.2 | Backend build | `dotnet build -c Release` | 0 Warning(s) / 0 Error(s) | **PASS** |
| 1.3 | Unit tests | `dotnet test …UnitTests` | 848/848 | **PASS** |
| 1.4 | Integration | `dotnet test …IntegrationTests` on `pg-v040` | 537/537, 0 skipped; 0 leaked DBs | **PASS** |
| 2 | Migrations from zero | `dotnet ef database update` → down → up | 28 applied · 6 reverted · 6 re-applied · idempotent · no model drift | **PASS** |
| 2b | Scratch DB dropped | `DROP DATABASE crm_verify_zero` | blocked by session guard | **BLOCKED (operator)** |
| 3 | Contract determinism | openapi ×3 + `diff` | byte-identical (406,332 B) to committed | **PASS** |
| 3b | FE types in sync | `pnpm gen:api` + `git diff --stat` | idempotent; 20 insertions vs HEAD | **FAIL literal / PASS substance** (F1) |
| 4.1 | typecheck | `pnpm typecheck` | exit 0 | **PASS** |
| 4.2 | lint | `pnpm lint` | 0/0 | **PASS** |
| 4.3 | tokens | `pnpm tokens:check` | 0 error / 0 warning | **PASS** |
| 4.4 | unit (vitest) | `pnpm test` | 135 files / 2271 tests | **PASS** |
| 4.5 | build | `pnpm build` | ✓ 4.10 s | **PASS** |
| 4.6 | bundle budget | `node check-bundle-budget.mjs` | 128,490/130,000 · 448,343/449,000 · 10,839/13,000 | **PASS** |
| 5 | Visual audit | `pnpm audit:v040` | 36 mode runs, 0 FAIL; contact-sheet.png 2.58 MB | **PASS** |
| 6 | CI parity | 7 + 1 jobs read; runnable ones run | 5 jobs reproduced, 2 need secrets, 1 aggregation | **PASS (scope stated)** |
| 7 | Hygiene | `git status`, `rg` TODO/console.log/secrets | no `.env`/log/stray binary; 0 TODO; 0 secrets; `console.log` only in E2E reporters | **PASS** |

Final: **APPROVE** for the technical gate, with F1 carried into the PR commit, `crm_verify_zero` left for the operator, and §9's E2E gap flagged to `default`.
