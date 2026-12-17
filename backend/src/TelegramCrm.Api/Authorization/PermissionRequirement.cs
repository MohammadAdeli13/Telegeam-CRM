using Microsoft.AspNetCore.Authorization;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// The one requirement type of the v0.8.0 authorization layer (contract §4.1): a route element that asks for a
/// member-backed permission decision instead of trusting a JWT claim.
/// </summary>
/// <remarks>
/// <para>
/// <see cref="Code"/> is one of the eleven §2.1 catalogue codes, or <c>null</c> for a membership-only route (the
/// <c>merchant-member</c> policy): "this caller has a row in <c>TenantMembers</c> for the token's tenant".
/// </para>
/// <para>
/// <see cref="OwnerOnly"/> asks for <c>Role == MerchantOwner</c>; no code can unlock it (§2.3). A requirement never
/// carries both: owner-only routes carry no code by construction, because a code is a thing a seller can hand out.
/// </para>
/// </remarks>
public sealed class PermissionRequirement : IAuthorizationRequirement
{
    /// <param name="code">A §2.1 catalogue code, or <c>null</c> for a membership-only route.</param>
    /// <param name="ownerOnly">True for the non-delegable owner surface (§2.3).</param>
    public PermissionRequirement(string? code, bool ownerOnly = false)
    {
        if (ownerOnly && code is not null)
        {
            throw new ArgumentException(
                "An owner-only requirement carries no permission code (§2.3).",
                nameof(code));
        }

        Code = code;
        OwnerOnly = ownerOnly;
    }

    /// <summary>The required catalogue code, or <c>null</c> when the route only requires membership.</summary>
    public string? Code { get; }

    /// <summary>True when the route is on the non-delegable <see cref="MemberRole.MerchantOwner"/> surface.</summary>
    public bool OwnerOnly { get; }

    /// <summary>Membership only — any role, whatever the permission array holds.</summary>
    public static PermissionRequirement MemberOnly() => new(null);

    /// <summary>The owner-only requirement of §2.3: <c>Role == MerchantOwner</c>, no code.</summary>
    public static PermissionRequirement OwnerOnlyRequirement() => new(null, ownerOnly: true);
}
