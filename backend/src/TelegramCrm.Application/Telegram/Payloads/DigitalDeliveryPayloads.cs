namespace TelegramCrm.Application.Telegram.Payloads;

/// <summary>
/// Outbox discriminators owned by the digital-delivery lane (v0.6.0 §7.2). They are declared here rather than in
/// <see cref="OutboxEventTypes"/> so the lane does not have to touch the shared discriminators file — the string values
/// are the contract, and they must not drift.
/// </summary>
public static class DigitalOutboxEvents
{
    /// <summary>A paid order item's secret is claimable; DM the buyer (with the codes, or a download button for a file).</summary>
    public const string Ready = "digital.delivery.ready";

    /// <summary>The pool ran dry before a paid item could be fulfilled; tell the shop so it can restock and retry.</summary>
    public const string OutOfStock = "digital.delivery.out_of_stock";
}

/// <summary>
/// Delivered-secret notification for one order. It carries delivery ids only — the consumer re-reads the row in the
/// payload's own tenant, so code values never travel through the outbox table (§5.4 keeps secrets out of stored logs).
/// </summary>
public sealed record DigitalDeliveryReadyOutboxPayload(
    Guid TenantId,
    Guid OrderId,
    int OrderNumber,
    long CustomerTelegramUserId,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    IReadOnlyList<Guid> DeliveryIds,
    DateTimeOffset OccurredAt);

/// <summary>Seller notice for an all-or-nothing claim that could not be fulfilled.</summary>
public sealed record DigitalDeliveryOutOfStockOutboxPayload(
    Guid TenantId,
    Guid OrderId,
    int OrderNumber,
    Guid ProductId,
    string ProductName,
    int Quantity,
    int FreeCodeCount,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    IReadOnlyList<long> MerchantTelegramUserIds,
    DateTimeOffset OccurredAt);
