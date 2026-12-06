# Design — fix shop creation (403 `tenant_isolation_violation`) + 10-shop limit

Status: design (architect), 2026-12-06. Input `docs/requests/fix-shop-creation-and-limit-2026-12.md`.
Base `main` @ `17e43d4` (branch `fix/shop-creation-403-and-10-shop-limit` is identical, `git diff main...HEAD`
empty). Design-only: no product code, no commit, no push. **UNVERIFIED** = not provable from this tree.

## 1. Root cause of `tenant_isolation_violation` (403)

`HttpTenantContext.cs:21-33` — the tenant comes only from the token:

```
            var raw = _accessor.HttpContext?.User.FindFirst(JwtTokenService.TenantIdClaim)?.Value;
            return Guid.TryParse(raw, out var id) && id != Guid.Empty ? id : null;
```

`AuthService.cs:84` (`var activeTenant = memberships.Count == 1 ? memberships[0] : null;`) makes that claim
non-null for a one-shop user, and `BuildResponse` (`:144-152`) always stamps it; every `switch-tenant`
(`:93-110`) returns a tenant-scoped token. `MerchantService.cs:63-74` then inserts a `Tenant` plus a
`TenantMember` for the *new* tenant in one `SaveChangesAsync`:

```
        _db.TenantMembers.Add(new TenantMember
        {
            TenantId = tenant.Id,
```

`TenantGuardInterceptor.cs:51-88` (the only producer of `TenantIsolationException` in the tree — grep hits only
the middleware and this file) gates the onboarding escape hatch on the caller having **no** tenant:

```
        var resolved = _tenantContext.TenantId;
                case EntityState.Added:
                    if (!resolved.HasValue || resolved.Value == Guid.Empty)
                    {
                        if (entry.Entity.TenantId != Guid.Empty &&
                            bootstrappedTenants.Contains(entry.Entity.TenantId)) { break; }
                        throw new TenantIsolationException(...);        // line 75
                    }
                    ...
                    else if (entry.Entity.TenantId != resolved.Value)
                    {
                        throw new TenantIsolationException(...);        // line 85
```

With `resolved` = shop #1, the new membership (tenant = shop #2) hits line 83-87 →
`ExceptionHandlingMiddleware.cs:95-99` → `403` + `code = "tenant_isolation_violation"` →
`OnboardingPage.tsx:97` falls through to `t('app.errorGeneric')`.

**Answer:** the JWT tenant is compared against a row belonging to a tenant created in the *same* unit of work;
the escape hatch is unreachable whenever `resolved.HasValue`. No query filter is at fault: `Tenant` does not
implement `ITenantOwned` (`Domain/Entities/Tenant.cs:9` — `public class Tenant : Entity`), so
`IgnoreQueryFilters()` on the slug lookup (`MerchantService.cs:41-44`) is a harmless no-op. The filter is
correct and required on `TenantMember` (`TenantMember.cs:7`), and both cross-tenant membership reads already
bypass it (`MerchantService.cs:94`, `AuthService.cs:118`). The defect is write-side.

**Minimal fix** — let the bootstrap set win before any resolved-tenant comparison (`Tenant.Id` is generated
server-side, `Domain/Common/Entity.cs:8`, never client-supplied):

```
                case EntityState.Added:
                    if (bootstrappedTenants.Contains(entry.Entity.TenantId))
                    {
                        break;                     // onboarding: shop created in this unit of work
                    }
                    if (!resolved.HasValue || resolved.Value == Guid.Empty) { throw ... }   // unchanged
                    if (entry.Entity.TenantId == Guid.Empty) { entry.Entity.TenantId = resolved.Value; }
                    else if (entry.Entity.TenantId != resolved.Value) { throw ... }        // unchanged
```

Rejected: injecting `ICurrentUser` into the interceptor and matching `UserId` — couples Infrastructure to the
HTTP principal and still misses seeded rows (e.g. default `ShopSetting`). The `bootstrappedTenants` rule is the
invariant the class comment at lines 53-55 already states.

