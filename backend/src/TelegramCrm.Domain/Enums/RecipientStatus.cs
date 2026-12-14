namespace TelegramCrm.Domain.Enums;

/// <summary>
/// Delivery state of one campaign recipient (v0.6.0-contract §2.10). A recipient only ever leaves
/// <see cref="Pending"/> through the dispatch worker (or the merchant's cancel), so a 429 that releases a claim leaves the
/// row exactly as it was: <see cref="Pending"/>, never <see cref="Failed"/>.
/// </summary>
public enum RecipientStatus
{
    /// <summary>Not sent yet.</summary>
    Pending = 0,

    /// <summary>Telegram accepted the message.</summary>
    Sent = 1,

    /// <summary>The buyer blocked the bot (403 / chat not found); the customer is flagged and never retried.</summary>
    Blocked = 2,

    /// <summary>Gave up after <c>CampaignOptions.MaxAttempts</c> transport failures, or a permanent API rejection.</summary>
    Failed = 3,

    /// <summary>Cancelled by the merchant before it was sent.</summary>
    Cancelled = 4,
}
