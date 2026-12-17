using TelegramCrm.Application.Staff;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// The policy names of the v0.8.0 authorization layer (contract §4.1). Routes never hardcode a prefix or a policy
/// string: a route names <see cref="For"/>, <see cref="OwnerOnly"/> or <see cref="MerchantMember"/> and nothing else.
/// </summary>
public static class PermissionPolicies
{
    /// <summary>Policy for a route that only requires a membership row (the §2.5 <c>member</c> rows).</summary>
    public const string MerchantMember = "merchant-member";

    /// <summary>Policy for the non-delegable owner surface (§2.3). No code can pass it.</summary>
    public const string OwnerOnly = "owner-only";

    /// <summary>The prefix every catalogue-code policy carries, e.g. <c>perm:orders.read</c>.</summary>
    public const string CodePrefix = "perm:";

    /// <summary>The policy name of one catalogue code — <c>perm:&lt;code&gt;</c>.</summary>
    public static string For(string code) => string.Concat(CodePrefix, code);

    /// <summary>
    /// Every policy name this layer registers, in catalogue order, so the startup assertion and the registration loop
    /// cannot drift apart.
    /// </summary>
    public static IReadOnlyList<string> All { get; } =
    [
        .. PermissionCatalog.All.Select(For),
        OwnerOnly,
        MerchantMember,
    ];
}