**`switch-tenant` cannot throw this.** `AuthService.SwitchTenantAsync:93-110` mutates nothing and calls no
`SaveChangesAsync` (`LoadMembershipsAsync` is `AsNoTracking`). The 403 reachable there is
`not_a_tenant_member` (`:104-107` → `StatusFor:132` → 403), i.e. the downstream symptom of a create that
rolled back. **UNVERIFIED:** the request doc claims the production log shows `tenant_isolation_violation` on
switch-tenant; impossible from this code. Get the raw line (`docker logs … | grep switch-tenant`) before
expanding scope.

## 2. Slug handling and the owner-count check

- Normalised twice today: `MerchantService.cs:39` (`request.Slug.Trim().ToLowerInvariant()`) and client-side
  zod (`OnboardingPage.tsx:22-26`). But validation runs **first** (`MerchantEndpoints.cs:39-43`) and
  `CreateMerchantRequestValidator.cs:15-18` demands `^[a-z0-9-]{3,40}$`, so `Test` is 400 and never reaches
  the service — that normalisation is dead for uppercase input. Normalise in the endpoint first (positional
  record, `MerchantDtos.cs:4-8`, so `with` works):

```
        request = request with { Slug = request.Slug.Trim().ToLowerInvariant() };   // before line 39
        var validation = await validator.ValidateAsync(request, cancellationToken)...
```

  `CreateMerchant_WithAnInvalidSlug_Returns400ValidationProblem` sends `"INVALID SLUG"` (space) → still 400.
- Uniqueness: pre-check `MerchantService.cs:41-49` (`IgnoreQueryFilters`, `DomainException("slug_taken")`),
  backed by `TenantConfigurations.cs:30` (`HasIndex(Slug).IsUnique()`) and `:33` (`CK_Tenants_Slug`).
  Global across tenants, by design.

**Insertion point** — `MerchantService.cs`, right after line 39 and *before* the slug probe (terminal
condition answered without a DB round-trip):

```
    private const int MaxShopsPerUser = 10;          // with the private fields

        var ownedShops = await _db.TenantMembers
            .IgnoreQueryFilters()                    // TenantMember is tenant-owned (TenantMember.cs:7)
            .CountAsync(m => m.UserId == userId && m.Role == MemberRole.MerchantOwner, cancellationToken)
            .ConfigureAwait(false);
        if (ownedShops >= MaxShopsPerUser)
        {
            throw new DomainException("shop_limit_reached",
                $"A Telegram account may own at most {MaxShopsPerUser} shops.");
        }
```

`IgnoreQueryFilters()` is mandatory: the filter (`CrmDbContext.cs:87`, `e => e.TenantId == _tenantContext.TenantId`)
would otherwise count only the active tenant (and nothing at all for a tenant-less caller —
`TenantIsolationTests.cs:52-68`). `Role == MerchantOwner` is the ownership test (`MemberRole.cs:10-11`: only
`MerchantOwner`/`MerchantStaff`), so “member but not owner” costs nothing.

**403 vs 409 → recommend 409.** Existing convention: state/limit conflicts are 409
(`ExceptionHandlingMiddleware.cs:136-139`: `slug_taken`, `concurrency_conflict`, `insufficient_stock`,
`category_in_use`), 403 is identity/permission (`:132`: `not_a_tenant_member`, `forbidden_role`). A shop cap
is a resource-state conflict, and 409 keeps the contract unchanged. Add `"shop_limit_reached"` to the 409 arm;
the `_ => 422` fallback (`:152`) would otherwise mis-map it. Plumbing:
`DomainException(code, message)` (`DomainException.cs:11-15`) → `Map:89-93` (`StatusFor(domain.Code)`) →
`problem.Extensions["code"]`.

## 3. Contract impact — **none; regeneration not required**

`grep -n "slug_taken\|not_a_tenant_member" contracts/openapi.json` → 0 hits: codes live only in ProblemDetails
extensions, never in the document. `POST /api/v1/merchants` already declares `201/400/409`
(`MerchantEndpoints.cs:20-22`, confirmed in the committed file). A 409-mapped `DomainException` changes no
path/schema/response. Choosing 403 would need a new `.ProducesProblem(403)` + regeneration. No schema change ⇒
no EF migration, no snapshot churn. Verify with `git diff --stat contracts/openapi.json frontend/src/types/api.d.ts`
(empty). If 403 is chosen anyway, `AGENTS.md:18-19` becomes mandatory.

