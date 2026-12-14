using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// Resolves a campaign audience inside the current tenant and splits it into the four numbers the composer shows
/// (v0.6.0-contract §2.9: <c>TotalMatched = Eligible + SkippedOptOut + SkippedBlocked</c>).
/// </summary>
/// <remarks>
/// The three counts are three <c>COUNT</c>s over the same predicate rather than one materialised list: a shop with 40,000
/// customers must be able to press «پیش‌نمایش» without moving 40,000 rows, and the snapshot only ever needs the eligible
/// ones. Every query inherits the global tenant filter, so no caller can accidentally build a cross-tenant audience.
/// </remarks>
public sealed class CampaignAudienceQuery
{
    private readonly IAppDbContext _db;

    public CampaignAudienceQuery(IAppDbContext db)
    {
        _db = db;
    }

    /// <summary>Counts the audience without loading it. <c>InactiveDays</c> is measured against <paramref name="now"/>.</summary>
    public async Task<CampaignAudienceCounts> CountAsync(
        CampaignAudienceSpec spec,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var query = Apply(_db.Customers.AsNoTracking(), spec, now);

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var optedOut = await query.CountAsync(c => c.MarketingOptOut, cancellationToken).ConfigureAwait(false);
        var blocked = await query
            .CountAsync(c => !c.MarketingOptOut && c.IsBotBlocked, cancellationToken)
            .ConfigureAwait(false);

        return new CampaignAudienceCounts(total, total - optedOut - blocked, optedOut, blocked);
    }

    /// <summary>
    /// Returns at most <paramref name="limit"/> deliverable customers, oldest first so two identical campaigns address the
    /// same people in the same order (a stable snapshot is what makes the unique index a real guard).
    /// </summary>
    public async Task<IReadOnlyList<CampaignRecipientCandidate>> LoadEligibleAsync(
        CampaignAudienceSpec spec,
        DateTimeOffset now,
        int limit,
        CancellationToken cancellationToken)
    {
        var rows = await Apply(_db.Customers.AsNoTracking(), spec, now)
            .Where(c => !c.MarketingOptOut && !c.IsBotBlocked)
            .OrderBy(c => c.CreatedAt)
            .ThenBy(c => c.Id)
            .Take(limit)
            .Select(c => new { c.Id, c.TelegramUserId, c.DisplayName })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows
            .Select(r => new CampaignRecipientCandidate(r.Id, r.TelegramUserId, r.DisplayName))
            .ToList();
    }

    private static IQueryable<Customer> Apply(IQueryable<Customer> query, CampaignAudienceSpec spec, DateTimeOffset now)
    {
        // Telegram user ids are the only address the Bot API accepts; a placeholder row without one is not a person.
        var filtered = query.Where(c => c.TelegramUserId > 0);

        return spec.Audience switch
        {
            CampaignAudience.All => filtered,
            CampaignAudience.ByTag => filtered.Where(c =>
                c.Tags.Any(t => t.TagId == spec.FilterTagId)),
            CampaignAudience.InactiveDays => filtered.Where(c =>
                !c.Orders.Any(o => o.CreatedAt >= now.AddDays(-(spec.InactiveDays ?? 1)))),
            CampaignAudience.PaidBuyers => filtered.Where(c =>
                c.Orders.Any(o => o.PaymentStatus == PaymentStatus.Verified)),
            _ => throw new Domain.Exceptions.DomainException(
                "campaign_audience_invalid", "The campaign audience is not supported."),
        };
    }
}

/// <summary>Normalised audience of one campaign; the service validates it before a query is ever built.</summary>
public sealed record CampaignAudienceSpec(CampaignAudience Audience, Guid? FilterTagId, int? InactiveDays);

/// <summary>The four audience numbers of a preview or a created campaign.</summary>
public sealed record CampaignAudienceCounts(
    int TotalMatched,
    int EligibleCount,
    int SkippedOptOutCount,
    int SkippedBlockedCount);

/// <summary>One deliverable customer: the identity the campaign snapshot freezes.</summary>
public sealed record CampaignRecipientCandidate(Guid CustomerId, long TelegramUserId, string? DisplayName);
