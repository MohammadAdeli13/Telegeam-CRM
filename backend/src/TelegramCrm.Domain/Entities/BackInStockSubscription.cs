using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// «خبرم کن موجود شد» — one customer waiting for one product to come back in stock (v0.6.0 §4).
/// </summary>
/// <remarks>
/// The partial unique index <c>(TenantId, ProductId, UserId) WHERE "NotifiedAtUtc" IS NULL</c> is what makes
/// the join idempotent while still allowing the same customer to re-subscribe after being notified.
/// <see cref="TelegramUserId"/> is denormalised so the outbox consumer can address the message without a
/// second lookup.
/// </remarks>
public class BackInStockSubscription : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>The authenticated <see cref="User"/> that asked to be notified.</summary>
    public Guid UserId { get; set; }

    /// <summary>Chat to notify; copied from the authenticated principal at subscribe time.</summary>
    public long TelegramUserId { get; set; }

    /// <summary>Subscribe instant.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }

    /// <summary>When the back-in-stock message was queued; <c>null</c> while the customer is still waiting.</summary>
    public DateTimeOffset? NotifiedAtUtc { get; set; }

    public Product? Product { get; set; }
}
