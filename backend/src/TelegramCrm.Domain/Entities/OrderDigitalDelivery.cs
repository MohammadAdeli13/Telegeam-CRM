using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Delivery record for one paid order item's digital goods (v0.6.0 §2.8). Exactly one row per order item — the unique
/// index <c>UX_OrderDigitalDeliveries_TenantOrderItem</c> is the idempotency guard, so a double dispatch cannot claim a
/// second code or write a second delivery.
/// </summary>
/// <remarks>
/// <see cref="DeliveredItemsJson"/> holds the buyer's secret once <see cref="Status"/> is
/// <see cref="DigitalDeliveryStatus.Delivered"/>: <c>[{"index":1,"value":"…"}]</c> for a code pool, one item for static
/// content and <c>[]</c> for a file asset (the file is reachable only through a short-lived download token).
/// <see cref="FileStoragePath"/> never leaves the server.
/// </remarks>
public class OrderDigitalDelivery : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public Guid OrderId { get; set; }

    public Guid OrderItemId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>Variant the delivered item came from; NULL = product-level delivery (v0.9.0).</summary>
    public Guid? VariantId { get; set; }

    public DigitalDeliveryType DeliveryType { get; set; }

    public DigitalDeliveryStatus Status { get; set; } = DigitalDeliveryStatus.Pending;

    /// <summary>Frozen copy of the delivered items, so a later pool edit/cancel cannot change what the buyer saw.</summary>
    public string DeliveredItemsJson { get; set; } = "[]";

    /// <summary>Snapshot of the merchant's delivery note at delivery time.</summary>
    public string? DeliveryNoteSnapshot { get; set; }

    public string? FileStoragePath { get; set; }

    public string? FileName { get; set; }

    /// <summary>Canonical content type of the stored file, snapshotted so a rotated config cannot change a delivered file's type.</summary>
    public string? FileContentType { get; set; }

    public int AttemptCount { get; set; }

    public DateTimeOffset? LastAttemptAtUtc { get; set; }

    public DateTimeOffset? DeliveredAtUtc { get; set; }

    /// <summary>Machine-readable reason for <see cref="DigitalDeliveryStatus.OutOfStock"/> / <see cref="DigitalDeliveryStatus.Failed"/>.</summary>
    public string? FailureReason { get; set; }

    public Order? Order { get; set; }

    /// <summary>Variant the delivered item came from; NULL for product-level deliveries (v0.9.0).</summary>
    public ProductVariant? Variant { get; set; }
}
