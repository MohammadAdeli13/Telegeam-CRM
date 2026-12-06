# Request — Fix new-shop creation (403 tenant isolation) + 10-shops-per-Telegram-account limit

Status: intake (received 2026-12-06)
Branch base: latest `main` (no merge, no deploy)

## Production evidence (container `telegram-crm-api-1`)
Pressing «ساخت فروشگاه و ورود به پنل» on the new-shop page (`frontend/src/features/auth/OnboardingPage.tsx`)
shows the generic message «ارتباط برقرار نشد. یک بار دیگر امتحان کنید.» while the API log records:
- `Request failed with slug_taken (409)`
- `Request failed with tenant_isolation_violation (403)` — repeated

## Backend requirements

### 1. Root-cause and fix `tenant_isolation_violation` (403)
Look at `backend/src/TelegramCrm.Infrastructure/Auth/HttpTenantContext.cs`,
`backend/src/TelegramCrm.Api/Endpoints/MerchantEndpoints.cs`,
`backend/src/TelegramCrm.Application/Merchants/MerchantService.cs`,
`backend/src/TelegramCrm.Application/Auth/AuthService.cs` (switch-tenant) and the `CrmDbContext` filters.
Find why a user that already owns a shop (or whose token carries an active `tenant_id`) gets 403 on
`POST /api/v1/merchants` or on `switch-tenant`, and fix it so creating a second (and following) shop works
without a 403.

### 2. New rule — max 10 shops per Telegram account
- In `MerchantService`, when creating a shop, count the shops the current user **owns**, using
  `IgnoreQueryFilters()` (independent of the active tenant).
- If the owned count already reaches `MaxShopsPerUser = 10`, reject with a `DomainException` carrying the
  structured code `shop_limit_reached` (403 or 409, following the project's existing convention).
- Normalise the incoming `slug` with `Trim().ToLowerInvariant()` in the backend before validation.

### 3. Contract
If the OpenAPI contract changes, regenerate `contracts/openapi.json` and the frontend generated types.

## Frontend requirements

### 1. Shop-address field (`OnboardingPage.tsx`)
Add `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}` and `dir="ltr"`; lowercase the value on
input with `toLowerCase()`; validate client-side with `^[a-z0-9-]{3,40}$` before submit, with a clear
Persian/English message.

### 2. Separate network errors from API errors + add the shop-limit code
- Add `shop_limit_reached` to the allow-list in `problemMessage` in `frontend/src/shared/api/client.ts`.
- Add `errors.shop_limit_reached` to **both** `frontend/src/locales/fa.json` and `en.json`:
  - fa: «هر حساب تلگرام حداکثر می‌تواند ۱۰ فروشگاه بسازد.»
  - en: "Each Telegram account can create up to 10 shops."
- In `OnboardingPage.tsx` use `problemMessage(error, t, ...)` for API errors so `slug_taken` (409),
  `shop_limit_reached`, `tenant_isolation_violation` (403) and validation (400) each show their precise message;
  «ارتباط برقرار نشد» must only appear for a genuine network failure.
- If `session.tenants` already contains >= 10 shops the user owns, show a clear message on the Onboarding page
  and disable the create-shop button.

## Tests & gates
- **Backend (unit + integration):** second-shop creation for a user who already has one (no 403) and
  `switch-tenant` to it; creating up to 10 shops succeeds and the 11th is rejected with `shop_limit_reached`;
  `slug_taken` (409).
- **Frontend (Vitest):** uppercase slug normalisation (`Test` -> `test`); precise messages for `slug_taken`,
  `shop_limit_reached` and `tenant_isolation_violation` instead of the network error; form disabled at the
  10-shop limit.
- **Gates:** `dotnet build` / `dotnet format` / `dotnet test`; frontend `typecheck` / `lint` / `tokens:check` /
  `test` / `build` / `bundle:check`; `qasec` review. Open a PR (no merge) and report with 7/7 CI status.
