using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Telegram;

/// <summary>Result of one expiry sweep.</summary>
public sealed record ChannelExpirySweepResult(int ExpiredDrafts, int ClosedSessions);

/// <summary>
/// TTL sweeper for channel ingestion (v0.4.0-contract §4.3): drafts past <c>ExpiresAt</c> become
/// <c>expired</c> and sessions open for more than 48 hours become <c>closed</c>.
/// </summary>
/// <remarks>
/// Idempotent and bounded: at most <see cref="BatchSize"/> rows per table per run, no deletes, and no user
/// data is touched. Running it repeatedly on an already-swept database is a no-op.
/// </remarks>
public sealed partial class ChannelDraftExpiryProcessor
{
    /// <summary>Rows handled per table per sweep.</summary>
    public const int BatchSize = 200;

    /// <summary>An open session older than this is closed by the sweeper.</summary>
    public static readonly TimeSpan SessionMaxAge = TimeSpan.FromHours(48);

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ILogger<ChannelDraftExpiryProcessor> _logger;

    public ChannelDraftExpiryProcessor(
        IAppDbContext db,
        IClock clock,
        ILogger<ChannelDraftExpiryProcessor> logger)
    {
        _db = db;
        _clock = clock;
        _logger = logger;
    }

    public async Task<ChannelExpirySweepResult> ProcessBatchAsync(CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;

        var staleDrafts = await _db.ProductDrafts
            .IgnoreQueryFilters()
            .Where(d => (d.Status == ProductDraft.StatusCollecting || d.Status == ProductDraft.StatusReady)
                && d.ExpiresAt <= now)
            .OrderBy(d => d.ExpiresAt)
            .Take(BatchSize)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        foreach (var draft in staleDrafts)
        {
            draft.Status = ProductDraft.StatusExpired;
            draft.UpdatedAt = now;
        }

        var cutoff = now.Subtract(SessionMaxAge);
        var staleSessions = await _db.IngestionSessions
            .IgnoreQueryFilters()
            .Where(s => s.Status == IngestionSession.StatusOpen && s.CreatedAt <= cutoff)
            .OrderBy(s => s.CreatedAt)
            .Take(BatchSize)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        foreach (var session in staleSessions)
        {
            session.Status = IngestionSession.StatusClosed;
            session.ClosedAt = now;
            session.UpdatedAt = now;
        }

        if (staleDrafts.Count > 0 || staleSessions.Count > 0)
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            LogSwept(staleDrafts.Count, staleSessions.Count);
        }

        return new ChannelExpirySweepResult(staleDrafts.Count, staleSessions.Count);
    }

    [LoggerMessage(
        EventId = 2403,
        Level = LogLevel.Information,
        Message = "Channel sweep expired {ExpiredDrafts} draft(s) and closed {ClosedSessions} session(s).")]
    private partial void LogSwept(int expiredDrafts, int closedSessions);
}
