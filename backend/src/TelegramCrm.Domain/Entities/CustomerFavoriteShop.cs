using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One shop a customer saved (v0.6.0 §1). Deliberately **not** <see cref="ITenantOwned"/>: ownership is
/// user-level, so the «my shops» list can join many tenants in one query and a tenant deletion can never
/// cascade the user's saved shops away. Reads therefore have to verify <see cref="Tenant.IsActive"/>
/// themselves and the unique index is <c>(UserId, TenantId)</c>.
/// </summary>
public class CustomerFavoriteShop : Entity
{
    /// <summary>The authenticated <see cref="User"/> that saved the shop.</summary>
    public Guid UserId { get; set; }

    /// <summary>The saved shop. Kept as a plain column (no FK) so an inactive/deleted tenant cannot cascade.</summary>
    public Guid TenantId { get; set; }

    /// <summary>Save instant; the «newest first» ordering key.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }
}
