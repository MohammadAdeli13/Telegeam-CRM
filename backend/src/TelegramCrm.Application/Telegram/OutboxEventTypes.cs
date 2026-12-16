using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Telegram;

/// <summary>Well-known <c>OutboxMessage.Type</c> discriminators and their JSON payloads.</summary>
public static class OutboxEventTypes
{
    public const string OrderPlaced = "order.placed";
    public const string OrderStatusChanged = "order.status_changed";
    public const string OrderReceiptSubmitted = "order.receipt_submitted";
    public const string OrderPaymentReviewed = "order.payment_reviewed";
    public const string OrderPaymentReminder = "order.payment_reminder";
    public const string BotReply = "bot.reply";

    /// <summary>Payload written when a channel post is accepted; the consumer finalises the draft.</summary>
    public const string ChannelIngest = "channel.ingest";

    /// <summary>Publish one product to the linked channel (v0.4.0-contract §5.2).</summary>
    public const string ChannelPostPublish = "channel.post.publish";

    /// <summary>Re-write the caption of an already published product post (v0.4.0-contract §5.2).</summary>
    public const string ChannelPostUpdate = "channel.post.update";

    /// <summary>Tell one waiting customer that a product went 0 → &gt;0 in stock (v0.6.0-contract §8.1, AC-13).</summary>
    public const string BackInStockAvailable = "back_in_stock.notify";

    /// <summary>Tell the shop that an active product crossed its low-stock threshold (contract §7.3, AC-14).</summary>
    public const string LowStockAlert = "low_stock.alert";

    /// <summary>Tell the shop that an active product ran out of stock (contract §7.3, AC-14).</summary>
    public const string OutOfStockAlert = "out_of_stock.alert";
}

/// <summary>Outbox payload written when a customer places a new order.</summary>
public sealed record OrderPlacedOutboxPayload(
    Guid OrderId,
    int OrderNumber,
    Guid TenantId,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    string Currency,
    decimal TotalAmount,
    int ItemCount,
    long CustomerTelegramUserId,
    string? CustomerDisplayName,
    IReadOnlyList<long> MerchantTelegramUserIds,
    string? ShippingMethodName,
    string PaymentMethod,
    DateTimeOffset OccurredAt);

/// <summary>Outbox payload written on every order status transition (contract v1.2 §3.5).</summary>
public sealed record OrderStatusChangedOutboxPayload(
    Guid OrderId,
    int OrderNumber,
    Guid TenantId,
    string ShopName,
    string ShopLanguage,
    string Currency,
    decimal TotalAmount,
    string FromStatus,
    string ToStatus,
    long CustomerTelegramUserId,
    Guid? ActorUserId,
    string? ActorRole,
    string? Reason,
    string? CarrierName,
    string? TrackingCode,
    DateTimeOffset OccurredAt);

/// <summary>Outbox payload written when a customer uploads a card-to-card payment receipt.</summary>
public sealed record OrderReceiptSubmittedOutboxPayload(
    Guid OrderId,
    int OrderNumber,
    Guid TenantId,
    string ShopName,
    string ShopLanguage,
    string Currency,
    decimal TotalAmount,
    string? CustomerDisplayName,
    IReadOnlyList<long> MerchantTelegramUserIds,
    DateTimeOffset OccurredAt);

/// <summary>Outbox payload written when a merchant approves or rejects a payment receipt.</summary>
public sealed record OrderPaymentReviewedOutboxPayload(
    Guid OrderId,
    int OrderNumber,
    Guid TenantId,
    string ShopName,
    string ShopLanguage,
    long CustomerTelegramUserId,
    bool Approved,
    bool AutoConfirmed,
    string? Reason,
    DateTimeOffset OccurredAt);

/// <summary>
/// Outbox payload queued once per order when its receipt deadline enters the reminder window (W1). Delivered by
/// <c>OutboxProcessor</c> as a plain-text DM with an «ارسال فیش» Web App button when the shop link is buildable.
/// </summary>
public sealed record OrderPaymentReminderOutboxPayload(
    Guid OrderId,
    int OrderNumber,
    Guid TenantId,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    string Currency,
    decimal TotalAmount,
    DateTimeOffset PaymentExpiresAt,
    long CustomerTelegramUserId,
    DateTimeOffset OccurredAt);

/// <summary>
/// Outbox payload queued by the Telegram webhook for asynchronous reply delivery.
/// <para>
/// <c>WebAppUrl</c> is the target of the reply's single inline button (a <c>https://t.me/{bot}/{short}?startapp=…</c>
/// Mini App deep link or any <c>https</c> link) and is sent as a <c>url</c> button, never <c>web_app</c> (v0.6.2 §1).
/// The member name is kept verbatim because it is a <em>persisted</em> payload key: renaming it would silently drop the
/// link from every row already queued in <c>OutboxMessages</c>.
/// </para>
/// </summary>
public sealed record BotReplyOutboxPayload(
    long ChatId,
    string Text,
    string? ButtonText,
    string? WebAppUrl);

/// <summary>
/// Outbox payload of a product publish (v0.4.0-contract §5.2). <paramref name="Revision"/> is
/// <c>Products.ChannelRevision</c> at queue time; the worker publishes the product as it reads it and stores this
/// revision as the post's <c>PublishedRevision</c>.
/// </summary>
public sealed record ChannelPostPublishOutboxPayload(Guid ProductId, long Revision);

/// <summary>
/// Outbox payload of a caption update (v0.4.0-contract §5.2). <paramref name="CaptionHash"/> lets the worker drop
/// an event whose content is already live before it makes any Bot API call.
/// </summary>
public sealed record ChannelPostUpdateOutboxPayload(Guid ProductId, long Revision, string CaptionHash);

/// <summary>
/// Outbox payload of one «موجود شد» reminder (v0.6.0 §4). Queued once per waiting customer inside the same
/// transaction as the 0 → &gt;0 stock write, so the message can never announce stock that did not persist.
/// </summary>
public sealed record BackInStockAvailableOutboxPayload(
    Guid ProductId,
    Guid TenantId,
    string ProductName,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    string Currency,
    decimal Price,
    long CustomerTelegramUserId,
    // Optional so a row queued by a previous deployment still deserializes: the dispatcher falls back to a
    // greeting without a name, exactly like the order-placed reminder does.
    string? CustomerDisplayName,
    DateTimeOffset OccurredAt,
    Guid SubscriptionId = default,
    // v0.7.0 §2.8: the label of the variant the customer waited on; null for a product-level wait. Omitted
    // from the JSON when null (like every optional trailing field here), so rows queued before variants — and
    // product-level rows after — stay byte-identical to the pre-variant shape.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VariantLabel = null);

/// <summary>
/// Outbox payload of a low-stock / out-of-stock seller alert (v0.6.0 §4). Both levels share one shape;
/// <paramref name="Stock"/> is the stock after the change and <paramref name="BackInStockWaiterCount"/> the number
/// of customers still waiting, which is exactly what the shop needs to decide between «reorder» and «push it».
/// </summary>
public sealed record StockAlertOutboxPayload(
    Guid ProductId,
    Guid TenantId,
    string ProductName,
    string ShopName,
    string ShopSlug,
    string ShopLanguage,
    int Stock,
    int Threshold,
    int BackInStockWaiterCount,
    bool IsOutOfStock,
    IReadOnlyList<long> MerchantTelegramUserIds,
    DateTimeOffset OccurredAt,
    // v0.7.0 §2.8: the label of the variant whose stock crossed the line; null for a product-level alert.
    // Omitted from the JSON when null so legacy and product-level rows stay byte-identical.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VariantLabel = null);

