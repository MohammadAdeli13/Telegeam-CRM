namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// Campaign limits from v0.6.0-contract §4.5, bound from the <c>Campaigns</c> configuration section.
/// </summary>
/// <remarks>
/// Every number here is a product promise that the Mini App shows verbatim, so they live in one bound object rather than
/// as literals in the service: the daily cap is quoted in the composer, the recipient cap in the error toast, and the
/// test-send cap in the tooltip. The <em>dispatch</em> rate (18 msg/s) is deliberately not here — it belongs to
/// <c>CampaignRateLimiter</c>, the single place that may know it.
/// </remarks>
public sealed class CampaignOptions
{
    public const string SectionName = "Campaigns";

    /// <summary>Campaigns a shop may create per rolling 24 hours; <c>0</c> disables the cap (never in production).</summary>
    public int MaxCampaignsPer24Hours { get; set; } = 3;

    /// <summary>Recipients one campaign may address; above it the create answers 429 with <c>details.limit=recipients</c>.</summary>
    public int MaxRecipientsPerCampaign { get; set; } = 5_000;

    /// <summary>Test sends per shop per hour; they never consume the daily campaign quota.</summary>
    public int TestSendsPerHour { get; set; } = 5;

    /// <summary>Transport failures after which a recipient is marked <c>Failed</c> with <c>retry_exhausted</c>.</summary>
    public int MaxAttempts { get; set; } = 3;

    /// <summary>Recipients claimed per dispatch round; one per campaign first, so it is also the fairness window.</summary>
    public int DispatchBatchSize { get; set; } = 20;

    /// <summary>Worker tick period. Small enough that a queued campaign starts immediately, large enough to stay quiet while idle.</summary>
    public int TickMilliseconds { get; set; } = 500;

    /// <summary>
    /// Kills the worker for tests and for environments that must not message buyers. The host still resolves the
    /// service, it just returns from <c>ExecuteAsync</c> instead of looping.
    /// </summary>
    public bool EnableDispatchWorker { get; set; } = true;
}
