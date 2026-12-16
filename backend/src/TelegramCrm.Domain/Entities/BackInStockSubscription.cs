using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// «خبرم کن موجود شد» — one customer waiting for one product to come back in stock (v0.6.0 §4).
/// </summary>
/// <remarks>
/// The partial unique index <c>UNIQUE NULLS NOT DISTINCT (TenantId, ProductId, VariantId, UserId)
/// WHERE "NotifiedAtUtc" IS NULL</c> is what makes the join idempotent while still allowing the same
/// customer to re-subscribe after being notified. <c>NULLS NOT DISTINCT</c> treats two product-level
/// waits (<see cref="VariantId"/> <c>null</c>) as the same wait, preserving the pre-variant behaviour
/// byte-identically (v0.7.0 §2.7). <see cref="TelegramUserId"/> is denormalised so the outbox consumer
/// can address the message without a second lookup.
/// </remarks>
public class BackInStockSubscription : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>
    /// The variant this customer is waiting for, when the wait is variant-scoped (v0.7.0 §2.7).
    /// <c>null</c> is a product-level wait — today's behaviour, including legacy rows. FK <c>RESTRICT</c>:
    /// <c>SET NULL</c> would silently widen a variant wait to a product wait, so a pending wait blocks
    /// hard-deleting the variant like an order does.
    /// </summary>
    public Guid? VariantId { get; set; }

    /// <summary>The authenticated <see cref="User"/> that asked to be notified.</summary>
    public Guid UserId { get; set; }

    /// <summary>Chat to notify; copied from the authenticated principal at subscribe time.</summary>
    public long TelegramUserId { get; set; }

    /// <summary>Subscribe instant.</summary>
    public DateTimeOffset CreatedAtUtc { get; set; }

    /// <summary>When the back-in-stock message was queued; <c>null</c> while the customer is still waiting.</summary>
    public DateTimeOffset? NotifiedAtUtc { get; set; }

    public Product? Product { get; set; }

    public ProductVariant? Variant { get; set; }
}
