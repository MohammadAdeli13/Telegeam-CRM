namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// Wire shapes of the campaign and notification-preference endpoints (v0.6.0-contract §8.3, routes 22–29).
/// </summary>
/// <remarks>
/// Requests carry the enum as a string so the client sends <c>"byTag"</c> rather than a magic number, and so an unknown
/// value fails with <c>campaign_audience_invalid</c> instead of silently becoming <c>All</c>. Responses echo the same
/// strings, keeping the contract symmetric.
/// </remarks>
public sealed record CampaignAudienceRequest(string? AudienceType, Guid? FilterTagId, int? InactiveDays);

/// <summary>Composer payload: what to say and to whom. Used by preview, test-send and create alike.</summary>
public sealed record CampaignDraftRequest(
    string? Title,
    string? MessageBody,
    CampaignAudienceRequest? Audience,
    string? CtaType,
    Guid? CtaProductId);

/// <summary>Answer of <c>POST /merchant/campaigns/preview</c> (route 22).</summary>
public sealed record CampaignPreviewDto(
    int TotalMatched,
    int EligibleCount,
    int SkippedOptOutCount,
    int SkippedBlockedCount,
    int RemainingDailyQuota);

/// <summary>Per-status progress of one campaign; drives the history progress bar.</summary>
public sealed record CampaignProgressDto(
    int Pending,
    int Sent,
    int Blocked,
    int Failed,
    int Cancelled,
    int Total);

/// <summary>One campaign as the merchant panel sees it.</summary>
public sealed record CampaignDto(
    Guid Id,
    string Title,
    string MessageBody,
    string AudienceType,
    Guid? FilterTagId,
    int? InactiveDays,
    string CtaType,
    Guid? CtaProductId,
    string Status,
    int TotalMatched,
    int EligibleCount,
    int SkippedOptOutCount,
    int SkippedBlockedCount,
    int SentCount,
    int FailedCount,
    int BlockedCount,
    DateTimeOffset CreatedAtUtc,
    DateTimeOffset? StartedAtUtc,
    DateTimeOffset? CompletedAtUtc,
    CampaignProgressDto? Progress);

/// <summary>Page of campaigns (route 25).</summary>
public sealed record CampaignPageDto(IReadOnlyList<CampaignDto> Items, int Total);

/// <summary>Answer of the two storefront preference routes (routes 28–29).</summary>
public sealed record NotificationPreferenceDto(bool MarketingOptOut);

/// <summary>
/// Body of <c>PATCH /storefront/{shopSlug}/notification-preferences</c> (route 29). A single boolean rather than a
/// nullable pair: the buyer either wants the shop's campaigns or does not, and «no opinion» is not a state the schema has.
/// </summary>
public sealed record NotificationPreferencePatchRequest(bool MarketingOptOut);
