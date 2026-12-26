# Operations — CI, secrets, deployment

Owner: **Agent 5** (DevOps & GitHub Repository Engineer).
Product / architecture docs live in `docs/architecture/` and `docs/decisions/`.

---

## 1. CI job matrix

`.github/workflows/ci.yml` runs on **every push to `main`** and on **every pull request
targeting `main`**. A `workflow_dispatch` trigger is available for manual runs.
Superseded runs on the same ref are cancelled (`concurrency.cancel-in-progress`).

| Job | Steps | Verification scope |
|---|---|---|
| `backend-build` | `dotnet restore` → `build -c Release` → `test` against real **PostgreSQL 16** service → regenerate `contracts/openapi.json` and **fail on drift** vs the committed contract → upload artifact | Migrations, constraints, `xmin`, unit & integration tests, backend↔contract sync |
| `frontend-build` | `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm test` (Vitest) → `pnpm tokens:check` → `pnpm build` → `pnpm bundle:check` | TypeScript strict, i18n parity, RTL audit, session policy, design tokens, bundle budget |
| `lint` | `dotnet format --verify-no-changes` + `pnpm lint` (ESLint) | Code style & analyzers across backend and frontend |
| `contract-check` | Regenerate `frontend/src/types/api.d.ts` from `contracts/openapi.json` and fail on diff | Contract↔frontend-types sync (backend↔contract sync is gated in `backend-build`) |
| `compose-config` | `docker compose config --quiet` + `nginx -t` on both nginx configs | Manifest and nginx syntax |
| `e2e` | `docker compose up -d --build --wait` + Playwright Chromium (`390x844`) running `frontend/e2e/full-stack.mjs` | Full live stack: PostgreSQL 16 + auto-migration + API + `/files` + Nginx + React 19 RTL/LTR + real HMAC auth + checkout + merchant confirm |
| `ci-status` | Final gate job; fails if any of the 6 jobs above did not strictly succeed | Branch protection required status check |

**Merge policy.** Merge only when `ci-status` is green.

All workflow actions are pinned by full commit SHA with a version comment;
`.github/dependabot.yml` opens weekly update PRs for GitHub Actions, npm
(`/frontend`) and NuGet (`/backend`). Missing project inputs
(`backend/TelegramCrm.sln`, `frontend/package.json`, `contracts/openapi.json`)
fail their job explicitly — no detect-and-skip path remains.

---

## 2. Environment variables & Secrets

Configure production secrets via your host secret store or GitHub Environment Secrets.
CI itself uses throwaway dummy secrets for testing only.

| Variable | Required | Description |
|---|---|---|
| `POSTGRES_PASSWORD` | Yes | PostgreSQL 16 password |
| `POSTGRES_DB` / `POSTGRES_USER` | Default `telegram_crm` | Database name / user (host `db` and port `5432` are hardcoded in compose) |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token from `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | Yes | Random hex secret (`openssl rand -hex 32`) matched against `X-Telegram-Bot-Api-Secret-Token` |
| `JWT_SECRET` | Yes | High-entropy signing key, ≥32 bytes (`openssl rand -base64 48`) |
| `JWT_ISSUER` / `JWT_AUDIENCE` / `JWT_ACCESS_TOKEN_MINUTES` | Defaults in compose | JWT issuer, audience and access-token lifetime |
| `TELEGRAM_MINI_APP_BASE_URL` | Prod | Public HTTPS URL of the Mini App (used in `/start` WebApp buttons) |
| `PUBLIC_APP_BASE_URL` | Prod | Canonical origin for share links / Open Graph (`App__PublicBaseUrl`); empty falls back to the forwarded host — set it in production |
| `TELEGRAM_BOT_USERNAME` / `TELEGRAM_MINIAPP_SHORT_NAME` | Default `jarasapp_bot` / `shop` | Mini App link identity (`https://t.me/{bot}/{short}`) |
| `TELEGRAM_API_BASE_URL` | Default `https://api.telegram.org` | Bot API endpoint; only the e2e profile points it at `telegram-mock` |
| `TELEGRAM_ENABLE_OUTBOX_WORKER` | Default `true` | Outbox notification worker toggle |
| `APP_ENFORCE_TMA_ONLY` | Default `true` | Telegram-Mini-App-only access gate; `false` is dev/demo only |
| `DATABASE_AUTO_MIGRATE` | Default `true` | Applies pending EF Core migrations on API container startup |
| `ASPNETCORE_ENVIRONMENT` | Default `Production` | API environment name |
| `VITE_API_BASE_URL` | Default `/api/v1` | Frontend build-time API base |
| `PROXY_HTTP_PORT` | Default `8080` | Host port published by the proxy |
| `MOCK_HTTP_PORT` | Default `8091` | telegram-mock send-log port, compose `e2e` profile only |