## 4. Tasks

**BACKEND**
B1 `TenantGuardInterceptor.cs` — restructure `case EntityState.Added` per §1; keep both throw sites and the
   `Modified` arm; update the comment at 53-55 (“regardless of an already-resolved tenant”).
B2 `MerchantEndpoints.cs` — normalise `request.Slug` before `validator.ValidateAsync` (line 39).
B3 `MerchantService.cs` — `MaxShopsPerUser`, `IgnoreQueryFilters()` owner count, `shop_limit_reached` throw.
B4 `ExceptionHandlingMiddleware.cs:136-139` — add `"shop_limit_reached"` to the 409 arm.
B5 (optional hardening) `MerchantService.cs:74` — `catch (DbUpdateException)` → `DomainException("slug_taken")`;
   today a slug race is `500 internal_error` (only handler in the tree: `StorefrontService.cs:731`).
B6 tests per §6. No migration, no contract file.

**FRONTEND**
F1 `shared/api/client.ts:140-150` — add `shop_limit_reached: 'errors.shop_limit_reached'` to
   `PROBLEM_CODE_KEYS` (`slug_taken`, `tenant_isolation_violation` already listed).
F2 `locales/fa.json` + `en.json` — `errors.shop_limit_reached` (fa «هر حساب تلگرام حداکثر می‌تواند ۱۰ فروشگاه
   بسازد.», en “Each Telegram account can create up to 10 shops.”) plus the new onboarding notice key, in
   **both** files (parity enforced by `src/test/i18n-parity.test.ts:19-24`).
F3 `OnboardingPage.tsx:92-100` — replace the `slug_taken`-only ternary with `problemMessage(error, t)`; keep
   `t('app.errorGeneric')` only for a falsy `error` (true network failure); keep `data-error-detail` from
   `extractProblemMessage`.
F4 `OnboardingPage.tsx:167-191` — add `autoCorrect="off"` (dir/inputMode/autoComplete/autoCapitalize/
   spellCheck already present at 171-177) and lowercase on input while keeping RHF `register`
   (`setValue('slug', e.target.value.toLowerCase())`); zod regex stays the pre-submit check.
F5 `OnboardingPage.tsx` — `const owned = session?.tenants.filter(t => t.role === 'MerchantOwner').length ?? 0`;
   at `>= 10` show the notice, disable the submit `Button` (line 251), skip `onSubmit`. `role` is
   `MemberRole.ToString()` (`AuthService.cs:135`), `'MerchantOwner'` is the value used across `src/test/*`.
F6 tests per §6.

## 5. Edge cases

| Case | After the fix |
| --- | --- |
| Owns 9 | 201, becomes 10. |
| Owns 10 | 409 `shop_limit_reached`; no `Tenant` inserted (throw precedes `Add`). |
| Member (staff) of 10, owner of 0 | allowed — count is owner-only. |
| Missing/expired `tenant_id` | unchanged: `!resolved.HasValue` arm still accepts only same-unit-of-work tenants; tenant-less flow (`MerchantTestClient.cs:38-76`) keeps working. |
| Slug collision across tenants | 409 `slug_taken` (global unique index + pre-check), unchanged. |
| Two concurrent creates, same user | pre-count is not atomic ⇒ 10→11 possible; the (`TenantId`,`UserId`) unique index does not bound a total. Accepted debt; hardening = `SELECT … FOR UPDATE` on the `Users` row in an explicit transaction. Not now. |
| Two concurrent creates, same slug | pre-check races the index ⇒ 500 today; fixed only by B5. |
| Stale frontend count | server authoritative: 409 message shown, button state refreshes on next session load. |

## 6. Test matrix

Conventions: `IClassFixture<CrmApiFactory>`, `JsonSerializerDefaults.Web`, `InitDataBuilder`, `[Fact]` (nothing
needs `ExecuteUpdate`/transactions; each factory owns a fresh database — `CrmApiFactory.cs:23-24`).

