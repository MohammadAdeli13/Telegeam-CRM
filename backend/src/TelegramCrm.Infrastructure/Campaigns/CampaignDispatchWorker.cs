using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.Infrastructure.Campaigns;

/// <summary>
/// The only thing in the product that sends marketing messages (v0.6.0-contract §4.1).
/// </summary>
/// <remarks>
/// <para>
/// <b>Why this is not an outbox consumer.</b> The outbox exists for messages a buyer is waiting for — an order
/// confirmation must not sit behind 5,000 ads, and a marketing message must not inherit the outbox's retry ladder (1 s →
/// 10 min → <c>failed</c>) where a single 429 would burn a recipient's whole budget. Two transports, two failure models.
/// </para>
/// <para>
/// <b>Fairness.</b> Every claim takes at most one recipient per campaign (the <c>DISTINCT ON ("CampaignId")</c> head),
/// so five campaigns of 5,000 recipients each interleave instead of one shop draining the global 18 msg/s for half an
/// hour while the others stare at a progress bar that has not moved.
/// </para>
/// <para>
/// <b>Nothing is ever lost.</b> A recipient is marked only <em>after</em> the Bot API accepted the message. A 429 pauses
/// the worker, the claimed row is released back to <c>Pending</c> and the next tick retries it — uncounted, exactly as
/// if the claim never happened.
/// </para>
/// <para>
/// <b>Nothing is ever sent twice.</b> The claim is a single <c>UPDATE ... RETURNING</c> that stamps
/// <see cref="MerchantCampaignRecipient.ClaimedAtUtc"/>, so a row can only be leased by one worker tick at a time: two
/// replicas (or one replica overlapping its own ticks after a long send) cannot both read the same <c>Pending</c> row.
/// A lease older than <see cref="LeaseWindow"/> is reclaimable, so a worker that died mid-send cannot strand a buyer.
/// </para>
/// </remarks>
public sealed partial class CampaignDispatchWorker : BackgroundService
{
    /// <summary>
    /// How long a claim is exclusive. Longer than any single Bot API call (the sender times out well inside it), short
    /// enough that a crashed replica costs one buyer two minutes instead of forever. Expiry is the crash backstop; the
    /// normal paths release the lease explicitly.
    /// </summary>
    public static readonly TimeSpan LeaseWindow = TimeSpan.FromSeconds(120);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly CampaignRateLimiter _limiter;
    private readonly CampaignOptions _options;
    private readonly ILogger<CampaignDispatchWorker> _logger;

    public CampaignDispatchWorker(
        IServiceScopeFactory scopeFactory,
        CampaignRateLimiter limiter,
        IOptions<CampaignOptions> options,
        ILogger<CampaignDispatchWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _limiter = limiter;
        _options = options.Value;
        _logger = logger;
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_options.EnableDispatchWorker)
        {
            LogWorkerDisabled();
            return;
        }

        var tick = TimeSpan.FromMilliseconds(Math.Clamp(_options.TickMilliseconds, 50, 30_000));
        using var timer = new PeriodicTimer(tick);

