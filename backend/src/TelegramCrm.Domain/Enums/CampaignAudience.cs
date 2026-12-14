namespace TelegramCrm.Domain.Enums;

/// <summary>
/// Who a campaign is addressed to (v0.6.0-contract §2.9). Persisted as <c>int</c>; the numbers are the contract and must
/// not be renumbered. <see cref="ByTag"/> requires <c>FilterTagId</c> and <see cref="InactiveDays"/> requires a positive
/// <c>InactiveDays</c> — both are enforced by <c>CK_MerchantCampaigns_Audience</c>, not by application code alone.
/// </summary>
public enum CampaignAudience
{
    /// <summary>Every customer of the shop.</summary>
    All = 0,

    /// <summary>Customers carrying one merchant tag.</summary>
    ByTag = 1,

    /// <summary>Customers who have not ordered for at least <c>InactiveDays</c> days (win-back).</summary>
    InactiveDays = 2,

    /// <summary>Customers with at least one paid order (loyalty).</summary>
    PaidBuyers = 3,
}
