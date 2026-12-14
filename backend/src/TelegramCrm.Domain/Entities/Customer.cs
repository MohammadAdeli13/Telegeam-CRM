using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>A shop's customer. UNIQUE (TenantId, TelegramUserId).</summary>
public class Customer : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public long TelegramUserId { get; set; }

    public string? TelegramUsername { get; set; }

    public string? DisplayName { get; set; }

    public string? Phone { get; set; }

    public string? Notes { get; set; }

    /// <summary>
    /// Buyer said «stop» to marketing messages (v0.6.0-contract §2.11). Set from the one-tap opt-out button or the
    /// storefront switch; order/status notifications are unaffected, only campaigns skip this customer.
    /// </summary>
    public bool MarketingOptOut { get; set; }

    /// <summary>When <see cref="MarketingOptOut"/> last became <c>true</c>; kept for support cases.</summary>
    public DateTimeOffset? MarketingOptOutAtUtc { get; set; }

    /// <summary>
    /// Telegram told us the bot can no longer reach this buyer (403 / chat not found). Cleared by the next successful
    /// order placement, which is the only trustworthy sign the buyer is back (§2.11 reset rule).
    /// </summary>
    public bool IsBotBlocked { get; set; }

    public ICollection<CustomerTag> Tags { get; set; } = new List<CustomerTag>();

    public ICollection<CustomerAddress> Addresses { get; set; } = new List<CustomerAddress>();

    public ICollection<Order> Orders { get; set; } = new List<Order>();
}