        LogWorkerStarted(_options.DispatchBatchSize, CampaignRateLimiter.MaxMessagesPerSecond);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await DispatchOnceAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception exception)
            {
                // A tick must never take the worker down: the next one retries the same pending recipients.
                LogTickFailed(exception);
            }

            try
            {
                if (!await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
                {
                    break;
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    /// <summary>
    /// One dispatch round: claim, send, mark. Returns how many messages Telegram accepted; exposed so tests can drive a
    /// single deterministic tick instead of waiting for a timer.
    /// </summary>
    public async Task<int> DispatchOnceAsync(CancellationToken cancellationToken = default)
    {
        if (_limiter.IsPaused(out var pausedFor))
        {
            LogPaused(pausedFor);
            return 0;
        }

        using var scope = _scopeFactory.CreateScope();
        var services = scope.ServiceProvider;
        var db = services.GetRequiredService<CrmDbContext>();
        var sender = services.GetRequiredService<ITelegramBotSender>();
        var clock = services.GetRequiredService<IClock>();
        var messages = services.GetRequiredService<CampaignMessageBuilder>();

        // One timestamp for the whole batch: it is both the lease the claim stamps and the ownership marker the release
        // matches, so this tick can only ever clear leases it took itself.
        var leaseAt = clock.UtcNow;
        var claims = await ClaimAsync(db, leaseAt, cancellationToken).ConfigureAwait(false);
        if (claims.Count == 0)
        {
            return 0;
        }

        var sent = 0;
        var touched = new HashSet<Guid>();
        var shops = new Dictionary<Guid, CampaignShopSnapshot>();
        var campaigns = new Dictionary<Guid, MerchantCampaign>();

        // Leases this tick still holds. Every path that clears the lease itself (sent, blocked, failed, retried) drops
        // the id here; whatever is left when the tick ends is handed back in the finally block.
        var leased = claims.Select(claim => claim.Id).ToHashSet();

        try
        {
            foreach (var claim in claims)
            {
                if (cancellationToken.IsCancellationRequested)
                {
                    break;
                }

                if (!_limiter.TryAcquire())
                {
                    // Budget exhausted for this window (or a pause started meanwhile). The remaining claimants are still
                    // Pending and the next tick picks them up in the same fair order — but only after this tick hands
                    // their leases back, below.
                    break;
                }

                if (!campaigns.TryGetValue(claim.CampaignId, out var campaign))
                {
                    var loaded = await db.MerchantCampaigns
                        .IgnoreQueryFilters()
                        .AsNoTracking()
                        .FirstOrDefaultAsync(c => c.Id == claim.CampaignId, cancellationToken)
                        .ConfigureAwait(false);

                    if (loaded is null)
                    {
                        // Recipients are cascade-deleted with their campaign; nothing to send if the header vanished.
                        // The lease is released by the finally block.
                        continue;
                    }

                    campaigns[claim.CampaignId] = campaign = loaded;
                }

                if (!shops.TryGetValue(claim.TenantId, out var shop))
                {
                    var tenant = await db.Tenants
                        .IgnoreQueryFilters()
                        .AsNoTracking()
                        .FirstOrDefaultAsync(t => t.Id == claim.TenantId, cancellationToken)
                        .ConfigureAwait(false);

                    if (tenant is null)
                    {
                        continue;
                    }

                    shops[claim.TenantId] = shop = new CampaignShopSnapshot(
                        tenant.Id,
                        tenant.Slug,
                        tenant.Name,
                        tenant.DefaultLanguage);
                }

                await MarkStartedAsync(db, campaign, clock.UtcNow, cancellationToken).ConfigureAwait(false);

                var message = messages.Build(
                    campaign.MessageBody,
                    campaign.CtaType,
                    campaign.CtaProductId,
                    shop,
                    claim.CustomerName);

                touched.Add(campaign.Id);

                var outcome = await SendAndMarkAsync(
                        db,
                        sender,
                        clock,
                        claim,
                        message,
                        cancellationToken)
                    .ConfigureAwait(false);

                if (outcome == DispatchOutcome.Sent)
                {
                    sent++;
                }

                if (outcome == DispatchOutcome.Paused)
                {
                    // The rate-limited row was not marked and still holds its lease; the finally block releases it.
                    break;
                }

                leased.Remove(claim.Id);
            }
        }
        finally
        {
            // A lease must never outlive the tick that took it. The token is deliberately not passed: this runs on the
            // shutdown path too, and a recipient left leased for 120 s would be invisible to the replica that replaces
            // this one. Only rows this tick leased (same timestamp) are cleared, so a release can never steal a lease
            // another worker has since taken.
            await ReleaseLeasesAsync(db, claims, leased, leaseAt).ConfigureAwait(false);
        }

        await CompleteFinishedAsync(db, touched, clock.UtcNow, cancellationToken).ConfigureAwait(false);

        if (sent > 0)
        {
            LogDelivered(sent, _limiter.CountInCurrentWindow);
        }

        return sent;
    }

    /// <summary>
    /// Claims one recipient per campaign and <b>leases</b> it in the same statement (contract §4.3, v0.6.0 defect F4).
    /// The <c>UPDATE ... RETURNING</c> is what makes the claim exclusive: two replicas cannot both see the same
    /// <c>Pending</c> row, because the first one stamps <c>ClaimedAtUtc</c> before it commits anything. There is no
    /// transaction bracket around a read any more — the statement is already atomic, and no lock is held across the Bot
    /// API call that follows.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>FOR UPDATE OF r SKIP LOCKED</c> keeps a second replica from waiting behind this one's rows: it takes a
    /// different recipient instead of stalling, and the fair <c>DISTINCT ON ("CampaignId")</c> head still gives every
    /// active shop a turn before any shop gets a second one.
    /// </para>
    /// <para>
    /// A lease younger than <see cref="LeaseWindow"/> is untouchable; an older one is reclaimable, which is the only
    /// reason a worker that crashed between the send and the mark does not strand that buyer forever.
    /// </para>
    /// </remarks>
    private async Task<IReadOnlyList<CampaignClaimRow>> ClaimAsync(
        CrmDbContext db,
        DateTimeOffset leaseAt,
        CancellationToken cancellationToken)
    {
        var batch = Math.Clamp(_options.DispatchBatchSize, 1, 200);
        var leaseExpiry = leaseAt - LeaseWindow;

        return await db.Database
            .SqlQueryRaw<CampaignClaimRow>(
                """
                WITH head AS (
                    SELECT DISTINCT ON (r."CampaignId") r."CampaignId"
                    FROM "MerchantCampaignRecipients" r
                    WHERE r."Status" = 0
                      AND r."SentAtUtc" IS NULL
                      AND (r."ClaimedAtUtc" IS NULL OR r."ClaimedAtUtc" < {1})
                    ORDER BY r."CampaignId", r."Id"
                    LIMIT {0}
                ), queued AS (
                    -- Turn 1 of every active campaign, then turn 2 of every campaign that still has one: a shop with a
                    -- huge queue can never take a second slot before its neighbours have had their first.
                    SELECT r."Id", ROW_NUMBER() OVER (PARTITION BY r."CampaignId" ORDER BY r."Id") AS "Turn"
                    FROM "MerchantCampaignRecipients" r
                    JOIN head ON head."CampaignId" = r."CampaignId"
                    WHERE r."Status" = 0
                      AND r."SentAtUtc" IS NULL
                      AND (r."ClaimedAtUtc" IS NULL OR r."ClaimedAtUtc" < {1})
                ), candidates AS (
                    SELECT q."Id", q."Turn", r."CampaignId"
                    FROM queued q
                    JOIN "MerchantCampaignRecipients" r ON r."Id" = q."Id"
                    ORDER BY q."Turn", r."CampaignId", q."Id"
                    LIMIT {0}
                    FOR UPDATE OF r SKIP LOCKED
                ), claimed AS (
                    -- The lease itself. Re-checking the lease predicate here as well as in `candidates` is what makes the
                    -- statement correct even if a competing tick commits between the two CTEs.
                    UPDATE "MerchantCampaignRecipients" r
                    SET "ClaimedAtUtc" = {2}, "UpdatedAt" = {2}
                    FROM candidates x
                    WHERE r."Id" = x."Id"
                      AND r."Status" = 0
                      AND r."SentAtUtc" IS NULL
                      AND (r."ClaimedAtUtc" IS NULL OR r."ClaimedAtUtc" < {1})
                    RETURNING r."Id", r."CampaignId", r."TenantId", r."TelegramUserId", r."CustomerId",
                              r."AttemptCount", x."Turn"
                )
                SELECT c."Id", c."CampaignId", c."TenantId", c."TelegramUserId", c."CustomerId", c."AttemptCount",
                       cu."DisplayName" AS "CustomerName"
                FROM claimed c
                LEFT JOIN "Customers" cu ON cu."Id" = c."CustomerId"
                ORDER BY c."Turn", c."CampaignId", c."Id"
                """,
                batch,
                leaseExpiry,
                leaseAt)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Hands back the leases this tick took but could not resolve (a 429, an exhausted second, a shutdown), so the next
    /// tick — or the other replica — retries the row immediately instead of waiting for <see cref="LeaseWindow"/>.
    /// </summary>
    /// <remarks>
    /// Only rows still carrying <em>this tick's</em> timestamp are cleared. If the lease already expired and another
    /// worker re-leased the row, the timestamp no longer matches and the other worker keeps it: a release can never
    /// steal a live claim (which would reintroduce the double send this exists to prevent).
    /// </remarks>
    private static async Task ReleaseLeasesAsync(
        CrmDbContext db,
        IReadOnlyList<CampaignClaimRow> claims,
        HashSet<Guid> leased,
        DateTimeOffset leaseAt)
    {
        if (leased.Count == 0)
        {
            return;
        }

        var ids = claims.Where(claim => leased.Contains(claim.Id)).Select(claim => claim.Id).ToArray();
        var tenantIds = claims
            .Where(claim => leased.Contains(claim.Id))
            .Select(claim => claim.TenantId)
            .Distinct()
            .ToArray();

        await db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => ids.Contains(r.Id)
                        && tenantIds.Contains(r.TenantId)
                        && r.Status == RecipientStatus.Pending
                        && r.ClaimedAtUtc == leaseAt)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(r => r.ClaimedAtUtc, (DateTimeOffset?)null)
                    .SetProperty(r => r.UpdatedAt, leaseAt),
                CancellationToken.None)
            .ConfigureAwait(false);
    }

    /// <summary>Moves a queued campaign to <c>Sending</c> and stamps <c>StartedAtUtc</c> on the first claimed recipient.</summary>
    private static async Task MarkStartedAsync(
        CrmDbContext db,
        MerchantCampaign campaign,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        if (campaign.Status != CampaignStatus.Queued)
        {
            return;
        }

        var updated = await db.MerchantCampaigns
            .IgnoreQueryFilters()
            .Where(c => c.Id == campaign.Id && c.Status == CampaignStatus.Queued)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(c => c.Status, CampaignStatus.Sending)
                    .SetProperty(c => c.StartedAtUtc, now)
                    .SetProperty(c => c.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        if (updated > 0)
        {
            campaign.Status = CampaignStatus.Sending;
            campaign.StartedAtUtc = now;
        }
    }

    private async Task<DispatchOutcome> SendAndMarkAsync(
        CrmDbContext db,
        ITelegramBotSender sender,
        IClock clock,
        CampaignClaimRow claim,
        CampaignMessage message,
        CancellationToken cancellationToken)
    {
        try
        {
            await sender
                .SendMessageWithMarkupAsync(claim.TelegramUserId, message.Html, message.ReplyMarkupJson, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (TelegramRateLimitException exception)
        {
            // Contract §4.4: pause the whole worker for the Bot API's own retry_after and leave the recipient Pending.
            // Marking it Failed here is the one mistake that silently loses a buyer from a campaign. The lease is handed
            // back by the tick's finally block, so the next tick (or the other replica) retries it immediately.
            _limiter.Pause(exception.RetryAfterSeconds);

            LogRateLimited(exception.Code, exception.RetryAfterSeconds);

            return DispatchOutcome.Paused;
        }
        catch (DomainException exception) when (exception.Code is "channel_permission_denied" or "channel_invalid")
        {
            await MarkBlockedAsync(db, claim, exception.Code, clock.UtcNow, cancellationToken).ConfigureAwait(false);
            LogBlocked(claim.Id, exception.Code);

            return DispatchOutcome.Blocked;
        }
        catch (DomainException exception)
        {
            var exhausted = claim.AttemptCount + 1 >= Math.Max(1, _options.MaxAttempts);
            await MarkAttemptAsync(db, claim, exception.Code, exhausted, clock.UtcNow, cancellationToken)
                .ConfigureAwait(false);

            LogAttemptFailed(claim.Id, exception.Code, claim.AttemptCount + 1, exhausted);

            return exhausted ? DispatchOutcome.Failed : DispatchOutcome.Retried;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Shutdown mid-send: the message may or may not have been delivered, so the row stays Pending and a restart
            // re-sends it. A duplicate ad is recoverable; a silently dropped one is not.
            throw;
        }

        var now = clock.UtcNow;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var updated = await db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => r.Id == claim.Id && r.TenantId == claim.TenantId && r.Status == RecipientStatus.Pending)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(r => r.Status, RecipientStatus.Sent)
                    .SetProperty(r => r.SentAtUtc, now)
                    .SetProperty(r => r.ClaimedAtUtc, (DateTimeOffset?)null)
                    .SetProperty(r => r.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        if (updated > 0)
        {
            await db.MerchantCampaigns
                .IgnoreQueryFilters()
                .Where(c => c.Id == claim.CampaignId && c.TenantId == claim.TenantId)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.SentCount, c => c.SentCount + 1)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
        }

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
        return DispatchOutcome.Sent;
    }

    private static async Task MarkBlockedAsync(
        CrmDbContext db,
        CampaignClaimRow claim,
        string errorCode,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var updated = await db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => r.Id == claim.Id && r.TenantId == claim.TenantId && r.Status == RecipientStatus.Pending)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(r => r.Status, RecipientStatus.Blocked)
                    .SetProperty(r => r.ErrorCode, errorCode)
                    .SetProperty(r => r.ClaimedAtUtc, (DateTimeOffset?)null)
                    .SetProperty(r => r.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        if (updated > 0)
        {
            // Same transaction: the flag and the recipient must never disagree, or the next campaign would try the
            // dead chat again.
            await db.Customers
                .IgnoreQueryFilters()
                .Where(c => c.Id == claim.CustomerId && c.TenantId == claim.TenantId)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.IsBotBlocked, true)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            await db.MerchantCampaigns
                .IgnoreQueryFilters()
                .Where(c => c.Id == claim.CampaignId && c.TenantId == claim.TenantId)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.BlockedCount, c => c.BlockedCount + 1)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
        }

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task MarkAttemptAsync(
        CrmDbContext db,
        CampaignClaimRow claim,
        string errorCode,
        bool exhausted,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var storedCode = errorCode.Length > MerchantCampaignRecipient.MaxErrorCodeLength
            ? errorCode[..MerchantCampaignRecipient.MaxErrorCodeLength]
            : errorCode;

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var updated = await db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => r.Id == claim.Id && r.TenantId == claim.TenantId && r.Status == RecipientStatus.Pending)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(r => r.Status, exhausted ? RecipientStatus.Failed : RecipientStatus.Pending)
                    .SetProperty(r => r.AttemptCount, r => r.AttemptCount + 1)
                    .SetProperty(r => r.ErrorCode, exhausted ? "retry_exhausted" : storedCode)
                    .SetProperty(r => r.ClaimedAtUtc, (DateTimeOffset?)null)
                    .SetProperty(r => r.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        if (updated > 0 && exhausted)
        {
            await db.MerchantCampaigns
                .IgnoreQueryFilters()
                .Where(c => c.Id == claim.CampaignId && c.TenantId == claim.TenantId)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.FailedCount, c => c.FailedCount + 1)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
        }

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Closes the campaigns that no longer have a pending recipient, so the UI stops showing «در حال ارسال».</summary>
    private static async Task CompleteFinishedAsync(
        CrmDbContext db,
        HashSet<Guid> campaignIds,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        foreach (var campaignId in campaignIds)
        {
            var stillPending = await db.MerchantCampaignRecipients
                .IgnoreQueryFilters()
                .AnyAsync(
                    r => r.CampaignId == campaignId && r.Status == RecipientStatus.Pending,
                    cancellationToken)
                .ConfigureAwait(false);

            if (stillPending)
            {
                continue;
            }

            await db.MerchantCampaigns
                .IgnoreQueryFilters()
                .Where(c => c.Id == campaignId && c.Status == CampaignStatus.Sending)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(c => c.Status, CampaignStatus.Completed)
                        .SetProperty(c => c.CompletedAtUtc, now)
                        .SetProperty(c => c.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private enum DispatchOutcome
    {
        Sent,
        Blocked,
        Retried,
        Failed,
        Paused,
    }

    [LoggerMessage(
        EventId = 2400,
        Level = LogLevel.Information,
        Message = "Campaign dispatch worker is disabled by configuration.")]
    private partial void LogWorkerDisabled();

    [LoggerMessage(
        EventId = 2401,
        Level = LogLevel.Information,
        Message = "Campaign dispatch worker started: batch {BatchSize}, global budget {Budget} msg/s.")]
    private partial void LogWorkerStarted(int batchSize, int budget);

    [LoggerMessage(
        EventId = 2402,
        Level = LogLevel.Error,
        Message = "Campaign dispatch tick failed.")]
    private partial void LogTickFailed(Exception exception);

    [LoggerMessage(
        EventId = 2403,
        Level = LogLevel.Debug,
        Message = "Campaign dispatch paused for {Seconds}s by Telegram's retry_after.")]
    private partial void LogPaused(int seconds);

    [LoggerMessage(
        EventId = 2404,
        Level = LogLevel.Information,
        Message = "Campaign dispatch delivered {Sent} message(s); {Budget} slots used in the current second.")]
    private partial void LogDelivered(int sent, int budget);

    [LoggerMessage(
        EventId = 2405,
        Level = LogLevel.Warning,
        Message = "Telegram rate limited campaign dispatch ({Code}); pausing for {Seconds}s. The claimed recipient's lease is released.")]
    private partial void LogRateLimited(string code, int seconds);

    [LoggerMessage(
        EventId = 2406,
        Level = LogLevel.Information,
        Message = "Campaign recipient {RecipientId} is unreachable ({Code}); marked blocked and the customer flagged.")]
    private partial void LogBlocked(Guid recipientId, string code);

    [LoggerMessage(
        EventId = 2407,
        Level = LogLevel.Warning,
        Message = "Campaign recipient {RecipientId} failed with {Code} (attempt {Attempt}); exhausted={Exhausted}.")]
    private partial void LogAttemptFailed(Guid recipientId, string code, int attempt, bool exhausted);
}

/// <summary>
/// One claimed recipient row. Flat on purpose: it is a projection of SQL, not an entity, so no change tracker is involved
/// and the claim cannot accidentally mark a row as modified.
/// </summary>
public sealed record CampaignClaimRow(
    Guid Id,
    Guid CampaignId,
    Guid TenantId,
    long TelegramUserId,
    Guid CustomerId,
    int AttemptCount,
    string? CustomerName);
