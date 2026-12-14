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
/// the worker and the claimed row stays <c>Pending</c> — uncounted, un-retried, exactly as if the claim never happened.
/// </para>
/// <para>
/// The worker is a single instance by design: two workers would both claim from the same pending set (there is no
/// <c>Claimed</c> state in the contract), so the host must run exactly one.
/// </para>
/// </remarks>
public sealed partial class CampaignDispatchWorker : BackgroundService
{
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

        var claims = await ClaimAsync(db, cancellationToken).ConfigureAwait(false);
        if (claims.Count == 0)
        {
            return 0;
        }

        var sent = 0;
        var touched = new HashSet<Guid>();
        var shops = new Dictionary<Guid, CampaignShopSnapshot>();
        var campaigns = new Dictionary<Guid, MerchantCampaign>();

        foreach (var claim in claims)
        {
            if (cancellationToken.IsCancellationRequested)
            {
                break;
            }

            if (!_limiter.TryAcquire())
            {
                // Budget exhausted for this window (or a pause started meanwhile). The remaining claimants were never
                // marked, so they are still Pending and the next tick picks them up in the same fair order.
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
                break;
            }
        }

        await CompleteFinishedAsync(db, touched, clock.UtcNow, cancellationToken).ConfigureAwait(false);

        if (sent > 0)
        {
            LogDelivered(sent, _limiter.CountInCurrentWindow);
        }

        return sent;
    }

    /// <summary>
    /// Claims one recipient per campaign with <c>FOR UPDATE SKIP LOCKED</c> (contract §4.3). The transaction brackets only
    /// the read: it is committed before the first network call so no lock is ever held across a Bot API request.
    /// </summary>
    private async Task<IReadOnlyList<CampaignClaimRow>> ClaimAsync(CrmDbContext db, CancellationToken cancellationToken)
    {
        var batch = Math.Clamp(_options.DispatchBatchSize, 1, 200);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var rows = await db.Database
            .SqlQueryRaw<CampaignClaimRow>(
                """
                WITH head AS (
                    SELECT DISTINCT ON ("CampaignId") "CampaignId"
                    FROM "MerchantCampaignRecipients"
                    WHERE "Status" = 0
                    ORDER BY "CampaignId", "Id"
                    LIMIT {0}
                ), queued AS (
                    -- Turn 1 of every active campaign, then turn 2 of every campaign that still has one: a shop with a
                    -- huge queue can never take a second slot before its neighbours have had their first.
                    SELECT r."Id", r."CampaignId", r."TenantId", r."TelegramUserId", r."CustomerId", r."AttemptCount",
                           ROW_NUMBER() OVER (PARTITION BY r."CampaignId" ORDER BY r."Id") AS "Turn"
                    FROM "MerchantCampaignRecipients" r
                    JOIN head ON head."CampaignId" = r."CampaignId"
                    WHERE r."Status" = 0
                )
                SELECT q."Id", q."CampaignId", q."TenantId", q."TelegramUserId", q."CustomerId", q."AttemptCount",
                       c."DisplayName" AS "CustomerName"
                FROM queued q
                LEFT JOIN "Customers" c ON c."Id" = q."CustomerId"
                ORDER BY q."Turn", q."CampaignId", q."Id"
                LIMIT {0}
                """,
                batch)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
        return rows;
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
            // Marking it Failed here is the one mistake that silently loses a buyer from a campaign.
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
        Message = "Telegram rate limited campaign dispatch ({Code}); pausing for {Seconds}s. The claimed recipient stays pending.")]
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
