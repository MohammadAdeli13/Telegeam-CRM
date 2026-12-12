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

/// <summary>Outbox payload queued by the Telegram webhook for asynchronous reply delivery.</summary>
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
