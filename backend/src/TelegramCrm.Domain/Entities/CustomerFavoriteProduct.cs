using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One product a customer saved to their wishlist (v0.6.0 §1). Tenant-owned: the same customer may save
/// the same product id in two shops, and the unique index is
/// <c>(TenantId, UserId, ProductId)</c>.
/// </summary>
public class CustomerFavoriteProduct : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    /// <summary>The authenticated <see cref="User"/> that hearted the product.</summary>
    public Guid UserId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>Save instant; the ordering key of the wishlist.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }

    public Product? Product { get; set; }
}
