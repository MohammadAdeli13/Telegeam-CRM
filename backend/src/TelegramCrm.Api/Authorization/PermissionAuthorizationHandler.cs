using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Staff;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Auth;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// Evaluates one <see cref="PermissionRequirement"/> against the caller's <c>TenantMembers</c> row
/// (v0.8.0-contract §4.1). The row is the authority; the <c>role</c> and <c>permissions</c> claims are client-side
/// rendering hints and are never read here.
/// </summary>
/// <remarks>
/// <para>
/// Failure plumbing, one mechanism: this handler never writes a response and never throws. A denial records a
/// <see cref="PermissionDenial"/> under <see cref="DenialItemKey"/> on <see cref="HttpContext.Items"/> and leaves the
/// requirement unmet; <c>ExceptionHandlingMiddleware</c> (lane B3) reads that key and writes the deterministic §4.4 body.
/// A successful membership read records a <see cref="PermissionGrant"/> under <see cref="GrantItemKey"/>, which is how
/// the field-level owner guard learns the caller's role without a second query.
/// </para>
/// <para>
/// Registered scoped, because it depends on the scoped <see cref="IAppDbContext"/>: a singleton would serve one
/// request's membership to the next and resurrect a revoked row (§4.1's failure mode).
/// </para>
/// </remarks>
public sealed class PermissionAuthorizationHandler : AuthorizationHandler<PermissionRequirement>
{
    /// <summary>Items key carrying the <see cref="PermissionDenial"/> of a failed evaluation.</summary>
    public const string DenialItemKey = "telegramcrm.permission_denial";

    /// <summary>Items key carrying the <see cref="PermissionGrant"/> of a successful membership read.</summary>
    public const string GrantItemKey = "telegramcrm.permission_grant";

    /// <summary>
    /// <c>JwtRegisteredClaimNames.Sub</c> spelled out, so this assembly needs no JWT package of its own.
    /// <c>MapInboundClaims</c> is off (<c>AuthenticationSetup</c>), so the claim arrives as a bare <c>sub</c>.
    /// </summary>
    private const string _subClaim = "sub";

    private readonly IAppDbContext _db;
    private readonly IHttpContextAccessor _accessor;
    private readonly IClock _clock;

    public PermissionAuthorizationHandler(IAppDbContext db, IHttpContextAccessor accessor, IClock clock)
    {
        _db = db;
        _accessor = accessor;
        _clock = clock;
    }

    protected override async Task HandleRequirementAsync(
        AuthorizationHandlerContext context,
        PermissionRequirement requirement)
    {
        var httpContext = _accessor.HttpContext;

        // Claims are the *identity* input only (who is asking, for which tenant); the authority is the row below.
        var sub = context.User.FindFirst(_subClaim)?.Value;
        var tenantClaim = context.User.FindFirst(JwtTokenService.TenantIdClaim)?.Value;

        if (!Guid.TryParse(sub, out var userId)
            || !Guid.TryParse(tenantClaim, out var tenantId)
            || tenantId == Guid.Empty)
        {
            // A merchant route with no tenant claim has nothing to authorize against (§4.1, 403 not_a_tenant_member).
            Deny(context, httpContext, requirement, "not_a_tenant_member");
            return;
        }

        // Exactly one indexed single-row read, by the *claim's* tenant — never through HttpTenantContext, because
        // §4.2 deliberately sets a scoped override on another route and the override must not steer this lookup.
        var cancellationToken = httpContext?.RequestAborted ?? CancellationToken.None;
        var membership = await _db.TenantMembers
            .AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.UserId == userId)
            .Select(m => new MembershipRow(m.Role, m.PermissionsJson))
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (membership is null)
        {
            Deny(context, httpContext, requirement, "not_a_tenant_member");
            return;
        }