`.env.example` is the template for exactly this compose-consumed set. Three
real API configuration keys are **not** plumbed through compose yet, so
setting them in `.env` does not change the compose stack (they work in the
API process environment of a non-compose deployment):
`Features__Enabled` (feature-flag kill switch, default `true`),
`Auth__InitDataMaxAgeSeconds` (initData replay window, default `86400`) and
`Orders__EnableExpiryWorker` (default `true`). Wiring them through
`docker-compose.yml` is a separate infrastructure change.

Rules:
- Never echo a secret in a workflow log.
- Never commit `.env`; `.env.example` holds placeholders only.

---

## 3. Deployment & Rollback

1. Provision a host with Docker Engine + Compose v2.
2. Clone the repository and check out the release tag.
3. Create `.env` from `.env.example` and populate real secrets and `TELEGRAM_MINI_APP_BASE_URL`.
4. Build and launch:
   ```bash
   docker compose -f infrastructure/docker-compose.yml --env-file .env up -d --build --wait
   ```
5. Verify health:
   ```bash
   curl -fsS http://localhost:8080/api/v1/health
   ```
6. Put a TLS-terminating reverse proxy (Caddy, Traefik, or Cloudflare Tunnel) in front of
   `PROXY_HTTP_PORT`, narrow `set_real_ip_from` in `infrastructure/docker/nginx.conf` to
   the terminator's CIDR, and register the Telegram webhook via `setWebhook` with
   `secret_token`.

**Rollback:** `docker compose -f infrastructure/docker-compose.yml down`, check out the
previous release tag, and repeat step 4 (restore `pgdata` backup first if rolling back a
breaking migration).

### Service topology

| Service | Internal port | Published | Volumes | Purpose |
|---|---|---|---|---|
| `db` | 5432 | — | `pgdata` | PostgreSQL 16 |
| `api` | 8080 | — | `uploads` (`/app/storage`) | ASP.NET Core 10 API, Outbox worker, `/files` |
| `web` | 80 | — | — | Static frontend (nginx) |
| `proxy` | 80 | `${PROXY_HTTP_PORT:-8080}` | — | Single origin: `/api/*` & `/files/*` → `api:8080`, `/*` → `web:80` |

---

## 4. Local validation commands

```bash
# Validate compose manifest
docker compose -f infrastructure/docker-compose.yml --env-file .env config

# Validate nginx syntax
docker run --rm --add-host api:127.0.0.1 --add-host web:127.0.0.1   -v "$PWD/infrastructure/docker/nginx.conf:/etc/nginx/conf.d/default.conf:ro"   -v "$PWD/infrastructure/docker/security-headers.conf:/etc/nginx/conf.d/security-headers.conf:ro"   nginx:1.27-alpine nginx -t

# Run full-stack Playwright E2E locally (requires Docker + Node 20 + Playwright)
docker compose -f infrastructure/docker-compose.yml --env-file .env up -d --build --wait
E2E_BASE_URL=http://localhost:8080 node frontend/e2e/full-stack.mjs
```

---

## 5. Permanent operational rule — Composio MCP file writes

**Status: PERMANENT. Applies to every agent and every future phase (P0…P6). Do not remove.**

### 5.1 Never use `encoding: "base64"` with `GITHUB_CREATE_A_BLOB`

- **NEVER** call `GITHUB_CREATE_A_BLOB` (or any Composio MCP GitHub write tool) with
  `encoding: "base64"`. **UTF-8 only** — pass the file body as plain UTF-8 text and let
  the tool/API do the encoding.
