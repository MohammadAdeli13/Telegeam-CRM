using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>Membership of a user in a shop. UNIQUE (TenantId, UserId).</summary>
public class TenantMember : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid UserId { get; set; }

    public MemberRole Role { get; set; }

    public string PermissionsJson { get; set; } = "[]";

    /// <summary>
    /// When the staff membership's access lapses (v0.9.0); NULL = no expiry. Owner rows are invariantly
    /// NULL via <c>CK_TenantMembers_OwnerNeverExpires</c>.
    /// </summary>
    public DateTimeOffset? AccessExpiresAtUtc { get; set; }

    public Tenant? Tenant { get; set; }

    public User? User { get; set; }
}
