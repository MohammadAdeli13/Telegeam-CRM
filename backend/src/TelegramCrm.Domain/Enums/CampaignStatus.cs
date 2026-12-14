namespace TelegramCrm.Domain.Enums;

/// <summary>
/// Lifecycle of one broadcast (v0.6.0-contract §2.9). <see cref="Queued"/> is the only state a
/// <c>POST /merchant/campaigns</c> produces; the dispatch worker moves it to <see cref="Sending"/> on its first tick and
/// closes it with <see cref="Completed"/> — or leaves it <see cref="Cancelled"/> when the merchant stops it.
/// </summary>
public enum CampaignStatus
{
    /// <summary>Recipients are snapshotted and nothing has been sent.</summary>
    Queued = 0,

    /// <summary>The worker has claimed at least one recipient.</summary>
    Sending = 1,

    /// <summary>No <see cref="RecipientStatus.Pending"/> recipient is left.</summary>
    Completed = 2,

    /// <summary>Stopped by the merchant; remaining pending recipients were cancelled.</summary>
    Cancelled = 3,

    /// <summary>Reserved for a campaign that can never make progress; the dispatch worker never writes it today.</summary>
    Failed = 4,
}
