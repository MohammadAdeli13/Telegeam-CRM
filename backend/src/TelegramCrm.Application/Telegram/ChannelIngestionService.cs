using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Turns linked-channel posts into <see cref="ProductDraft"/> rows (v0.4.0-contract §4.2).
/// </summary>
/// <remarks>
/// <para>
/// Attribution is by <c>ChannelLinks.ChatId</c> only: a <c>channel_post</c> uses its own chat, and a private
/// message uses the <c>forward_origin.chat</c> (or legacy <c>forward_from_chat</c>) — never the forwarding
/// user's membership or a userbot history.
/// </para>
/// <para>
/// The webhook runs without a tenant context, so every read here is explicitly tenant-scoped with
/// <c>IgnoreQueryFilters()</c>; the tenant comes from the resolved link, never from the payload.
/// </para>
/// <para>
/// Albums aggregate by <c>media_group_id</c> into one draft; every accepted update enqueues exactly one
/// <c>channel.ingest</c> outbox row dated 2 s in the future, which debounces finalisation and keeps all media
/// I/O out of the HTTP request.
/// </para>
/// </remarks>
public sealed partial class ChannelIngestionService
{
    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    internal const string UniqueViolationSqlState = "23505";

    /// <summary>
    /// The unique index that guards «one live draft per source message». A redelivered update is only a harmless
    /// replay when *this* index is the one that rejected the insert.
    /// </summary>
    internal const string DraftReplayConstraint = "IX_ProductDrafts_TenantId_SourceChatId_FirstMessageId";

    /// <summary>Channel drafts live 48 hours.</summary>
    public static readonly TimeSpan DraftTimeToLive = TimeSpan.FromHours(48);

    /// <summary>Outbox debounce before a draft is finalised.</summary>
    public static readonly TimeSpan Debounce = TimeSpan.FromSeconds(2);

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ISystemTenantSetter _systemTenant;
    private readonly FeatureFlagService _features;
    private readonly ILogger<ChannelIngestionService> _logger;

    public ChannelIngestionService(
        IAppDbContext db,
        IClock clock,
        ISystemTenantSetter systemTenant,
        FeatureFlagService features,
        ILogger<ChannelIngestionService> logger)
    {
        _db = db;
        _clock = clock;
        _systemTenant = systemTenant;
        _features = features;
        _logger = logger;
    }

    /// <summary>
    /// Ingests <paramref name="update"/> when it comes from an active channel link; returns <c>false</c> when
    /// the update is unrelated (the caller then keeps its existing <c>/start</c> behaviour).
    /// </summary>
    public async Task<bool> TryIngestAsync(
        TelegramWebhookUpdate update,
        CancellationToken cancellationToken = default)
    {
        var content = ExtractContent(update);
        if (content is null)
        {
            return false;
        }

        // At most one row per chat can be active (filtered unique index IX_ChannelLinks_ChatId), so this resolves
        // the shop that owns the chat right now; a shop that unlinked it keeps its inactive row as history.
        var link = await _db.ChannelLinks
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(
                l => l.ChatId == content.ChatId && l.IsActive,
                cancellationToken)
            .ConfigureAwait(false);

        if (link is null)
        {
            return false;
        }

        // The webhook has no tenant principal; the tenant is established by the ChannelLink lookup, so declare it
        // before the flag read (and before anything is written).
        _systemTenant.SetSystemTenant(link.TenantId);

        if (!await _features
                .IsEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken)
                .ConfigureAwait(false))
        {
            // Nothing may be written (no session, no draft, no outbox row, and therefore no media download by the
            // finaliser), but the webhook must still answer 200 or Telegram would redeliver forever.
            LogIngestionDisabled(link.TenantId, content.ChatId, content.MessageId);
            return true;
        }

        if (content.MessageId is < 1 or > int.MaxValue)
        {
            // "SourceMessageIds" and "FirstMessageId" are int columns, so an id outside that range cannot be stored;
            // the previous checked() cast threw OverflowException, which surfaced as a 500 and made Telegram
            // redeliver the same update for ever.
            LogMessageIdOutOfRange(link.TenantId, content.ChatId, content.MessageId);
            return true;
        }