        // §2.4 step 2: a staff member whose access window has elapsed is refused with staff_access_expired.
        // This is checked before any role-based or permission-based decision, so an expired staff member
        // cannot reach any merchant route (including switch-tenant and shop listing).
        var memberRow = await _db.TenantMembers
            .AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.UserId == userId)
            .Select(m => new { m.AccessExpiresAtUtc })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (memberRow is not null && memberRow.AccessExpiresAtUtc is not null && memberRow.AccessExpiresAtUtc <= _clock.UtcNow)
        {
            Deny(context, httpContext, requirement, "staff_access_expired");
            return;
        }

        // §2.4 step 3: the owner's authority is implicit, PermissionsJson is not read, so no empty grant can lock a
        // shop's own owner out of his shop.
        if (membership.Role == MemberRole.MerchantOwner)
        {
            Allow(context, httpContext, requirement, membership.Role);
            return;
        }

        // §2.4 step 4: staff. Owner-only is never delegable, whatever the effective set holds.
        if (requirement.OwnerOnly)
        {
            Deny(context, httpContext, requirement, "permission_denied");
            return;
        }

        // "merchant-member": the row above is the whole requirement.
        if (requirement.Code is null)
        {
            Allow(context, httpContext, requirement, membership.Role);
            return;
        }

        // The effective set is the stored array filtered against the §2.1 catalogue: an unknown code is ignored, which
        // means denied. A malformed or empty array denies and never throws.
        var effective = PermissionCatalog.Normalize(ParseCodes(membership.PermissionsJson));
        if (effective.Contains(requirement.Code, StringComparer.Ordinal))
        {
            Allow(context, httpContext, requirement, membership.Role);
            return;
        }

        Deny(context, httpContext, requirement, "permission_denied");
    }

    /// <summary>Deserializes the stored code array; any malformed content is an empty grant, never an exception.</summary>
    private static string[] ParseCodes(string? permissionsJson)
    {
        if (string.IsNullOrWhiteSpace(permissionsJson))
        {
            return Array.Empty<string>();
        }

        try
        {
            return JsonSerializer.Deserialize<string[]>(permissionsJson) ?? Array.Empty<string>();
        }
        catch (JsonException)
        {
            return Array.Empty<string>();
        }
        catch (NotSupportedException)
        {
            return Array.Empty<string>();
        }
    }

    private static void Allow(
        AuthorizationHandlerContext context,
        HttpContext? httpContext,
        PermissionRequirement requirement,
        MemberRole role)
    {
        if (httpContext is not null)
        {
            httpContext.Items[GrantItemKey] = new PermissionGrant(role);
        }

        context.Succeed(requirement);
    }

    private static void Deny(
        AuthorizationHandlerContext context,
        HttpContext? httpContext,
        PermissionRequirement requirement,
        string code)
    {
        if (httpContext is not null)
        {
            // The record's own `Required` projection turns the requirement into details.required, so the wire code —
            // not the missing permission — is what belongs in this slot (§4.4).
            httpContext.Items[DenialItemKey] = new PermissionDenial(code, requirement);
        }

        context.Fail();
    }

    /// <summary>The projection of one membership row: the only two columns the decision needs.</summary>
    private sealed record MembershipRow(MemberRole Role, string PermissionsJson);
}

/// <summary>
/// A failed permission evaluation, exposed on <see cref="HttpContext.Items"/> so the error middleware can answer the
/// deterministic §4.4 body without this handler writing a response.
/// </summary>
/// <param name="Code">Wire code: <c>not_a_tenant_member</c> or <c>permission_denied</c>.</param>
/// <param name="Requirement">The requirement that failed.</param>
public sealed record PermissionDenial(string Code, PermissionRequirement Requirement)
{
    /// <summary>
    /// The <c>details.required</c> value: the missing catalogue code, or <c>owner</c> for an owner-only route.
    /// <c>null</c> for <c>not_a_tenant_member</c>, which carries no details (§4.4).
    /// </summary>
    public string? Required { get; } = Code == "permission_denied"
        ? Requirement.OwnerOnly ? "owner" : Requirement.Code
        : null;
}

/// <summary>
/// A successful membership read, exposed on <see cref="HttpContext.Items"/> so the field-level owner guard
/// (<see cref="OwnerOnlyPayloadGuardMiddleware"/>) can decide without a second <c>TenantMembers</c> query.
/// </summary>
public sealed record PermissionGrant(MemberRole Role);
