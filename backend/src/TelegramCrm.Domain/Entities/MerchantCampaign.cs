using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One merchant broadcast with its frozen audience and its live counters (v0.6.0-contract §2.9).
/// </summary>
/// <remarks>
/// <para>
/// The counter columns are a snapshot taken at create time (how many customers the audience matched, how many were
/// skipped for opting out or blocking the bot) plus live delivery counters the dispatch worker maintains. They are
/// computed once and never recomputed: a customer added to the tag tomorrow must not change what this campaign claimed
/// to send to.
/// </para>
/// <para>
/// The message is assembled by <c>CampaignMessageBuilder</c> from <see cref="MessageBody"/> and the constant header, and
/// every substituted value is HTML-encoded there — this entity stores merchant text verbatim.
/// </para>
/// </remarks>
public class MerchantCampaign : Entity, ITenantOwned
{
    /// <summary>Longest accepted title; <c>campaign_body_invalid</c> above it (§6).</summary>
    public const int MaxTitleLength = 120;

    /// <summary>Longest accepted body, measured before substitution (§2.9, §6).</summary>
    public const int MaxBodyLength = 2000;

    /// <summary>Longest accepted <see cref="InactiveDays"/>; the lower bound is 1.</summary>
    public const int MaxInactiveDays = 365;

    public Guid TenantId { get; set; }

    /// <summary>Merchant-facing label, also the first line of the history card.</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>Merchant-authored body with optional <c>{customer_name}</c> / <c>{shop_name}</c> placeholders.</summary>
    public string MessageBody { get; set; } = string.Empty;

    public CampaignAudience AudienceType { get; set; } = CampaignAudience.All;

    /// <summary>Tag of <see cref="CampaignAudience.ByTag"/>; required for that audience, ignored otherwise.</summary>
    public Guid? FilterTagId { get; set; }

    /// <summary>Days of silence for <see cref="CampaignAudience.InactiveDays"/>; 1..365 when present.</summary>
    public int? InactiveDays { get; set; }

    public CampaignCta CtaType { get; set; } = CampaignCta.None;

    /// <summary>Product of <see cref="CampaignCta.Product"/>; required for that CTA, ignored otherwise.</summary>
    public Guid? CtaProductId { get; set; }

    public CampaignStatus Status { get; set; } = CampaignStatus.Queued;

    /// <summary>Size of the raw audience: <c>EligibleCount + SkippedOptOutCount + SkippedBlockedCount</c>.</summary>
    public int TotalMatched { get; set; }

    /// <summary>Customers the worker may message; equals the snapshotted recipient rows.</summary>
    public int EligibleCount { get; set; }

    /// <summary>Customers skipped because they opted out of marketing.</summary>
    public int SkippedOptOutCount { get; set; }

    /// <summary>Customers skipped because the bot cannot reach them any more.</summary>
    public int SkippedBlockedCount { get; set; }

    public int SentCount { get; set; }

    public int FailedCount { get; set; }

    public int BlockedCount { get; set; }

    /// <summary>Merchant user who pressed «ارسال».</summary>
    public Guid CreatedByUserId { get; set; }

    /// <summary>Set by the worker on its first successful claim; null while the campaign is still <see cref="CampaignStatus.Queued"/>.</summary>
    public DateTimeOffset? StartedAtUtc { get; set; }

    /// <summary>Set when the last pending recipient is resolved, or when the merchant cancels.</summary>
    public DateTimeOffset? CompletedAtUtc { get; set; }
}