- For whole-file writes prefer `GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS` with plain-text
  `content`; use `GITHUB_CREATE_A_BLOB` only when a raw blob is genuinely required, and
  then still with UTF-8 content.

### 5.2 Two 403s = stop, hand off an artifact bundle

- If Composio returns **`403` twice** for the same operation, **STOP retrying
  immediately**. Hand off an artifact bundle via `upload_file` with target path, branch,
  and commit message.

### 5.3 Verification after any MCP write

- After a write, re-read the file (`GITHUB_GET_REPOSITORY_CONTENT`) and confirm the
  content and byte size match what was intended.

---

## 6. v0.2.1 deployment runbook (owner-executed)

**Owner action only.** `devops` prepares artifacts and verification commands; the release
owner tags, deploys and rolls back. Scope of this release (ADR-0002 / ADR-0003): order
currency snapshot + Telegram-Mini-App-only access. `production` is untouched by the v0.2.1
work itself.

### 6.1 Pre-flight — database backup (mandatory, before any step 6.3)

```bash
# 1) Timestamped logical backup of the live database into the host filesystem
docker compose -f infrastructure/docker-compose.yml exec -T db \
  pg_dump -U "${POSTGRES_USER:-telegram_crm}" -d "${POSTGRES_DB:-telegram_crm}" \
  -Fc -Z9 > "backup-telegram-crm-$(date -u +%Y%m%dT%H%M%SZ).dump"
ls -l backup-telegram-crm-*.dump
# 2) PROVE the backup is usable — never ship an unverified dump
docker compose -f infrastructure/docker-compose.yml exec -T db \
  pg_restore --list - < backup-telegram-crm-*.dump >/dev/null && echo "backup header OK"
```

Keep the dump off-box as well (`scp`/object storage). The v0.2.1 migration is additive
(`Orders.Currency` column + backfill + check constraint) and does not need a restore to roll
forward, but any *backward* code rollback after the migration requires the dump.

### 6.2 Environment — set on the host, never committed

Add these to the host `.env` (values are the production ones; `.env.example` ships
placeholders only):

```
TELEGRAM_BOT_USERNAME=jarasapp_bot
TELEGRAM_MINIAPP_SHORT_NAME=shop
APP_ENFORCE_TMA_ONLY=true
```

- `TELEGRAM_BOT_USERNAME` — BotFather username **without** `@` (`^[A-Za-z][A-Za-z0-9_]{3,31}$`).
- `TELEGRAM_MINIAPP_SHORT_NAME` — the BotFather Mini App `short_name` (`^[A-Za-z0-9_-]{1,64}$`).
  Both feed `https://t.me/{bot}/{short}?startapp=...`; if either is missing, links degrade to
  `null` instead of crashing (fail-closed — the merchant panel simply shows no link).
- `APP_ENFORCE_TMA_ONLY=true` — production value. `false` leaves the storefront browsable
  outside Telegram and is for dev/demo only. Compose defaults this to `true`, so the
  dangerous direction requires an explicit opt-out.

Verify what the container actually received before starting it:

```bash
docker compose -f infrastructure/docker-compose.yml --env-file .env config \
  | grep -E 'Telegram__BotUsername|Telegram__MiniAppShortName|EnforceTelegramMiniAppOnly'
```

### 6.3 Migration note

```bash
docker compose -f infrastructure/docker-compose.yml --env-file .env up -d --build --wait --wait-timeout 300
```

- `DATABASE_AUTO_MIGRATE=true` (default) applies pending EF Core migrations at API start
  (`Program.cs:100-105` → `Database.MigrateAsync()`);
  `v0.2.1` adds `AddOrderCurrencySnapshot`: `Orders.Currency` column → backfill
  `COALESCE(NULLIF(BTRIM(Currency),''),'IRT')` → drop column default → `CK_Orders_Currency`.
  Existing rows therefore keep a valid currency; nothing is converted retroactively.