        await IngestAsync(link.TenantId, content, (int)content.MessageId, cancellationToken)
            .ConfigureAwait(false);
        return true;
    }

    /// <summary>
    /// Extracts the ingestible content from an update, or <c>null</c> when it is neither a channel post nor a
    /// private forwarded message carrying media/text.
    /// </summary>
    public static ChannelIngestContent? ExtractContent(TelegramWebhookUpdate update)
    {
        if (update.ChannelPost is { Chat: { } channelChat } post)
        {
            return BuildContent(post, channelChat.Id);
        }

        if (update.Message is { Chat: { } privateChat } message &&
            string.Equals(privateChat.Type, "private", StringComparison.OrdinalIgnoreCase))
        {
            var origin = message.ForwardOrigin?.Chat ?? message.ForwardFromChat;
            if (origin is null)
            {
                return null;
            }

            return BuildContent(message, origin.Id);
        }

        return null;
    }

    private static ChannelIngestContent? BuildContent(TelegramWebhookMessage message, long chatId)
    {
        var media = new List<ChannelMediaCandidate>(1);

        // A post carries one attachment kind; photos arrive as several sizes, largest last.
        if (message.Photo is { Count: > 0 } photos)
        {
            var largest = photos[^1];
            if (!string.IsNullOrWhiteSpace(largest.FileId))
            {
                media.Add(new ChannelMediaCandidate(largest.FileId, ChannelMediaKinds.Photo));
            }
        }
        else if (message.Video is { FileId: { Length: > 0 } videoId })
        {
            media.Add(new ChannelMediaCandidate(videoId, ChannelMediaKinds.Video));
        }
        else if (message.Document is { FileId: { Length: > 0 } documentId })
        {
            media.Add(new ChannelMediaCandidate(documentId, ChannelMediaKinds.Document));
        }

        if (media.Count == 0 && string.IsNullOrWhiteSpace(message.Caption))
        {
            return null;
        }

        return new ChannelIngestContent(
            message.MessageId,
            chatId,
            string.IsNullOrWhiteSpace(message.MediaGroupId) ? null : message.MediaGroupId.Trim(),
            message.Caption,
            media);
    }

    private bool IsRelational =>
        _db.Database.ProviderName is not "Microsoft.EntityFrameworkCore.InMemory";

    private async Task IngestAsync(
        Guid tenantId,
        ChannelIngestContent content,
        int messageId,
        CancellationToken cancellationToken)
    {
        if (!IsRelational)
        {
            await IngestOnceAsync(tenantId, content, messageId, cancellationToken).ConfigureAwait(false);
            return;
        }

        // Every step below is a check-then-act over rows that may not exist yet, and Telegram delivers the items of
        // one album as concurrent requests. Serialising all writes for one (tenant, chat) is the only place that can
        // make «find or create the open session», «merge into the draft» and «count the draft» agree: both album
        // items now see each other's draft, so no photo is dropped and no increment is lost. The lock is transaction
        // scoped, so the commit/rollback releases it and nothing has to be cleaned up on failure.
        await using var transaction = await _db.Database
            .BeginTransactionAsync(cancellationToken)
            .ConfigureAwait(false);

        try
        {
            await _db.Database
                .ExecuteSqlInterpolatedAsync(
                    $"SELECT pg_advisory_xact_lock(hashtextextended({IngestLockKey(tenantId, content.ChatId)}, 0))",
                    cancellationToken)
                .ConfigureAwait(false);

            var applied = await IngestOnceAsync(tenantId, content, messageId, cancellationToken)
                .ConfigureAwait(false);

            if (applied)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
    }

    private static string IngestLockKey(Guid tenantId, long chatId) => $"{tenantId:N}:{chatId}";

    /// <summary>Returns <c>false</c> when the update turned out to be a replay and nothing was written.</summary>
    private async Task<bool> IngestOnceAsync(
        Guid tenantId,
        ChannelIngestContent content,
        int messageId,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;

        var session = await GetOrCreateSessionAsync(tenantId, content.ChatId, now, cancellationToken)
            .ConfigureAwait(false);

        ProductDraft? draft;
        if (content.MediaGroupId is { } groupId)
        {
            draft = await _db.ProductDrafts
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(
                    d => d.TenantId == tenantId
                        && d.SourceChatId == content.ChatId
                        && d.MediaGroupId == groupId
                        && (d.Status == ProductDraft.StatusCollecting || d.Status == ProductDraft.StatusReady),
                    cancellationToken)
                .ConfigureAwait(false);
        }
        else
        {
            // A single-message post is its own draft; the unique index on first_message_id makes a redelivered
            // update a no-op, and this pre-check keeps the deterministic path off the exception route.
            draft = await _db.ProductDrafts
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(
                    d => d.TenantId == tenantId
                        && d.SourceChatId == content.ChatId
                        && d.FirstMessageId == messageId,
                    cancellationToken)
                .ConfigureAwait(false);
        }

        var isNew = draft is null;
        if (draft is null)
        {
            draft = new ProductDraft
            {
                TenantId = tenantId,
                SessionId = session.Id,
                MediaGroupId = content.MediaGroupId,
                SourceChatId = content.ChatId,
                SourceMessageIds = [messageId],
                FirstMessageId = messageId,
                Caption = content.Caption?.Trim() ?? string.Empty,
                MediaJson = ChannelMediaJson.Serialize(BuildEntries(content.Media, startPosition: 0)),
                Status = ProductDraft.StatusCollecting,
                ExpiresAt = now.Add(DraftTimeToLive),
                CreatedAt = now,
                UpdatedAt = now,
            };

            _db.ProductDrafts.Add(draft);
        }
        else
        {
            if (draft.SourceMessageIds.Contains(messageId))
            {
                // Replayed update for a message already aggregated: no new draft, no new outbox row.
                return false;
            }

            var ids = draft.SourceMessageIds
                .Append(messageId)
                .Distinct()
                .Order()
                .ToArray();

            var existingMedia = ChannelMediaJson.Deserialize(draft.MediaJson);
            var appended = BuildEntries(content.Media, startPosition: existingMedia.Count);
            var media = existingMedia.Concat(appended).ToList();

            draft.SourceMessageIds = ids;
            draft.FirstMessageId = ids[0];
            draft.MediaJson = ChannelMediaJson.Serialize(media);
            draft.UpdatedAt = now;

            // First non-empty caption wins; a later, longer caption never overwrites it.
            if (string.IsNullOrWhiteSpace(draft.Caption) && !string.IsNullOrWhiteSpace(content.Caption))
            {
                draft.Caption = content.Caption.Trim();
            }
        }

        if (isNew)
        {
            await IncrementDraftCountAsync(session.Id, now, cancellationToken).ConfigureAwait(false);
        }

        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = OutboxEventTypes.ChannelIngest,
            Payload = JsonSerializer.Serialize(new ChannelIngestOutboxPayload(draft.Id), _json),
            OccurredAt = now.Add(Debounce),
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            return true;
        }
        catch (DbUpdateException exception) when (IsDraftReplayRace(exception))
        {
            // A concurrent redelivery of the *same* message won the ProductDrafts index: the draft exists exactly
            // once, which is the contract. This catch is the only swallowed failure, so a genuine integrity
            // violation still surfaces instead of silently dropping the loser's media and outbox row.
            LogReplayRace(tenantId, content.ChatId, messageId);
            return false;
        }
    }

    /// <summary>
    /// Increments the draft counter in SQL. The row is shared by every post of the chat, so a read-modify-write on
    /// the tracked entity loses increments whenever two posts land together (the older code did exactly that).
    /// </summary>
    private async Task IncrementDraftCountAsync(Guid sessionId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (IsRelational)
        {
            await _db.IngestionSessions
                .IgnoreQueryFilters()
                .Where(s => s.Id == sessionId)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(s => s.DraftCount, s => s.DraftCount + 1)
                        .SetProperty(s => s.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            return;
        }

        var session = await _db.IngestionSessions
            .IgnoreQueryFilters()
            .FirstAsync(s => s.Id == sessionId, cancellationToken)
            .ConfigureAwait(false);

        session.DraftCount++;
        session.UpdatedAt = now;
    }

    private async Task<IngestionSession> GetOrCreateSessionAsync(
        Guid tenantId,
        long chatId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        // The webhook has no tenant principal; the tenant is already established by the ChannelLink lookup,
        // so declare it explicitly before the tenant guard runs.
        _systemTenant.SetSystemTenant(tenantId);

        var session = await FindOpenSessionAsync(tenantId, chatId, cancellationToken).ConfigureAwait(false);
        if (session is not null)
        {
            return session;
        }

        if (!IsRelational)
        {
            session = new IngestionSession
            {
                TenantId = tenantId,
                ChatId = chatId,
                Status = IngestionSession.StatusOpen,
                DraftCount = 0,
                CreatedAt = now,
                UpdatedAt = now,
            };

            _db.IngestionSessions.Add(session);
            return session;
        }

        // Conflict tolerant insert. The filtered unique index on (TenantId, ChatId) WHERE Status='open' rejects a
        // second concurrent insert with 23505, and that used to abort the loser's whole unit of work; DO NOTHING
        // lets the loser adopt the winner's session instead. Inserted twice at most, in case a concurrent «end»
        // closed the row between the insert and the read.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var id = Guid.NewGuid();
            await _db.Database
                .ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO "IngestionSessions"
                        ("Id", "TenantId", "ChatId", "Status", "DraftCount", "ClosedAt", "CreatedAt", "UpdatedAt")
                    VALUES ({id}, {tenantId}, {chatId}, {IngestionSession.StatusOpen}, 0, NULL, {now}, {now})
                    ON CONFLICT ("TenantId", "ChatId") WHERE "Status" = 'open' DO NOTHING
                    """, cancellationToken)
                .ConfigureAwait(false);

            session = await FindOpenSessionAsync(tenantId, chatId, cancellationToken).ConfigureAwait(false);
            if (session is not null)
            {
                return session;
            }
        }

        throw new InvalidOperationException(
            $"No open ingestion session for chat {chatId} exists after two conflict-tolerant inserts.");
    }

    private Task<IngestionSession?> FindOpenSessionAsync(
        Guid tenantId,
        long chatId,
        CancellationToken cancellationToken) =>
        _db.IngestionSessions
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(
                s => s.TenantId == tenantId && s.ChatId == chatId && s.Status == IngestionSession.StatusOpen,
                cancellationToken);

    private static List<ChannelMediaEntry> BuildEntries(
        IReadOnlyList<ChannelMediaCandidate> media,
        int startPosition) =>
        media
            .Select((candidate, index) => new ChannelMediaEntry(
                candidate.FileId,
                candidate.Kind,
                startPosition + index))
            .ToList();

    /// <summary>
    /// Matches only the <c>ProductDrafts</c> message-uniqueness violation. Matching «any 23505» (as the older code
    /// did) turned every integrity error into a silent success and, worse, discarded the loser's whole unit of work.
    /// </summary>
    private static bool IsDraftReplayRace(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: UniqueViolationSqlState } violation
        && violation.Message.Contains(DraftReplayConstraint, StringComparison.Ordinal);

    [LoggerMessage(
        EventId = 2400,
        Level = LogLevel.Information,
        Message = "Concurrent channel update replay lost the unique race for tenant {TenantId}, chat {ChatId}, message {MessageId}; treated as a no-op.")]
    private partial void LogReplayRace(Guid tenantId, long chatId, int messageId);

    [LoggerMessage(
        EventId = 2402,
        Level = LogLevel.Information,
        Message = "Channel ingestion is disabled for tenant {TenantId}; update in chat {ChatId} (message {MessageId}) was acknowledged and ignored.")]
    private partial void LogIngestionDisabled(Guid tenantId, long chatId, long messageId);

    [LoggerMessage(
        EventId = 2404,
        Level = LogLevel.Warning,
        Message = "Channel update in chat {ChatId} for tenant {TenantId} carries message id {MessageId}, which the int draft columns cannot represent; acknowledged and ignored.")]
    private partial void LogMessageIdOutOfRange(Guid tenantId, long chatId, long messageId);
}