| Requirement | Test | File (new unless marked \*) |
| --- | --- | --- |
| Guard accepts a membership for a same-unit-of-work tenant while a tenant is resolved | `SaveChanges_AllowsOnboardingMembership_WhenCallerHasActiveTenant` | `backend/tests/TelegramCrm.UnitTests/Tenancy/TenantGuardBootstrapTests.cs` |
| …still rejects foreign/absent tenant (no regression) | existing cases | \*`…/UnitTests/Tenancy/TenantIsolationTests.cs:71-92` |
| Second shop → 201, then switch-tenant → 200 with the new `activeTenant` | `CreateSecondShop_ForAnOwner_Returns201_AndSwitchTenantSucceeds` | `backend/tests/TelegramCrm.IntegrationTests/Api/MerchantShopLimitTests.cs` |
| 1..10 ok, 11th → 409 `shop_limit_reached` | `CreatingElevenShops_RejectsTheEleventh_WithShopLimitReached` | same file |
| 10 memberships, 0 owned → 201 | `MembershipInOtherShops_DoesNotCountTowardTheLimit` | same file |
| Uppercase slug stored lowercase | `CreateMerchant_WithUppercaseSlug_StoresLowercase` | same file |
| Duplicate slug → 409 `slug_taken` | `CreateMerchant_WithAnExistingSlug_Returns409SlugTaken` | same file |
| Uppercase + space still 400 | existing | \*`ApiEndpointTests.cs:120-137` |
| FE: `Test` → `test` in the body | `normalises an uppercase slug on input` | `frontend/src/test/onboarding-shop-limit.test.tsx` |
| FE: precise copy for `slug_taken` / `shop_limit_reached` / `tenant_isolation_violation`; generic only on network error | `shows the code-specific message …` | same file |
| FE: disabled + notice at 10 owned | `disables creation at the ten-shop limit` | same file |
| `problemMessage` allow-list covers the new code | add a row to `ALLOWED` | \*`frontend/src/test/safe-error-copy.test.tsx:44-55` |

Likely to break (verify, don’t pre-emptively edit): `TenantIsolationTests.cs:71-93`;
`progressive-disclosure.test.tsx:124-148` (asserts the exact `POST /merchants` body — lowercasing must not
alter `noor-gallery`); `i18n-parity.test.ts` and `ux-copy-audit.test.ts` (new fa copy must pass C-1..C-4).

## 7. Gates

```
dotnet format backend/TelegramCrm.sln --verify-no-changes && dotnet build backend/TelegramCrm.sln
env -u APP_ENFORCE_TMA_ONLY TEST_POSTGRES_CONNECTION_STRING=… dotnet test backend/TelegramCrm.sln
git diff --stat contracts/openapi.json frontend/src/types/api.d.ts      # must be empty
pnpm --dir frontend typecheck && pnpm --dir frontend lint && pnpm --dir frontend tokens:check \
  && pnpm --dir frontend test && pnpm --dir frontend build \
  && node frontend/scripts/check-bundle-budget.mjs
bash scripts/verify-local.sh all
```
Budget headroom is the risk (entry ≤128,000 / last 117,387; total ≤307,200 / last 303,053) — re-measure after
F3/F5. Then `qasec`, PR only, 7/7 CI.

## 8. Traceability

| Request | Design | Tasks |
| --- | --- | --- |
| §1 403 on create / switch-tenant | §1 | B1, B6 |
| §2.1 max 10 owned shops | §2 | B3, B4 |
| §2.2 `Trim().ToLowerInvariant()` before validation | §2 | B2 |
| §3 contract | §3 | gate |
| FE §1 slug field | §4 F4 | F4 |
| FE §2 messages + limit UI | §2, F1-F3, F5 | F1-F3, F5 |
| Tests & gates | §6, §7 | B6, F6 |

## Open questions (blocking)

1. Raw production log lines for `switch-tenant` (§1, **UNVERIFIED**) — if they truly read
   `tenant_isolation_violation`, this design is incomplete.
2. Confirm 409 for `shop_limit_reached` (request allowed 403 or 409); 409 avoids a contract regeneration.
3. `MaxShopsPerUser` as a compile-time constant — if it must be per-environment config, say so now (B3 only).