- If auto-migrate is `false`, the API does **not** migrate and has no migrate-only switch.
  Apply the migration before the new image serves traffic, from a build host with the EF tool:
  ```bash
  cd backend
  ConnectionStrings__DefaultConnection="Host=<host>;Port=5432;Database=<db>;Username=<user>;Password=<password>" \
    dotnet ef database update --project src/TelegramCrm.Infrastructure --startup-project src/TelegramCrm.Api
  ```
  Do not start the new API on an un-migrated schema: every order read/write touches
  `Orders.Currency`.
- Rollback of the migration itself is destructive (column drop). Prefer restoring the 6.1
  dump onto a scratch database to verify the down-path, not on production.

### 6.4 Verification (after the stack reports healthy)

```bash
# a) liveness — must stay 200 with the gate ON (D1 exemption / ADR-0003 §3.1 B-1)
curl -fsS -o /dev/null -w '%{http_code}\n' http://localhost:8080/api/v1/health

# b) the storefront is closed to anonymous calls (proves the gate is really on)
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/api/v1/storefront/REPLACE_WITH_SHOP_SLUG
#    expect 401 (was 200 before v0.2.1) — a 200 here means APP_ENFORCE_TMA_ONLY is NOT applied

# c) entry routing contract — always 200, no catalogue data in the body
curl -fsS "http://localhost:8080/api/v1/public/tma-redirect?shopSlug=REPLACE_WITH_SHOP_SLUG"
#    expect {"shopSlug":"...","shopName":"...","miniAppUrl":"https://t.me/jarasapp_bot/shop?startapp=shop_...","found":true}
#    unknown/inactive slug must answer 200 with found:false and null name/url (no 404 oracle)
curl -fsS "http://localhost:8080/api/v1/public/tma-redirect?shopSlug=zzz-does-not-exist"
#    missing parameter is a caller defect: expect 400 invalid_shop_slug
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8080/api/v1/public/tma-redirect"

# d) framing policy reaches the browser (Mini App must be embeddable by Telegram only)
curl -fsSI http://localhost:8080/ | grep -i 'content-security-policy'
#    expect frame-ancestors 'self' https://web.telegram.org https://*.telegram.org
```

Then, with a real Telegram account: open `https://t.me/jarasapp_bot/shop?startapp=shop_<slug>`
from the bot button → catalogue renders; open a product link `shop_<slug>__p_<22-char-token>` →
product detail renders; open `https://<host>/` in a desktop browser → Open-in-Telegram page, not
a 401 wall.

### 6.5 Rollback

```bash
# 1) stop the v0.2.1 stack
docker compose -f infrastructure/docker-compose.yml down
# 2) roll back to the previous release tag (code only)
git fetch --tags && git checkout <previous-tag>
# 3) if the migration must be undone, restore the 6.1 dump FIRST, then start
docker compose -f infrastructure/docker-compose.yml up -d --build --wait
```

- Code-only rollback is safe when the `Orders.Currency` column exists: v0.2.0 code ignores an
  extra nullable column.
- Setting `APP_ENFORCE_TMA_ONLY=false` and restarting the API is **not** a rollback — it
  re-opens the public storefront. Use it only as a deliberate, temporary mitigation and log it.
- Published images are immutable per release (`ghcr.io/mohammadadeli13/telegeam-crm-api:<tag>`
  and `...-web:<tag>`, see §7), so re-deploying a previous tag needs no rebuild.

---

## 7. Container image publishing (GHCR)

`.github/workflows/ghcr-publish.yml` runs on `v*` tag pushes and on manual dispatch:

| Image | Dockerfile | Context |
|---|---|---|
| `ghcr.io/mohammadadeli13/telegeam-crm-api` | `infrastructure/docker/api.Dockerfile` | repository root |
| `ghcr.io/mohammadadeli13/telegeam-crm-web` | `infrastructure/docker/web.Dockerfile` | repository root |

Tags per publish: `<ref name>` (tag pushes only, e.g. `v0.2.1`) and `sha-<12 hex>`. Never
`:latest` — deployments pin a tag. Permissions are `contents: read` + `packages: write`; the
workflow authenticates with the ephemeral `GITHUB_TOKEN` and consumes **no** secrets. Actions
are SHA-pinned, and each image is published with BuildKit provenance (`mode=max`) and an SBOM
attestation. It has no deploy or migration step by design, and it is not gated on the CI
workflow — only tag commits that are already green on `main`.

