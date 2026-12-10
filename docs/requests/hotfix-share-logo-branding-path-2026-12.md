# Hotfix request — shop logo public URL on share surfaces (branding path)

Status: accepted 2026-12-10 · branch `fix/share-logo-branding-path` (base `1f02d0b`) · backend + tests only
Owner: Mohammad · Orchestrator: `default` · Implementation: `backend` · Review: `qasec` · Git: `devops`

## Reported symptom (production, NetKart)

Disk truth: logo at `/app/storage/{tenantId}/branding/{assetId}/logo.png` (loads in `/auth`).
`GET /share/s/{slug}` was reported to emit
`https://crm.toolavailable.cyou/files/{tenantId}/{assetId}/logo.png` → 404 from Nginx/StaticFiles, so
Telegram renders the link preview without a logo. `POST /api/v1/merchant/shop/prepared-share` was reported
to carry the same broken `photo_url`.

## Live re-check of `crm.toolavailable.cyou` (2026-12-10 20:07 UTC, read-only)

- `GET /share/s/netkart` (UA `TelegramBot (like TwitterBot)`) → 200;
  `og:image = https://crm.toolavailable.cyou/files/b5caee0c-…/branding/6fb1e8aa-…/logo.png`
- that URL → **200 `image/png`, 1,078,809 B**; the same URL without `/branding/` → **404**.
- `GET /api/v1/public/config` → `publicBaseUrl=https://crm.toolavailable.cyou`.

So the exact byte-level symptom is **not reproducible on today's deployment** for this shop (most likely a
Telegram link preview cached from an earlier build, or a stale key on a different tenant row). It is still a
real latent defect, described below, and the hotfix locks the invariant with round-trip tests.

## Root cause (code, `main@1f02d0b`)

The public URL for a stored media key is assembled at **three** points and validated at **none**:

1. `LocalFileStorageService.GetPublicUrl` — `$"{PublicBaseUrl}/{storagePath}"`, trusts the persisted key
   verbatim (no normalization, no tenant check, no existence check).
2. `SharePageService.Absolute(url, origin)` — private duplicate.
3. `MerchantShopShareService.Absolute(url, origin)` — byte-identical private duplicate.

Consequences:

- Any stored key that is not exactly the real `SaveAsync` key shape
  `{tenantId}/{entity}/{id}/{file}` (legacy `{tenantId}/{assetId}/logo.png` written before the `branding`
  entity segment existed, an absolute `/app/storage/...` path, a value already carrying `/files/...`)
  still produces a **plausible-looking URL that 404s** — precisely the reported failure mode. Nothing in the
  code path can detect it, and a 404ing `og:image` makes Telegram drop the preview.
- Two independent `Absolute()` copies can drift from `GetPublicUrl` and from each other.

## Required change (single source of truth)

New `IPublicMediaUrlBuilder` / `PublicMediaUrlBuilder` in `TelegramCrm.Application/Common` — the only place
that turns a stored key into an absolute public URL:

- blank → `null` (caller falls back);
- an absolute `http(s)` value whose host is **not** this app's public origin (a CDN/remote base) → trimmed and
  returned as-is, no probe (it is not ours to validate);
- an absolute value on this app's own origin is treated as a legacy spelling of a storage key: the
  path is mapped back (strip the `/files` base, unescape), then validated and probed exactly like a relative
  key — so `https://<host>/files/{tenantId}/{assetId}/logo.png` returns `null` and the caller falls back
  instead of republishing the reported 404;
- normalize `\`→`/`, collapse duplicate `/`, trim leading/trailing `/`;
- reject (log + `null`, never throw on a user-facing share path): `..`/`.` segments, embedded scheme,
  key not prefixed by `{tenantId}/`, or **fewer than 4 segments** (the entity segment — `branding` for the
  logo — is mandatory);
- probe `IFileStorageService.OpenReadAsync(tenantId, key)`; unreadable → log `PublicMediaFileMissing`
  (tenant id + key only, no secrets) + `null`;
- else absolute URL = `origin.TrimEnd('/') + "/" + storage.GetPublicUrl(key).TrimStart('/')`.

Wire it into both share paths and delete both duplicated `Absolute()` helpers:

- `SharePageService`: `imageUrl = await builder.BuildAbsoluteAsync(shop.Id, shop.LogoStoragePath, publicBaseUrl, ct) ?? iconUrl;`
  (the `/share/assets/jaras-default.png` fallback stays exactly as today);
- `MerchantShopShareService`: `logoUrl = await builder.BuildAbsoluteAsync(tenantId, shop.LogoStoragePath, publicBaseUrl, ct);`
  — `null` keeps the current article-without-photo behaviour.

Also normalize `LocalFileStorageService.GetPublicUrl` (single slash join, trimmed key) and register the new
builder in `TelegramCrm.Infrastructure/DependencyInjection.cs` next to the two services.

No schema change, no migration, no frontend change, no contract change.

## Required regression tests

Unit (`TelegramCrm.UnitTests`): builder happy path → `{origin}/files/{tenantId}/branding/{assetId}/logo.png`;
blank; legacy absolute URL; stale 3-segment key → `null`; foreign-tenant key → `null`; missing file → `null`;
origin with trailing slash → single slash.

Integration (real PG16, `[PostgresFact]`): upload a **real PNG** through `POST /api/v1/merchant/shop/logo`
(multipart field `file`), then:

1. the returned `logoUrl` matches `/files/{tenantId}/branding/{assetId}/logo.png`;
2. `GET /share/s/{slug}` as crawler: `og:image`, `twitter:image` and the `<img src>` all equal `logoUrl`;
3. **GET that exact URL through the host → 200, `image/png`, PNG signature bytes, length equal to the upload**
   (round-trip, not a string comparison);
4. `POST /api/v1/merchant/shop/prepared-share` → `FakeTelegramPreparedMessageSender` command `PhotoUrl`
   equals the same URL, and GET returns 200 `image/png`;
5. stale-key guard: tenant row whose `LogoStoragePath` is the legacy 3-segment key → share page falls back to
   the default icon (200 `image/png`) and prepared-share carries no photo — never emits a 404 URL;
6. shop without a logo → default icon, 200 `image/png`.

## Gates

`dotnet format backend/TelegramCrm.sln --verify-no-changes` = 0 · `dotnet build` 0 warnings · whole unit suite
green · whole integration suite green on a real `postgres:16-alpine` (no fail, no skip) · `qasec` diff review →
APPROVE · clean commit + push + PR to `main` by `devops`, 7/7 CI, local test containers removed.

No merge, no tag, no deploy; `main` untouched.
